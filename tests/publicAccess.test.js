import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryReplSet } from 'mongodb-memory-server'

process.env.NODE_ENV = 'test'
process.env.JWT_ACCESS_SECRET = 'test-access-secret-value-32chars-min'
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-value-32chars-min'
process.env.JWT_ACCESS_EXPIRES_IN = '15m'
process.env.JWT_REFRESH_EXPIRES_IN = '7d'
process.env.CLIENT_ORIGIN = 'http://localhost:5174'
process.env.COOKIE_SECURE = 'false'
process.env.COOKIE_SAME_SITE = 'lax'

let mongoServer
let server
let baseUrl
let User
let Player
let Team
let hashPassword

async function request(path, { method = 'GET', body, token, raw = false } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(raw ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

  if (raw) {
    return { response, buffer: Buffer.from(await response.arrayBuffer()) }
  }

  return { response, payload: await response.json() }
}

async function createUser({ email, role }) {
  return User.create({
    name: email.split('@')[0],
    email,
    passwordHash: await hashPassword('password123'),
    role,
    isActive: true,
  })
}

async function login(email) {
  const result = await request('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password: 'password123' },
  })
  return result.payload.accessToken
}

function assertNoPrivateFields(value) {
  const serialized = JSON.stringify(value)
  for (const field of ['employeeId', 'phone', 'password', 'passwordHash', 'accessToken', 'refreshToken', 'designation', 'email']) {
    assert.equal(serialized.includes(`"${field}"`), false, `public payload included ${field}`)
  }
}

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
  await createUser({ email: 'viewer@example.com', role: 'viewer' })
})

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
  await mongoose.disconnect()
  if (mongoServer) {
    await mongoServer.stop()
  }
})

describe('public tournament access', { concurrency: 1 }, () => {
  let token
  let tournamentId
  let playerId

  test('sets up a tournament with public-safe competition data', async () => {
    token = await login('super@example.com')
    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Public Access Open',
        tournamentDate: '2027-01-12',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2027-01-10',
      },
    })
    assert.equal(createdTournament.response.status, 201, createdTournament.payload.message)
    tournamentId = createdTournament.payload.tournament.id

    const player = await Player.create({
      name: 'Public Player',
      employeeId: 'EMP-SECRET',
      phone: '01700000000',
      designation: 'Officer',
      department: 'Ops',
    })
    playerId = String(player._id)
    const partner = await Player.create({ name: 'Public Partner' })
    await Team.create({
      tournamentId,
      name: 'Public Pair',
      players: [player._id, partner._id],
      leaderPlayerId: player._id,
      createdBy: (await User.findOne({ email: 'super@example.com' }))._id,
      registrationStatus: 'registered',
    })
  })

  test('allows unauthenticated reads of dashboard, results, reports, and player profiles', async () => {
    const dashboard = await request('/api/v1/public/dashboard/summary')
    assert.equal(dashboard.response.status, 200, dashboard.payload.message)
    assert.equal(dashboard.payload.permissions.canManage, false)
    assert.equal(dashboard.payload.permissions.canScore, false)
    assertNoPrivateFields(dashboard.payload)

    const tournaments = await request('/api/v1/public/tournaments')
    assert.equal(tournaments.response.status, 200, tournaments.payload.message)
    assert.equal(tournaments.payload.items.some((item) => item.id === tournamentId), true)
    assertNoPrivateFields(tournaments.payload)

    const standings = await request(`/api/v1/public/tournaments/${tournamentId}/standings`)
    assert.equal(standings.response.status, 200, standings.payload.message)
    assert.equal(Array.isArray(standings.payload.leagueTables), true)
    const row = standings.payload.leagueTables.flatMap((table) => table.standings || [])[0]
    if (row) {
      for (const field of [
        'position',
        'officialTeamId',
        'pairName',
        'matchesPlayed',
        'setsPlayed',
        'setsWon',
        'setsLost',
        'totalScore',
        'tournamentPoints',
        'extra',
      ]) {
        assert.equal(Object.hasOwn(row, field), true, `public standings row missing ${field}`)
      }
    }
    assertNoPrivateFields(standings.payload)

    const results = await request(`/api/v1/public/matches/results?tournamentId=${tournamentId}&status=all`)
    assert.equal(results.response.status, 200, results.payload.message)
    assertNoPrivateFields(results.payload)

    const reports = await request(`/api/v1/public/reports/matches?tournamentId=${tournamentId}`)
    assert.equal(reports.response.status, 200, reports.payload.message)
    assertNoPrivateFields(reports.payload)

    const pdf = await request(`/api/v1/public/reports/matches/pdf?tournamentId=${tournamentId}`, { raw: true })
    assert.equal(pdf.response.status, 200)
    assert.equal(pdf.response.headers.get('content-type'), 'application/pdf')
    assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF')

    const profile = await request(`/api/v1/public/players/${playerId}`)
    assert.equal(profile.response.status, 200, profile.payload.message)
    assert.equal(profile.payload.player.name, 'Public Player')
    assertNoPrivateFields(profile.payload)
  })

  test('keeps authenticated dashboard and report APIs protected', async () => {
    const dashboard = await request('/api/v1/dashboard/summary')
    assert.equal(dashboard.response.status, 401)

    const results = await request(`/api/v1/matches/results?tournamentId=${tournamentId}`)
    assert.equal(results.response.status, 401)

    const reports = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`)
    assert.equal(reports.response.status, 401)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`)
    assert.equal(standings.response.status, 401)

    const pdf = await request(`/api/v1/reports/matches/pdf?tournamentId=${tournamentId}`)
    assert.equal(pdf.response.status, 401)
  })

  test('rejects public write and administrative operations', async () => {
    const createTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      body: { name: 'Blocked Public Tournament' },
    })
    assert.equal(createTournament.response.status, 401)

    const createMatch = await request('/api/v1/matches', {
      method: 'POST',
      body: { tournamentId },
    })
    assert.equal(createMatch.response.status, 401)

    const startScoring = await request(`/api/v1/matches/${tournamentId}/scoring/start`, { method: 'POST' })
    assert.equal(startScoring.response.status, 401)

    const users = await request('/api/v1/users')
    assert.equal(users.response.status, 401)

    const publicWrite = await request('/api/v1/public/dashboard/summary', { method: 'POST', body: {} })
    assert.equal(publicWrite.response.status, 404)

    const publicStandingsWrite = await request(`/api/v1/public/tournaments/${tournamentId}/standings`, {
      method: 'POST',
      body: {},
    })
    assert.equal(publicStandingsWrite.response.status, 404)
  })

  test('preserves authenticated viewer read access and blocks viewer writes', async () => {
    const viewerToken = await login('viewer@example.com')
    const dashboard = await request('/api/v1/dashboard/summary', { token: viewerToken })
    assert.equal(dashboard.response.status, 200, dashboard.payload.message)

    const reports = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, { token: viewerToken })
    assert.equal(reports.response.status, 200, reports.payload.message)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token: viewerToken })
    assert.equal(standings.response.status, 200, standings.payload.message)

    const exportPdf = await request(`/api/v1/reports/matches/pdf?tournamentId=${tournamentId}`, { token: viewerToken })
    assert.equal(exportPdf.response.status, 403)

    const createMatch = await request('/api/v1/matches', {
      method: 'POST',
      token: viewerToken,
      body: { tournamentId },
    })
    assert.equal(createMatch.response.status, 403)
  })
})
