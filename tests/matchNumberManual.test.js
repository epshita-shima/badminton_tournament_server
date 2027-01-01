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

describe('manual match numbers', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let otherTournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let teamE
  let teamF
  let otherTeamA
  let otherTeamB
  let historical

  before(async () => {
    mongoServer = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ launchTimeout: 60000 }],
    })
    process.env.MONGODB_URI = mongoServer.getUri()

    const { app } = await import('../src/app.js')
    ;({ User, Player, Team, Match } = await import('../src/models/index.js'))
    ;({ hashPassword } = await import('../src/utils/password.js'))
    await mongoose.connect(process.env.MONGODB_URI)

    server = http.createServer(app)
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    baseUrl = `http://127.0.0.1:${server.address().port}`

    await User.create({
      name: 'Match Number Admin',
      email: 'match-number-admin@example.com',
      passwordHash: await hashPassword('password123'),
      role: 'super_admin',
      isActive: true,
    })
    token = (
      await request('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'match-number-admin@example.com', password: 'password123' },
      })
    ).payload.accessToken
    admin = await User.findOne({ email: 'match-number-admin@example.com' })

    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: { name: 'Manual Number Open', tournamentDate: '2026-12-30', venue: 'Main Hall' },
    })
    tournamentId = created.payload.tournament.id
    const other = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: { name: 'Other Number Open', tournamentDate: '2026-12-31', venue: 'Side Hall' },
    })
    otherTournamentId = other.payload.tournament.id

    teamA = await createRegisteredTeam({ tournamentId, name: 'Number A', createdBy: admin._id, prefix: 'NA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Number B', createdBy: admin._id, prefix: 'NB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Number C', createdBy: admin._id, prefix: 'NC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Number D', createdBy: admin._id, prefix: 'ND' })
    teamE = await createRegisteredTeam({ tournamentId, name: 'Number E', createdBy: admin._id, prefix: 'NE' })
    teamF = await createRegisteredTeam({ tournamentId, name: 'Number F', createdBy: admin._id, prefix: 'NF' })
    otherTeamA = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Other A',
      createdBy: admin._id,
      prefix: 'OA',
    })
    otherTeamB = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Other B',
      createdBy: admin._id,
      prefix: 'OB',
    })

    historical = await Match.create({
      tournamentId,
      matchNumber: 7,
      teamA: teamC._id,
      teamB: teamD._id,
      matchDate: new Date('2026-12-27T00:00:00.000Z'),
      startTime: '08:00',
      createdBy: admin._id,
    })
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

  function matchBody(overrides = {}) {
    return {
      tournamentId,
      teamA: String(teamA._id),
      teamB: String(teamB._id),
      matchDate: '2026-12-28',
      startTime: '10:00',
      ...overrides,
    }
  }

  test('accepts distinct text match numbers and preserves the entered format', async () => {
    const cases = [
      { matchNumber: ' Match-01 ', teamA, teamB, startTime: '10:00', expected: 'Match-01' },
      { matchNumber: 'Match 001', teamA: teamA, teamB: teamC, startTime: '11:00', expected: 'Match 001' },
      { matchNumber: 'Match 1', teamA: teamB, teamB: teamD, startTime: '12:00', expected: 'Match 1' },
      { matchNumber: 'M-001', teamA: teamC, teamB: teamE, startTime: '13:00', expected: 'M-001' },
      { matchNumber: 'Final-01', teamA: teamD, teamB: teamF, startTime: '14:00', expected: 'Final-01' },
      { matchNumber: 'QF-01', teamA: teamE, teamB: teamA, startTime: '15:00', expected: 'QF-01' },
    ]

    for (const item of cases) {
      const created = await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: matchBody({
          teamA: String(item.teamA._id),
          teamB: String(item.teamB._id),
          matchNumber: item.matchNumber,
          startTime: item.startTime,
        }),
      })
      assert.equal(created.response.status, 201, created.payload.message)
      assert.equal(created.payload.match.matchNumber, item.expected)
      assert.equal(created.payload.match.matchCode, item.expected)
      assert.equal(created.payload.match.scheduleNumber, item.expected)
    }
  })

  test('rejects an empty match number and does not auto-generate one', async () => {
    const missing = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: matchBody({ startTime: '13:00' }),
    })
    const blank = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: matchBody({ matchNumber: '   ', startTime: '13:30' }),
    })

    assert.equal(missing.response.status, 400)
    assert.match(missing.payload.message, /Match Number is required/)
    assert.equal(blank.response.status, 400)
    assert.match(blank.payload.message, /Match Number is required/)
  })

  test('rejects a duplicate match number in the same tournament and allows it in another', async () => {
    const duplicate = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: matchBody({
        teamA: String(teamC._id),
        teamB: String(teamD._id),
        matchNumber: ' Match-01 ',
        startTime: '16:00',
      }),
    })
    const other = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId: otherTournamentId,
        teamA: String(otherTeamA._id),
        teamB: String(otherTeamB._id),
        matchDate: '2026-12-28',
        startTime: '10:00',
        matchNumber: 'Match-01',
      },
    })

    assert.equal(duplicate.response.status, 409)
    assert.match(duplicate.payload.message, /already exists/)
    assert.equal(other.response.status, 201, other.payload.message)
    assert.equal(other.payload.match.matchNumber, 'Match-01')
  })

  test('keeps the entered format on edit and validates a manual change', async () => {
    const existing = await Match.findOne({ tournamentId, matchNumber: 'Match 001' })
    const unchanged = await request(`/api/v1/matches/${existing._id}`, {
      method: 'PATCH',
      token,
      body: { notes: 'Keep the entered number', matchNumber: 'Match 001' },
    })
    const duplicate = await request(`/api/v1/matches/${existing._id}`, {
      method: 'PATCH',
      token,
      body: { matchNumber: 'Match-01' },
    })
    const changed = await request(`/api/v1/matches/${existing._id}`, {
      method: 'PATCH',
      token,
      body: { matchNumber: 'Match 002' },
    })

    assert.equal(unchanged.response.status, 200, unchanged.payload.message)
    assert.equal(unchanged.payload.match.matchNumber, 'Match 001')
    assert.equal(duplicate.response.status, 409)
    assert.match(duplicate.payload.message, /already exists/)
    assert.equal(changed.response.status, 200, changed.payload.message)
    assert.equal(changed.payload.match.matchNumber, 'Match 002')
  })

  test('does not renumber existing matches', async () => {
    const stored = await Match.findById(historical._id).lean()
    const details = await request(`/api/v1/matches/${historical._id}`, { token })
    assert.equal(String(stored.matchNumber), '7')
    assert.equal(details.payload.match.matchNumber, '7')
    assert.equal(details.payload.match.matchCode, '7')
    assert.equal(details.payload.match.id, String(historical._id))
  })
})
