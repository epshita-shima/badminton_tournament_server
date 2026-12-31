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
let Match
let Series
let hashPassword

async function request(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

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

async function createRegisteredTeam({ tournamentId, name, createdBy, prefix }) {
  const playerA = await Player.create({ name: `${prefix} A`, employeeId: `${prefix}-A` })
  const playerB = await Player.create({ name: `${prefix} B`, employeeId: `${prefix}-B` })
  return Team.create({
    tournamentId,
    name,
    players: [playerA._id, playerB._id],
    leaderPlayerId: playerA._id,
    createdBy,
    registrationStatus: 'registered',
  })
}

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, Match, Series } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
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

describe('series retirement and historical matches', { concurrency: 1 }, () => {
  test('rejects new series creation and keeps historical series-linked matches playable', async () => {
    const token = await login('super@example.com')
    const admin = await User.findOne({ email: 'super@example.com' })
    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Match Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    const tournamentId = createdTournament.payload.tournament.id
    const teamA = await createRegisteredTeam({ tournamentId, name: 'History A', createdBy: admin._id, prefix: 'HA' })
    const teamB = await createRegisteredTeam({ tournamentId, name: 'History B', createdBy: admin._id, prefix: 'HB' })
    const court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'History Court', code: 'HC1' },
      })
    ).payload.court

    const createdSeries = await request('/api/v1/series', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        courtId: court.id,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-30',
        startTime: '10:00',
      },
    })
    assert.equal(createdSeries.response.status, 410)

    const historicalMatch = await Match.create({
      tournamentId,
      matchNumber: 1,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'ready',
      matchDate: new Date('2026-12-30'),
      startTime: '10:00',
      courtId: court.id,
      createdBy: admin._id,
    })
    const series = await Series.create({
      tournamentId,
      seriesNumber: 1,
      courtId: court.id,
      teamA: teamA._id,
      teamB: teamB._id,
      matchIds: [historicalMatch._id, historicalMatch._id, historicalMatch._id],
      createdBy: admin._id,
    })
    historicalMatch.seriesId = series._id
    historicalMatch.seriesMatchNumber = 2
    await historicalMatch.save()

    const started = await request(`/api/v1/matches/${historicalMatch._id}/scoring/start`, {
      method: 'POST',
      token,
    })
    assert.equal(started.response.status, 200, started.payload.message)
    assert.equal(started.payload.scoreboard.match.status, 'live')
    assert.equal(started.payload.scoreboard.series, undefined)

    const storedSeries = await Series.findById(series._id)
    assert.ok(storedSeries)
    const storedMatch = await Match.findById(historicalMatch._id)
    assert.equal(String(storedMatch.seriesId), String(series._id))
    assert.equal(storedMatch._id.toString(), historicalMatch._id.toString())
  })
})
