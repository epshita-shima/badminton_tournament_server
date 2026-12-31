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
let QualificationEvent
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
    name: 'Qualification Open',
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
  ;({ User, Player, Team, Match, QualificationEvent } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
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

describe('tournament qualification management', { concurrency: 1 }, () => {
  let superToken
  let adminToken
  let otherAdminToken
  let scorekeeperToken
  let viewerToken
  let admin
  let tournamentId
  let otherTournamentId
  let teamA
  let teamB
  let teamC
  let foreignTeam

  test('loads standings for a tournament with multiple teams', async () => {
    await createUser({ email: 'super-qual@example.com', role: 'super_admin' })
    admin = await createUser({ email: 'tadmin-qual@example.com', role: 'tournament_admin' })
    await createUser({ email: 'other-tadmin-qual@example.com', role: 'tournament_admin' })
    await createUser({ email: 'scorekeeper-qual@example.com', role: 'scorekeeper' })
    await createUser({ email: 'viewer-qual@example.com', role: 'viewer' })

    superToken = await login('super-qual@example.com')
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: tournamentPayload(),
    })
    tournamentId = created.payload.tournament.id

    const other = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: tournamentPayload({ name: 'Other Qualification Cup' }),
    })
    otherTournamentId = other.payload.tournament.id

    admin.authorizedTournamentIds = [tournamentId]
    await admin.save()
    adminToken = await login('tadmin-qual@example.com')
    otherAdminToken = await login('other-tadmin-qual@example.com')
    scorekeeperToken = await login('scorekeeper-qual@example.com')
    viewerToken = await login('viewer-qual@example.com')

    const superAdmin = await User.findOne({ email: 'super-qual@example.com' })
    teamA = await createRegisteredTeam({ tournamentId, name: 'Qual Team A', createdBy: superAdmin._id, prefix: 'QA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Qual Team B', createdBy: superAdmin._id, prefix: 'QB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Qual Team C', createdBy: superAdmin._id, prefix: 'QC' })
    foreignTeam = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Foreign Qual Team',
      createdBy: superAdmin._id,
      prefix: 'QF',
    })

    await Match.create({
      tournamentId,
      matchNumber: 1,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'completed',
      winnerTeamId: teamA._id,
      createdBy: superAdmin._id,
      completedAt: new Date(),
    })
    await Match.create({
      tournamentId,
      matchNumber: 2,
      teamA: teamA._id,
      teamB: teamC._id,
      status: 'scheduled',
      createdBy: superAdmin._id,
    })

    const standings = await request(`/api/v1/tournaments/${tournamentId}/qualification`, { token: superToken })
    assert.equal(standings.response.status, 200)
    assert.equal(standings.payload.standings.length, 3)
    const rowA = standings.payload.standings.find((item) => item.teamId === String(teamA._id))
    const rowB = standings.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(rowA.played, 1)
    assert.equal(rowA.won, 1)
    assert.equal(rowA.lost, 0)
    assert.equal(rowA.qualificationStatus, 'pending')
    assert.equal(rowA.canQualify, false)
    assert.equal(rowB.played, 1)
    assert.equal(rowB.won, 0)
    assert.equal(rowB.lost, 1)
    assert.equal(rowB.canQualify, true)
    assert.equal(standings.payload.permissions.canManage, true)
  })

  test('returns completed match history for a team', async () => {
    const history = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamA._id}/matches`, {
      token: superToken,
    })
    assert.equal(history.response.status, 200)
    assert.equal(history.payload.matches.length, 2)
    assert.equal(history.payload.matches[0].result, 'won')
    assert.equal(history.payload.matches[1].result, 'pending')
  })

  test('blocks qualification while a team still has an unfinished match', async () => {
    const blocked = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamA._id}/qualification`, {
      method: 'POST',
      token: superToken,
      body: { status: 'qualified', reason: 'Won the opening match' },
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /unfinished match/)
  })

  test('lets a super admin qualify and eliminate teams and records audit history', async () => {
    const qualified = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamB._id}/qualification`, {
      method: 'POST',
      token: superToken,
      body: { status: 'qualified', reason: 'Admin decision after completed match' },
    })
    assert.equal(qualified.response.status, 200)
    assert.equal(qualified.payload.event.previousStatus, 'pending')
    assert.equal(qualified.payload.event.newStatus, 'qualified')
    assert.equal(qualified.payload.event.reason, 'Admin decision after completed match')
    assert.equal(qualified.payload.qualification.qualifiedTeams.length, 1)

    const duplicate = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamB._id}/qualification`, {
      method: 'POST',
      token: superToken,
      body: { status: 'qualified' },
    })
    assert.equal(duplicate.response.status, 409)

    const eliminated = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamC._id}/qualification`, {
      method: 'POST',
      token: superToken,
      body: { status: 'eliminated', reason: 'Did not progress' },
    })
    assert.equal(eliminated.response.status, 200)
    assert.equal(eliminated.payload.event.newStatus, 'eliminated')

    const history = await request(`/api/v1/tournaments/${tournamentId}/qualification/history`, { token: superToken })
    assert.equal(history.response.status, 200)
    assert.equal(history.payload.items.length, 2)
    assert.equal(await QualificationEvent.countDocuments({ tournamentId }), 2)
  })

  test('lets an assigned tournament admin withdraw and restore a team', async () => {
    const withdrawn = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamC._id}/qualification`, {
      method: 'POST',
      token: adminToken,
      body: { status: 'withdrawn', reason: 'Team withdrew from the next round' },
    })
    assert.equal(withdrawn.response.status, 200)
    assert.equal(withdrawn.payload.event.previousStatus, 'eliminated')
    assert.equal(withdrawn.payload.event.newStatus, 'withdrawn')

    const restored = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamC._id}/qualification/restore`, {
      method: 'POST',
      token: adminToken,
      body: { reason: 'Correction after review' },
    })
    assert.equal(restored.response.status, 200)
    assert.equal(restored.payload.event.action, 'status_restored')
    assert.equal(restored.payload.event.previousStatus, 'withdrawn')
    assert.equal(restored.payload.event.newStatus, 'eliminated')

    const history = await request(
      `/api/v1/tournaments/${tournamentId}/qualification/history?teamId=${teamC._id}`,
      { token: adminToken },
    )
    assert.equal(history.payload.items.length, 3)
    assert.equal(await QualificationEvent.countDocuments({ teamId: teamC._id }), 3)
  })

  test('keeps scorekeepers and viewers read-only', async () => {
    const scorekeeperView = await request(`/api/v1/tournaments/${tournamentId}/qualification`, {
      token: scorekeeperToken,
    })
    const viewerView = await request(`/api/v1/tournaments/${tournamentId}/qualification`, { token: viewerToken })
    assert.equal(scorekeeperView.response.status, 200)
    assert.equal(viewerView.response.status, 200)
    assert.equal(scorekeeperView.payload.permissions.canManage, false)
    assert.equal(viewerView.payload.permissions.readOnly, true)

    const scorekeeperWrite = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamB._id}/qualification`, {
      method: 'POST',
      token: scorekeeperToken,
      body: { status: 'eliminated' },
    })
    const viewerWrite = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamB._id}/qualification`, {
      method: 'POST',
      token: viewerToken,
      body: { status: 'eliminated' },
    })
    assert.equal(scorekeeperWrite.response.status, 403)
    assert.equal(viewerWrite.response.status, 403)
  })

  test('rejects an unassigned tournament admin and a team from another tournament', async () => {
    const otherAdmin = await request(`/api/v1/tournaments/${tournamentId}/teams/${teamB._id}/qualification`, {
      method: 'POST',
      token: otherAdminToken,
      body: { status: 'eliminated' },
    })
    assert.equal(otherAdmin.response.status, 403)

    const foreign = await request(`/api/v1/tournaments/${tournamentId}/teams/${foreignTeam._id}/qualification`, {
      method: 'POST',
      token: superToken,
      body: { status: 'qualified' },
    })
    assert.equal(foreign.response.status, 400)
    assert.match(foreign.payload.message, /does not belong/)
  })
})
