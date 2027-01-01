import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'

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
let Tournament
let Court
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
  mongoServer = await MongoMemoryServer.create({
    instance: { launchTimeout: 60000 },
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, Match, Game, Tournament, Court } = await import('../src/models/index.js'))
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

describe('dashboard summary', { concurrency: 1 }, () => {
  let superToken
  let adminToken
  let otherAdminToken
  let scorekeeperToken
  let viewerToken
  let admin
  let tournament
  let otherTournament
  let teamA
  let teamB
  let liveMatch
  let completedMatch

  test('rejects unauthenticated dashboard requests', async () => {
    const { response, payload } = await request('/api/v1/dashboard/summary')
    assert.equal(response.status, 401)
    assert.equal(payload.success, false)
  })

  test('returns authorized KPI counts and match sections', async () => {
    const superAdmin = await createUser({ email: 'super-dash@example.com', role: 'super_admin' })
    admin = await createUser({ email: 'tadmin-dash@example.com', role: 'tournament_admin' })
    await createUser({ email: 'other-tadmin-dash@example.com', role: 'tournament_admin' })
    await createUser({ email: 'scorekeeper-dash@example.com', role: 'scorekeeper' })
    await createUser({ email: 'viewer-dash@example.com', role: 'viewer' })

    superToken = await login('super-dash@example.com')
    adminToken = await login('tadmin-dash@example.com')
    otherAdminToken = await login('other-tadmin-dash@example.com')
    scorekeeperToken = await login('scorekeeper-dash@example.com')
    viewerToken = await login('viewer-dash@example.com')

    tournament = await Tournament.create({
      name: 'Dashboard Open',
      startDate: new Date('2026-12-30'),
      venue: 'Main Hall',
      status: 'ongoing',
      assignedAdminIds: [admin._id],
      createdBy: superAdmin._id,
    })
    otherTournament = await Tournament.create({
      name: 'Hidden Open',
      startDate: new Date('2026-12-31'),
      venue: 'Side Hall',
      status: 'draft',
      assignedAdminIds: [],
      createdBy: superAdmin._id,
    })
    await Tournament.create({
      name: 'Upcoming Open',
      startDate: new Date('2027-01-05'),
      venue: 'Main Hall',
      status: 'upcoming',
      assignedAdminIds: [admin._id],
      createdBy: superAdmin._id,
    })

    teamA = await createRegisteredTeam({
      tournamentId: tournament._id,
      name: 'Alpha',
      createdBy: superAdmin._id,
      prefix: 'DA',
    })
    teamB = await createRegisteredTeam({
      tournamentId: tournament._id,
      name: 'Bravo',
      createdBy: superAdmin._id,
      prefix: 'DB',
    })
    const hiddenA = await createRegisteredTeam({
      tournamentId: otherTournament._id,
      name: 'Hidden A',
      createdBy: superAdmin._id,
      prefix: 'HA',
    })
    const hiddenB = await createRegisteredTeam({
      tournamentId: otherTournament._id,
      name: 'Hidden B',
      createdBy: superAdmin._id,
      prefix: 'HB',
    })

    const court = await Court.create({
      name: 'Court 1',
      code: 'C1',
      createdBy: superAdmin._id,
    })

    liveMatch = await Match.create({
      tournamentId: tournament._id,
      matchNumber: 1,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'live',
      matchDate: new Date('2026-12-30'),
      startTime: '10:00',
      courtId: court._id,
      startedAt: new Date(),
      createdBy: superAdmin._id,
    })
    await Game.create({
      matchId: liveMatch._id,
      gameNumber: 1,
      status: 'completed',
      teamAScore: 15,
      teamBScore: 8,
      winnerTeamId: teamA._id,
    })
    await Game.create({
      matchId: liveMatch._id,
      gameNumber: 2,
      status: 'live',
      teamAScore: 9,
      teamBScore: 7,
    })

    await Match.create({
      tournamentId: tournament._id,
      matchNumber: 2,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'scheduled',
      matchDate: new Date('2026-12-31'),
      startTime: '11:00',
      createdBy: superAdmin._id,
    })
    await Match.create({
      tournamentId: tournament._id,
      matchNumber: 3,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'ready',
      matchDate: new Date('2026-12-30'),
      startTime: '14:00',
      courtId: court._id,
      createdBy: superAdmin._id,
    })
    completedMatch = await Match.create({
      tournamentId: tournament._id,
      matchNumber: 4,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'completed',
      matchDate: new Date('2026-12-29'),
      startTime: '09:00',
      winnerTeamId: teamB._id,
      completedAt: new Date('2026-12-29T12:00:00.000Z'),
      createdBy: superAdmin._id,
    })
    await Game.create({
      matchId: completedMatch._id,
      gameNumber: 1,
      status: 'completed',
      teamAScore: 12,
      teamBScore: 15,
      winnerTeamId: teamB._id,
    })
    await Game.create({
      matchId: completedMatch._id,
      gameNumber: 2,
      status: 'completed',
      teamAScore: 10,
      teamBScore: 15,
      winnerTeamId: teamB._id,
    })
    await Game.create({
      matchId: completedMatch._id,
      gameNumber: 3,
      status: 'not_required',
      teamAScore: 0,
      teamBScore: 0,
    })
    await Match.create({
      tournamentId: tournament._id,
      matchNumber: 5,
      teamA: teamA._id,
      teamB: teamB._id,
      status: 'cancelled',
      matchDate: new Date('2026-12-28'),
      startTime: '09:00',
      createdBy: superAdmin._id,
    })
    await Match.create({
      tournamentId: otherTournament._id,
      matchNumber: 1,
      teamA: hiddenA._id,
      teamB: hiddenB._id,
      status: 'completed',
      matchDate: new Date('2026-12-29'),
      startTime: '16:00',
      winnerTeamId: hiddenA._id,
      completedAt: new Date(),
      createdBy: superAdmin._id,
    })

    const { response, payload } = await request('/api/v1/dashboard/summary', { token: superToken })
    assert.equal(response.status, 200)
    assert.equal(payload.success, true)
    assert.equal(payload.kpis.totalTournaments, 3)
    assert.equal(payload.kpis.draftTournaments, 1)
    assert.equal(payload.kpis.upcomingTournaments, 1)
    assert.equal(payload.kpis.ongoingTournaments, 1)
    assert.equal(payload.kpis.totalTeams, 4)
    assert.equal(payload.kpis.totalPlayers, 8)
    assert.equal(payload.kpis.totalMatches, 5)
    assert.equal(payload.kpis.liveMatches, 1)
    assert.equal(payload.kpis.upcomingMatches, 2)
    assert.equal(payload.kpis.completedMatches, 2)
    assert.equal(payload.liveMatches.length, 1)
    assert.equal(payload.liveMatches[0].matchCode, '1')
    assert.equal(payload.liveMatches[0].currentSet, 2)
    assert.equal(payload.liveMatches[0].teamAScore, 9)
    assert.equal(payload.liveMatches[0].teamBScore, 7)
    assert.equal(payload.liveMatches[0].court.name, 'Court 1')
    assert.equal(payload.upcomingMatches.length, 2)
    assert.equal(payload.upcomingMatches[0].matchCode, '3')
    const hiddenResult = payload.recentResults.find((item) => item.tournamentName === 'Hidden Open')
    assert.equal(hiddenResult.winnerName, 'Hidden A')
    const completedResult = payload.recentResults.find((item) => item.matchCode === '4')
    assert.equal(completedResult.winnerName, 'Bravo')
    assert.equal(completedResult.sets.length, 2)
    assert.equal(completedResult.sets[0].teamBScore, 15)
    assert.equal(completedResult.teamATournamentPoints, 0)
    assert.equal(completedResult.teamBTournamentPoints, 2)
    assert.equal(payload.teams.performance[0].wins >= 1, true)
    assert.equal(payload.permissions.canManage, true)
  })

  test('limits tournament admin data to authorized tournaments', async () => {
    const { response, payload } = await request('/api/v1/dashboard/summary', { token: adminToken })
    assert.equal(response.status, 200)
    assert.equal(payload.kpis.totalTournaments, 2)
    assert.equal(payload.kpis.draftTournaments, 0)
    assert.equal(payload.kpis.totalTeams, 2)
    assert.equal(payload.kpis.totalPlayers, 4)
    assert.equal(payload.kpis.totalMatches, 4)
    assert.equal(payload.kpis.completedMatches, 1)
    assert.equal(payload.recentResults.some((item) => item.tournamentName === 'Hidden Open'), false)
    assert.equal(payload.tournaments.some((item) => item.name === 'Hidden Open'), false)
    assert.equal(payload.permissions.canManage, true)
  })

  test('returns empty scoped data for an unassigned tournament admin', async () => {
    const { response, payload } = await request('/api/v1/dashboard/summary', { token: otherAdminToken })
    assert.equal(response.status, 200)
    assert.equal(payload.kpis.totalTournaments, 0)
    assert.equal(payload.kpis.totalTeams, 0)
    assert.equal(payload.kpis.totalMatches, 0)
    assert.equal(payload.liveMatches.length, 0)
    assert.equal(payload.permissions.canManage, true)
  })

  test('allows scorekeeper and viewer to read dashboard data without manage permission', async () => {
    const scorekeeper = await request('/api/v1/dashboard/summary', { token: scorekeeperToken })
    const viewer = await request('/api/v1/dashboard/summary', { token: viewerToken })

    assert.equal(scorekeeper.response.status, 200)
    assert.equal(viewer.response.status, 200)
    assert.equal(scorekeeper.payload.kpis.liveMatches, 1)
    assert.equal(viewer.payload.kpis.completedMatches, 2)
    assert.equal(scorekeeper.payload.permissions.canManage, false)
    assert.equal(scorekeeper.payload.permissions.canScore, true)
    assert.equal(viewer.payload.permissions.canManage, false)
    assert.equal(viewer.payload.permissions.canScore, false)
  })
})
