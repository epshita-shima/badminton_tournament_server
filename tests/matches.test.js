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
let Game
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

async function createUser({ email, role, authorizedTournamentIds = [] }) {
  return User.create({
    name: email.split('@')[0],
    email,
    passwordHash: await hashPassword('password123'),
    role,
    isActive: true,
    authorizedTournamentIds,
  })
}

async function login(email) {
  const result = await request('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password: 'password123' },
  })
  return result.payload.accessToken
}

function tournamentPayload(overrides = {}) {
  return {
    name: 'Match Open',
    tournamentDate: '2026-12-30',
    venue: 'Main Hall',
    registrationStartDate: '2026-12-01',
    registrationEndDate: '2026-12-29',
    ...overrides,
  }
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
  ;({ User, Player, Team, Match, Game } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
  await createUser({ email: 'tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'other-tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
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

describe('match management', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let otherTournamentId
  let teamA
  let teamB
  let teamC
  let foreignTeam
  let withdrawnTeam

  test('creates a valid match between two different teams', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })

    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload(),
    })
    tournamentId = created.payload.tournament.id

    const other = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Other Match Cup' }),
    })
    otherTournamentId = other.payload.tournament.id

    teamA = await createRegisteredTeam({ tournamentId, name: 'Team A', createdBy: admin._id, prefix: 'MA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Team B', createdBy: admin._id, prefix: 'MB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Team C', createdBy: admin._id, prefix: 'MC' })
    foreignTeam = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Foreign Team',
      createdBy: admin._id,
      prefix: 'MF',
    })
    withdrawnTeam = await createRegisteredTeam({
      tournamentId,
      name: 'Withdrawn Team',
      createdBy: admin._id,
      prefix: 'MW',
    })
    withdrawnTeam.registrationStatus = 'withdrawn'
    await withdrawnTeam.save()

    const { response, payload } = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-28',
        startTime: '10:00',
        matchNumber: '001',
        notes: 'Court briefing at 09:45',
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.match.status, 'scheduled')
    assert.equal(payload.match.matchNumber, '001')
    assert.equal(payload.match.matchCode, '001')
    assert.equal(payload.match.teamA.id, String(teamA._id))
    assert.equal(payload.match.teamB.id, String(teamB._id))
    assert.equal(payload.match.matchDate, '2026-12-28')
    assert.equal(payload.match.startTime, '10:00')
    assert.equal(payload.match.teamA.leaderPlayerId, String(teamA.leaderPlayerId))
    const setSlots = await Game.find({ matchId: payload.match.id }).sort({ gameNumber: 1 })
    assert.equal(setSlots.length, 3)
    assert.deepEqual(setSlots.map((game) => game.gameNumber), [1, 2, 3])
    assert.equal(await Match.countDocuments({ tournamentId }), 1)
  })

  test('rejects the same team for both sides', async () => {
    const { response, payload } = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamA._id),
        matchDate: '2026-12-28',
        startTime: '11:00',
        matchNumber: '099',
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /cannot play against itself/)
  })

  test('rejects teams from different tournaments', async () => {
    const { response, payload } = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(foreignTeam._id),
        matchDate: '2026-12-28',
        startTime: '11:00',
        matchNumber: '098',
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /same tournament/)
  })

  test('rejects invalid or unregistered teams', async () => {
    const missing = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(new mongoose.Types.ObjectId()),
        matchDate: '2026-12-28',
        startTime: '11:00',
        matchNumber: '097',
      },
    })
    assert.equal(missing.response.status, 400)

    const withdrawn = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(withdrawnTeam._id),
        matchDate: '2026-12-28',
        startTime: '11:00',
        matchNumber: '096',
      },
    })
    assert.equal(withdrawn.response.status, 400)
    assert.match(withdrawn.payload.message, /registered/)
  })

  test('rejects duplicate match numbers', async () => {
    const { response, payload } = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamC._id),
        matchDate: '2026-12-28',
        startTime: '12:00',
        matchNumber: '001',
      },
    })

    assert.equal(response.status, 409)
    assert.match(payload.message, /already exists/)
  })

  test('allows an assigned tournament admin to create a match', async () => {
    const tadmin = await User.findOne({ email: 'tadmin@example.com' })
    tadmin.authorizedTournamentIds = [tournamentId]
    await tadmin.save()
    const adminToken = await login('tadmin@example.com')

    const { response, payload } = await request('/api/v1/matches', {
      method: 'POST',
      token: adminToken,
      body: {
        tournamentId,
        teamA: String(teamB._id),
        teamB: String(teamC._id),
        matchDate: '2026-12-28',
        startTime: '13:00',
        matchNumber: '002',
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.match.matchCode, '002')
  })

  test('rejects unauthorized tournament access', async () => {
    const otherToken = await login('other-tadmin@example.com')
    const { response } = await request('/api/v1/matches', {
      method: 'POST',
      token: otherToken,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-29',
        startTime: '09:00',
        matchNumber: '095',
      },
    })

    assert.equal(response.status, 403)
  })

  test('rejects scorekeeper create and edit operations', async () => {
    const scorekeeperToken = await login('scorekeeper@example.com')
    const created = await Match.findOne({ tournamentId, matchNumber: '001' })

    const createAttempt = await request('/api/v1/matches', {
      method: 'POST',
      token: scorekeeperToken,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-29',
        startTime: '09:00',
        matchNumber: '094',
      },
    })
    const editAttempt = await request(`/api/v1/matches/${created._id}`, {
      method: 'PATCH',
      token: scorekeeperToken,
      body: { notes: 'Scorekeeper edit' },
    })

    assert.equal(createAttempt.response.status, 403)
    assert.equal(editAttempt.response.status, 403)
  })

  test('allows viewers to read matches and rejects writes', async () => {
    const viewerToken = await login('viewer@example.com')
    const created = await Match.findOne({ tournamentId, matchNumber: '001' })

    const list = await request(`/api/v1/matches?tournamentId=${tournamentId}`, { token: viewerToken })
    const details = await request(`/api/v1/matches/${created._id}`, { token: viewerToken })
    const write = await request('/api/v1/matches', {
      method: 'POST',
      token: viewerToken,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-29',
        startTime: '09:00',
        matchNumber: '093',
      },
    })

    assert.equal(list.response.status, 200)
    assert.equal(details.response.status, 200)
    assert.equal(write.response.status, 403)
  })

  test('preserves cancelled match history', async () => {
    const created = await Match.findOne({ tournamentId, matchNumber: '001' })
    const cancelled = await request(`/api/v1/matches/${created._id}/cancel`, {
      method: 'POST',
      token,
    })
    const details = await request(`/api/v1/matches/${created._id}`, { token })

    assert.equal(cancelled.response.status, 200)
    assert.equal(cancelled.payload.match.status, 'cancelled')
    assert.equal(details.response.status, 200)
    assert.equal(details.payload.match.status, 'cancelled')
    assert.equal(details.payload.match.matchCode, '001')
    assert.equal(await Match.countDocuments({ _id: created._id }), 1)
  })

  test('prevents team changes after scoring has started', async () => {
    const created = await Match.findOne({ tournamentId, matchNumber: '002' })
    created.status = 'live'
    created.startedAt = new Date()
    await created.save()
    await Game.findOneAndUpdate(
      { matchId: created._id, gameNumber: 1 },
      { status: 'live', startedAt: new Date() },
    )

    const { response, payload } = await request(`/api/v1/matches/${created._id}`, {
      method: 'PATCH',
      token,
      body: {
        teamA: String(teamA._id),
        teamB: String(teamC._id),
      },
    })

    assert.equal(response.status, 409)
    assert.match(payload.message, /scoring has started/)
  })
})
