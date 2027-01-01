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
let closeSocketServer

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
  const playerA = await Player.create({
    name: `${prefix} A`,
    employeeId: `${prefix}-A`,
    phone: `017${prefix}`,
  })
  const playerB = await Player.create({
    name: `${prefix} B`,
    employeeId: `${prefix}-B`,
    phone: `018${prefix}`,
  })
  return Team.create({
    tournamentId,
    name,
    players: [playerA._id, playerB._id],
    leaderPlayerId: playerA._id,
    createdBy,
    registrationStatus: 'registered',
  })
}

async function completeStraightSets(match, winnerIsTeamA) {
  const winnerTeamId = winnerIsTeamA ? match.teamA : match.teamB
  await Game.create([
    {
      matchId: match._id,
      gameNumber: 1,
      status: 'completed',
      teamAScore: winnerIsTeamA ? 15 : 8,
      teamBScore: winnerIsTeamA ? 8 : 15,
      winnerTeamId,
    },
    {
      matchId: match._id,
      gameNumber: 2,
      status: 'completed',
      teamAScore: winnerIsTeamA ? 15 : 9,
      teamBScore: winnerIsTeamA ? 9 : 15,
      winnerTeamId,
    },
    {
      matchId: match._id,
      gameNumber: 3,
      status: 'completed',
      teamAScore: winnerIsTeamA ? 15 : 0,
      teamBScore: winnerIsTeamA ? 0 : 15,
      winnerTeamId,
      autoAwarded: true,
    },
  ])
  match.status = 'completed'
  match.winnerTeamId = winnerTeamId
  match.teamATotalPoints = winnerIsTeamA ? 45 : 17
  match.teamBTotalPoints = winnerIsTeamA ? 17 : 45
  await match.save()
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
  const socketModule = await import('../src/config/socket.js')
  closeSocketServer = socketModule.closeSocketServer

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  socketModule.initializeSocket(server)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (closeSocketServer) {
    await closeSocketServer()
  } else if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
  await mongoose.disconnect()
  if (mongoServer) {
    await mongoServer.stop()
  }
})

describe('phase 5.6 operational audit API', { concurrency: 1 }, () => {
  let superToken
  let adminToken
  let otherAdminToken
  let scorekeeperToken
  let otherScorekeeperToken
  let viewerToken
  let admin
  let scorekeeper
  let tournamentId
  let otherTournamentId
  let teamA
  let teamB
  let court
  let assignedMatch
  let leagueMatch
  let knockoutMatch

  before(async () => {
    await createUser({ email: 'audit-super@example.com', role: 'super_admin' })
    admin = await createUser({ email: 'audit-admin@example.com', role: 'tournament_admin' })
    await createUser({ email: 'audit-other-admin@example.com', role: 'tournament_admin' })
    scorekeeper = await createUser({ email: 'audit-scorekeeper@example.com', role: 'scorekeeper' })
    await createUser({ email: 'audit-other-scorekeeper@example.com', role: 'scorekeeper' })
    await createUser({ email: 'audit-viewer@example.com', role: 'viewer' })

    superToken = await login('audit-super@example.com')
    const tournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: { name: 'Audit Open', venue: 'Main Hall', tournamentDate: '2027-01-02' },
    })
    assert.equal(tournament.response.status, 201, tournament.payload.message)
    tournamentId = tournament.payload.tournament.id

    const other = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: { name: 'Other Audit Open', venue: 'Side Hall', tournamentDate: '2027-01-03' },
    })
    otherTournamentId = other.payload.tournament.id

    admin.authorizedTournamentIds = [tournamentId]
    await admin.save()
    adminToken = await login('audit-admin@example.com')
    otherAdminToken = await login('audit-other-admin@example.com')
    scorekeeperToken = await login('audit-scorekeeper@example.com')
    otherScorekeeperToken = await login('audit-other-scorekeeper@example.com')
    viewerToken = await login('audit-viewer@example.com')

    teamA = await createRegisteredTeam({ tournamentId, name: 'Audit A', createdBy: admin._id, prefix: 'AUA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Audit B', createdBy: admin._id, prefix: 'AUB' })
    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token: superToken,
        body: { name: 'Audit Court', code: 'AUD1' },
      })
    ).payload.court

    const createdMatch = await request('/api/v1/matches', {
      method: 'POST',
      token: superToken,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2027-01-02',
        startTime: '19:00',
        matchNumber: '001',
      },
    })
    assert.equal(createdMatch.response.status, 201, createdMatch.payload.message)
    assignedMatch = createdMatch.payload.match

    const assigned = await request(`/api/v1/matches/${assignedMatch.id}/assignment`, {
      method: 'POST',
      token: superToken,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    assert.equal(assigned.response.status, 200, assigned.payload.message)

    leagueMatch = await Match.create({
      tournamentId,
      matchNumber: 20,
      teamA: teamA._id,
      teamB: teamB._id,
      stage: 'league',
      matchDate: new Date('2027-01-02T00:00:00.000Z'),
      startTime: '10:00',
      createdBy: admin._id,
    })
    knockoutMatch = await Match.create({
      tournamentId,
      matchNumber: 21,
      teamA: teamA._id,
      teamB: teamB._id,
      stage: 'knockout',
      bracketKey: 'group-a',
      fixtureKey: 'final',
      matchDate: new Date('2027-01-02T00:00:00.000Z'),
      startTime: '16:00',
      createdBy: admin._id,
    })
    await completeStraightSets(leagueMatch, true)
    await completeStraightSets(knockoutMatch, true)
  })

  test('rejects unauthenticated and viewer writes, and isolates tournament admins', async () => {
    const unauthenticated = await request(`/api/v1/tournaments/${tournamentId}`)
    assert.equal(unauthenticated.response.status, 401)

    const viewerWrite = await request('/api/v1/matches', {
      method: 'POST',
      token: viewerToken,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2027-01-02',
        startTime: '11:00',
        matchNumber: '002',
      },
    })
    assert.equal(viewerWrite.response.status, 403)

    const otherAdmin = await request(`/api/v1/tournaments/${tournamentId}`, { token: otherAdminToken })
    assert.equal(otherAdmin.response.status, 403)

    const assignedAdmin = await request(`/api/v1/tournaments/${tournamentId}`, { token: adminToken })
    assert.equal(assignedAdmin.response.status, 200, assignedAdmin.payload.message)
  })

  test('lets only the assigned scorekeeper score and hides private scorekeeper fields from viewers', async () => {
    const viewerMatch = await request(`/api/v1/matches/${assignedMatch.id}`, { token: viewerToken })
    assert.equal(viewerMatch.response.status, 200, viewerMatch.payload.message)
    assert.equal(viewerMatch.payload.match.assignedScorekeeper.name.length > 0, true)
    assert.equal('email' in viewerMatch.payload.match.assignedScorekeeper, false)
    assert.equal('employeeId' in viewerMatch.payload.match.assignedScorekeeper, false)

    const viewerBoard = await request(`/api/v1/matches/${assignedMatch.id}/scoreboard`, { token: viewerToken })
    assert.equal(viewerBoard.response.status, 200, viewerBoard.payload.message)
    assert.equal('email' in (viewerBoard.payload.scoreboard.match.assignedScorekeeper || {}), false)
    assert.equal('employeeId' in (viewerBoard.payload.scoreboard.match.assignedScorekeeper || {}), false)

    const managerBoard = await request(`/api/v1/matches/${assignedMatch.id}/scoreboard`, { token: adminToken })
    assert.equal(managerBoard.response.status, 200, managerBoard.payload.message)
    assert.equal(managerBoard.payload.scoreboard.match.assignedScorekeeper.email, 'audit-scorekeeper@example.com')

    const otherScore = await request(`/api/v1/matches/${assignedMatch.id}/scoring/start`, {
      method: 'POST',
      token: otherScorekeeperToken,
    })
    assert.equal(otherScore.response.status, 403)

    const viewerScore = await request(`/api/v1/matches/${assignedMatch.id}/scoring/start`, {
      method: 'POST',
      token: viewerToken,
    })
    assert.equal(viewerScore.response.status, 403)

    const viewerPlayer = await request(`/api/v1/players/${teamA.players[0]}`, { token: viewerToken })
    assert.equal(viewerPlayer.response.status, 200, viewerPlayer.payload.message)
    assert.equal('phone' in viewerPlayer.payload.player, false)
    assert.equal('employeeId' in viewerPlayer.payload.player, false)
  })

  test('keeps knockout results out of official standings, team reports, and dashboard counts', async () => {
    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token: adminToken })
    assert.equal(standings.response.status, 200, standings.payload.message)
    const teamStanding = standings.payload.standings.find((row) => row.teamId === String(teamA._id))
    assert.equal(teamStanding.matchesPlayed, 1)
    assert.equal(teamStanding.tournamentPoints, 3)

    const teamReport = await request(`/api/v1/reports/teams?tournamentId=${tournamentId}&teamId=${teamA._id}`, {
      token: adminToken,
    })
    assert.equal(teamReport.response.status, 200, teamReport.payload.message)
    assert.equal(teamReport.payload.report.performance.matchesPlayed, 1)
    assert.equal(teamReport.payload.report.performance.tournamentPoints, 3)

    const dashboard = await request(`/api/v1/dashboard/summary?tournamentId=${tournamentId}`, { token: adminToken })
    assert.equal(dashboard.response.status, 200, dashboard.payload.message)
    assert.equal(dashboard.payload.operations.kpis.leagueMatches >= 1, true)
    assert.equal(dashboard.payload.operations.kpis.knockoutMatches, 1)
    assert.equal(dashboard.payload.operations.kpis.completedMatches >= 2, true)

    const results = await request(`/api/v1/matches/results?tournamentId=${tournamentId}&competition=group-a`, {
      token: viewerToken,
    })
    assert.equal(results.response.status, 200, results.payload.message)
    const knockoutResult = results.payload.items.find((item) => item.id === String(knockoutMatch._id))
    assert.ok(knockoutResult)
    assert.equal(knockoutResult.sets[2].autoAwarded, true)
    assert.equal(knockoutResult.sets[2].teamAScore, 15)
    assert.equal(knockoutResult.sets[2].teamBScore, 0)

    const operations = await request(`/api/v1/reports/operations?tournamentId=${tournamentId}`, { token: viewerToken })
    assert.equal(operations.response.status, 200, operations.payload.message)
    assert.equal(Array.isArray(operations.payload.report.standings), true)
  })

  test('keeps stored match dates and Dhaka weekdays on the schedule', async () => {
    const schedule = await request(`/api/v1/matches/schedule?tournamentId=${tournamentId}`, { token: adminToken })
    assert.equal(schedule.response.status, 200, schedule.payload.message)
    const item = schedule.payload.items.find((match) => match.id === assignedMatch.id)
    assert.equal(item.matchDate, '2027-01-02')
    assert.equal(item.day, 'Saturday')
  })
})
