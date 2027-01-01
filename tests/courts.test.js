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
  ;({ User, Player, Team, Match } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
  await createUser({ email: 'tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
  await createUser({ email: 'other-scorekeeper@example.com', role: 'scorekeeper' })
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

describe('court management and match assignment', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let courtOne
  let courtTwo
  let matchOne
  let matchTwo
  let scorekeeper
  let viewer

  test('creates multiple courts', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })
    viewer = await User.findOne({ email: 'viewer@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Court Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id

    const tadmin = await User.findOne({ email: 'tadmin@example.com' })
    tadmin.authorizedTournamentIds = [tournamentId]
    await tadmin.save()

    teamA = await createRegisteredTeam({ tournamentId, name: 'Court Team A', createdBy: admin._id, prefix: 'CA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Court Team B', createdBy: admin._id, prefix: 'CB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Court Team C', createdBy: admin._id, prefix: 'CC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Court Team D', createdBy: admin._id, prefix: 'CD' })

    const first = await request('/api/v1/courts', {
      method: 'POST',
      token,
      body: { name: 'Court 01', code: 'C01', description: 'Main show court' },
    })
    const second = await request('/api/v1/courts', {
      method: 'POST',
      token,
      body: { name: 'Court 02', code: 'C02' },
    })

    assert.equal(first.response.status, 201)
    assert.equal(second.response.status, 201)
    courtOne = first.payload.court
    courtTwo = second.payload.court
    assert.equal(courtOne.status, 'active')
  })

  test('rejects duplicate court codes', async () => {
    const { response, payload } = await request('/api/v1/courts', {
      method: 'POST',
      token,
      body: { name: 'Court Duplicate', code: 'c01' },
    })
    assert.equal(response.status, 409)
    assert.match(payload.message, /already exists/)
  })

  test('edits and deactivates a court', async () => {
    const updated = await request(`/api/v1/courts/${courtTwo.id}`, {
      method: 'PATCH',
      token,
      body: { name: 'Court 02A', description: 'Side court' },
    })
    const deactivated = await request(`/api/v1/courts/${courtTwo.id}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'inactive' },
    })

    assert.equal(updated.response.status, 200)
    assert.equal(updated.payload.court.name, 'Court 02A')
    assert.equal(deactivated.response.status, 200)
    assert.equal(deactivated.payload.court.status, 'inactive')
    courtTwo = deactivated.payload.court
  })

  test('assigns a match to an active court', async () => {
    const created = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-28',
        startTime: '10:00',
        matchNumber: '001',
      },
    })
    matchOne = created.payload.match

    const assigned = await request(`/api/v1/matches/${matchOne.id}/assignment`, {
      method: 'POST',
      token,
      body: {
        courtId: courtOne.id,
        assignedScorekeeperId: String(scorekeeper._id),
      },
    })

    assert.equal(assigned.response.status, 200)
    assert.equal(assigned.payload.match.courtId, courtOne.id)
    assert.equal(assigned.payload.match.court.name, 'Court 01')
    assert.equal(assigned.payload.match.assignedScorekeeperId, String(scorekeeper._id))
  })

  test('rejects assignment to an inactive court', async () => {
    const created = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamC._id),
        teamB: String(teamD._id),
        matchDate: '2026-12-28',
        startTime: '10:00',
        matchNumber: '002',
      },
    })
    matchTwo = created.payload.match

    const { response, payload } = await request(`/api/v1/matches/${matchTwo.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: courtTwo.id },
    })

    assert.equal(response.status, 409)
    assert.match(payload.message, /Inactive courts/)
  })

  test('rejects duplicate active assignments', async () => {
    const { response, payload } = await request(`/api/v1/matches/${matchOne.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: courtOne.id },
    })

    assert.equal(response.status, 409)
    assert.match(payload.message, /already has an active court assignment/)
  })

  test('rejects overlapping matches on the same court', async () => {
    await request(`/api/v1/courts/${courtTwo.id}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'active' },
    })

    const assigned = await request(`/api/v1/matches/${matchTwo.id}/assignment`, {
      method: 'PATCH',
      token,
      body: { courtId: courtOne.id },
    })
    assert.equal(assigned.response.status, 409)
    assert.match(assigned.payload.message, /overlaps this time/)
  })

  test('assigns a valid scorekeeper', async () => {
    const { response, payload } = await request(`/api/v1/matches/${matchTwo.id}/scorekeeper`, {
      method: 'PATCH',
      token,
      body: { assignedScorekeeperId: String(scorekeeper._id) },
    })

    assert.equal(response.status, 200)
    assert.equal(payload.match.assignedScorekeeper.role, 'scorekeeper')
    assert.equal(payload.match.assignedScorekeeper.name, scorekeeper.name)
  })

  test('rejects a user who is not a scorekeeper', async () => {
    const { response, payload } = await request(`/api/v1/matches/${matchTwo.id}/scorekeeper`, {
      method: 'PATCH',
      token,
      body: { assignedScorekeeperId: String(viewer._id) },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /scorekeeper role/)
  })

  test('lets scorekeepers view unassigned matches without changing assignments', async () => {
    const scorekeeperToken = await login('scorekeeper@example.com')
    const otherToken = await login('other-scorekeeper@example.com')

    const allowed = await request(`/api/v1/matches/${matchOne.id}`, { token: scorekeeperToken })
    const unassignedView = await request(`/api/v1/matches/${matchTwo.id}`, { token: otherToken })
    const list = await request('/api/v1/matches', { token: otherToken })
    const assignAttempt = await request(`/api/v1/matches/${matchTwo.id}/assignment`, {
      method: 'POST',
      token: scorekeeperToken,
      body: { courtId: courtOne.id },
    })

    assert.equal(allowed.response.status, 200)
    assert.equal(unassignedView.response.status, 200)
    assert.equal(list.payload.items.length > 0, true)
    assert.equal(assignAttempt.response.status, 403)
  })

  test('preserves completed match history after a court is deactivated', async () => {
    const liveMatch = await Match.findById(matchOne.id)
    liveMatch.status = 'completed'
    liveMatch.completedAt = new Date()
    await liveMatch.save()

    const deactivated = await request(`/api/v1/courts/${courtOne.id}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'inactive' },
    })
    const details = await request(`/api/v1/matches/${matchOne.id}`, { token })

    assert.equal(deactivated.response.status, 200)
    assert.equal(details.response.status, 200)
    assert.equal(details.payload.match.status, 'completed')
    assert.equal(details.payload.match.courtId, courtOne.id)
    assert.equal(details.payload.match.court.name, 'Court 01')
    assert.equal(details.payload.match.assignedScorekeeperId, String(scorekeeper._id))
  })

  test('allows tournament admin assignment and rejects viewer writes', async () => {
    await request(`/api/v1/courts/${courtOne.id}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'active' },
    })

    const created = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamC._id),
        matchDate: '2026-12-29',
        startTime: '09:00',
        matchNumber: '003',
      },
    })

    const adminToken = await login('tadmin@example.com')
    const assigned = await request(`/api/v1/matches/${created.payload.match.id}/assignment`, {
      method: 'POST',
      token: adminToken,
      body: { courtId: courtOne.id },
    })

    const viewerToken = await login('viewer@example.com')
    const viewerWrite = await request('/api/v1/courts', {
      method: 'POST',
      token: viewerToken,
      body: { name: 'Viewer Court', code: 'VC1' },
    })
    const viewerRead = await request('/api/v1/courts', { token: viewerToken })

    assert.equal(assigned.response.status, 200)
    assert.equal(viewerWrite.response.status, 403)
    assert.equal(viewerRead.response.status, 200)
  })
})
