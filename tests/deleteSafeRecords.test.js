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
let ScoreEvent
let Court
let Tournament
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
    name: 'Safe Delete Open',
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
  const team = await Team.create({
    tournamentId,
    name,
    players: [playerA._id, playerB._id],
    leaderPlayerId: playerA._id,
    createdBy,
    registrationStatus: 'registered',
  })
  return { team, playerA, playerB }
}

async function createMatch({ token, tournamentId, teamA, teamB, startTime }) {
  const created = await request('/api/v1/matches', {
    method: 'POST',
    token,
    body: {
      tournamentId,
      teamA: String(teamA),
      teamB: String(teamB),
      matchDate: '2026-12-28',
      startTime,
      matchNumber: String(startTime).replace(':', ''),
    },
  })
  assert.equal(created.response.status, 201, created.payload.message)
  return created.payload.match
}

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, Match, Game, ScoreEvent, Court, Tournament, Series } = await import('../src/models/index.js'))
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

describe('safe record deletion', { concurrency: 1 }, () => {
  let token
  let adminToken
  let otherAdminToken
  let scorekeeperToken
  let viewerToken
  let admin
  let tournamentId
  let emptyTournamentId
  let unusedMatch
  let completedMatch
  let completedGame
  let unusedTeam
  let historicalTeam
  let historicalOpponent
  let unusedCourt
  let historicalCourt
  let scoreEventCount
  let standingsBefore
  let reportCountBefore

  test('sets up unused and historical records', async () => {
    token = await login('super@example.com')
    scorekeeperToken = await login('scorekeeper@example.com')
    viewerToken = await login('viewer@example.com')
    admin = await User.findOne({ email: 'super@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload(),
    })
    tournamentId = createdTournament.payload.tournament.id

    const emptyTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Empty Delete Cup' }),
    })
    emptyTournamentId = emptyTournament.payload.tournament.id

    const tadmin = await User.findOne({ email: 'tadmin@example.com' })
    tadmin.authorizedTournamentIds = [tournamentId, emptyTournamentId]
    await tadmin.save()
    adminToken = await login('tadmin@example.com')
    otherAdminToken = await login('other-tadmin@example.com')

    unusedTeam = await createRegisteredTeam({
      tournamentId,
      name: 'Unused Delete Team',
      createdBy: admin._id,
      prefix: 'SAFE-UNUSED',
    })
    const unusedOpponent = await createRegisteredTeam({
      tournamentId,
      name: 'Unused Opponent',
      createdBy: admin._id,
      prefix: 'SAFE-UNUSED-OPP',
    })
    historicalTeam = await createRegisteredTeam({
      tournamentId,
      name: 'Historical Team',
      createdBy: admin._id,
      prefix: 'SAFE-HIST',
    })
    historicalOpponent = await createRegisteredTeam({
      tournamentId,
      name: 'Historical Opponent',
      createdBy: admin._id,
      prefix: 'SAFE-HIST-OPP',
    })
    const completedTeam = await createRegisteredTeam({
      tournamentId,
      name: 'Completed Team',
      createdBy: admin._id,
      prefix: 'SAFE-COMP',
    })
    const completedOpponent = await createRegisteredTeam({
      tournamentId,
      name: 'Completed Opponent',
      createdBy: admin._id,
      prefix: 'SAFE-COMP-OPP',
    })

    unusedCourt = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Unused Court', code: 'UC1' },
      })
    ).payload.court
    historicalCourt = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'History Court', code: 'HC1' },
      })
    ).payload.court

    unusedMatch = await createMatch({
      token,
      tournamentId,
      teamA: unusedTeam.team._id,
      teamB: unusedOpponent.team._id,
      startTime: '09:00',
    })
    completedMatch = await createMatch({
      token,
      tournamentId,
      teamA: completedTeam.team._id,
      teamB: completedOpponent.team._id,
      startTime: '10:00',
    })
    const historicalMatch = await createMatch({
      token,
      tournamentId,
      teamA: historicalTeam.team._id,
      teamB: historicalOpponent.team._id,
      startTime: '11:00',
    })

    const scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })
    await request(`/api/v1/matches/${completedMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: historicalCourt.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    await request(`/api/v1/matches/${historicalMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: historicalCourt.id, assignedScorekeeperId: String(scorekeeper._id) },
    })

    await request(`/api/v1/matches/${completedMatch.id}/scoring/start`, { method: 'POST', token })
    const scoredPoint = await request(`/api/v1/matches/${completedMatch.id}/scoring/points`, {
      method: 'POST',
      token,
      body: { teamId: String(completedTeam.team._id), playerId: String(completedTeam.playerA._id) },
    })
    assert.equal(scoredPoint.response.status, 200, scoredPoint.payload.message)

    await Match.findByIdAndUpdate(completedMatch.id, {
      status: 'completed',
      winnerTeamId: completedTeam.team._id,
      completedAt: new Date(),
    })
    completedGame = await Game.findOneAndUpdate(
      { matchId: completedMatch.id, gameNumber: 1 },
      {
        status: 'completed',
        winnerTeamId: completedTeam.team._id,
        teamAScore: 15,
        teamBScore: 10,
        completedAt: new Date(),
      },
      { new: true },
    )

    await request(`/api/v1/matches/${historicalMatch.id}/scoring/start`, { method: 'POST', token })
    const historicalPoint = await request(`/api/v1/matches/${historicalMatch.id}/scoring/points`, {
      method: 'POST',
      token,
      body: { teamId: String(historicalTeam.team._id), playerId: String(historicalTeam.playerA._id) },
    })
    assert.equal(historicalPoint.response.status, 200, historicalPoint.payload.message)
    await Match.findByIdAndUpdate(historicalMatch.id, {
      status: 'completed',
      winnerTeamId: historicalTeam.team._id,
      completedAt: new Date(),
    })

    scoreEventCount = await ScoreEvent.countDocuments({ tournamentId })
    assert.equal(scoreEventCount > 0, true)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    assert.equal(standings.response.status, 200, standings.payload.message)
    standingsBefore = standings.payload.standings
    assert.equal(Array.isArray(standingsBefore), true)
    assert.equal(standingsBefore.some((row) => row.matchesWon > 0), true)

    const reports = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, { token })
    assert.equal(reports.response.status, 200, reports.payload.message)
    reportCountBefore = reports.payload.report.rows.length
    assert.equal(reportCountBefore >= 3, true)
  })

  test('permanently deletes an unused match and its empty set slots', async () => {
    const deleted = await request(`/api/v1/matches/${unusedMatch.id}`, {
      method: 'DELETE',
      token: adminToken,
    })
    assert.equal(deleted.response.status, 200, deleted.payload.message)
    assert.equal(deleted.payload.deleted, true)
    assert.equal(await Match.findById(unusedMatch.id), null)
    assert.equal(await Game.countDocuments({ matchId: unusedMatch.id }), 0)
    assert.ok(await Team.findById(unusedTeam.team._id))
  })

  test('refuses to delete a completed match and keeps scoring history', async () => {
    const beforeEvents = await ScoreEvent.find({ matchId: completedMatch.id }).lean()
    const blocked = await request(`/api/v1/matches/${completedMatch.id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /cannot be permanently deleted/)
    assert.ok(await Match.findById(completedMatch.id))
    const afterEvents = await ScoreEvent.find({ matchId: completedMatch.id }).lean()
    assert.equal(afterEvents.length, beforeEvents.length)
    const unchangedGame = await Game.findById(completedGame._id)
    assert.equal(unchangedGame.status, 'completed')
    assert.equal(unchangedGame.teamAScore, 15)
  })

  test('permanently deletes a tournament with no dependent records', async () => {
    const deleted = await request(`/api/v1/tournaments/${emptyTournamentId}`, {
      method: 'DELETE',
      token: adminToken,
    })
    assert.equal(deleted.response.status, 200, deleted.payload.message)
    assert.equal(deleted.payload.deleted, true)
    assert.equal(await Tournament.findById(emptyTournamentId), null)
  })

  test('refuses to delete a tournament with historical matches', async () => {
    const blocked = await request(`/api/v1/tournaments/${tournamentId}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /cannot be permanently deleted/)
    assert.ok(await Tournament.findById(tournamentId))
    assert.ok(await Match.findById(completedMatch.id))
    assert.equal(await ScoreEvent.countDocuments({ tournamentId }), scoreEventCount)
  })

  test('permanently deletes an unused team and keeps its players', async () => {
    const spare = await createRegisteredTeam({
      tournamentId,
      name: 'Spare Unused Team',
      createdBy: admin._id,
      prefix: 'SAFE-SPARE',
    })
    const deleted = await request(`/api/v1/teams/${spare.team._id}`, {
      method: 'DELETE',
      token: adminToken,
    })
    assert.equal(deleted.response.status, 200, deleted.payload.message)
    assert.equal(await Team.findById(spare.team._id), null)
    assert.ok(await Player.findById(spare.playerA._id))
    assert.ok(await Player.findById(spare.playerB._id))
  })

  test('refuses to delete a team used in historical matches', async () => {
    const blocked = await request(`/api/v1/teams/${historicalTeam.team._id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /cannot be permanently deleted/)
    assert.ok(await Team.findById(historicalTeam.team._id))
    assert.equal(await ScoreEvent.countDocuments({ teamId: historicalTeam.team._id }) > 0, true)
  })

  test('permanently deletes an unused court', async () => {
    const deleted = await request(`/api/v1/courts/${unusedCourt.id}`, {
      method: 'DELETE',
      token: adminToken,
    })
    assert.equal(deleted.response.status, 200, deleted.payload.message)
    assert.equal(await Court.findById(unusedCourt.id), null)
  })

  test('refuses to delete a court referenced by historical matches', async () => {
    const blocked = await request(`/api/v1/courts/${historicalCourt.id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /cannot be permanently deleted/)
    assert.ok(await Court.findById(historicalCourt.id))
    const assigned = await Match.findOne({ courtId: historicalCourt.id })
    assert.ok(assigned)
  })

  test('rejects unauthorized roles, unassigned admins, and invalid identifiers', async () => {
    const scorekeeperMatch = await request(`/api/v1/matches/${completedMatch.id}`, {
      method: 'DELETE',
      token: scorekeeperToken,
    })
    const viewerTournament = await request(`/api/v1/tournaments/${tournamentId}`, {
      method: 'DELETE',
      token: viewerToken,
    })
    const otherAdminTeam = await request(`/api/v1/teams/${historicalOpponent.team._id}`, {
      method: 'DELETE',
      token: otherAdminToken,
    })
    const scorekeeperCourt = await request(`/api/v1/courts/${historicalCourt.id}`, {
      method: 'DELETE',
      token: scorekeeperToken,
    })
    const anonymous = await request(`/api/v1/matches/${completedMatch.id}`, { method: 'DELETE' })
    const invalid = await request('/api/v1/matches/not-a-valid-id', {
      method: 'DELETE',
      token,
    })
    const missing = await request(`/api/v1/courts/${new mongoose.Types.ObjectId()}`, {
      method: 'DELETE',
      token,
    })

    assert.equal(scorekeeperMatch.response.status, 403)
    assert.equal(viewerTournament.response.status, 403)
    assert.equal(otherAdminTeam.response.status, 403)
    assert.equal(scorekeeperCourt.response.status, 403)
    assert.equal(anonymous.response.status, 401)
    assert.equal(invalid.response.status, 400)
    assert.equal(missing.response.status, 404)
    assert.ok(await Match.findById(completedMatch.id))
    assert.ok(await Tournament.findById(tournamentId))
    assert.ok(await Team.findById(historicalOpponent.team._id))
    assert.ok(await Court.findById(historicalCourt.id))
  })

  test('keeps historical results, standings, reports, and ScoreEvents intact', async () => {
    assert.equal(await ScoreEvent.countDocuments({ tournamentId }), scoreEventCount)
    const completed = await Match.findById(completedMatch.id)
    assert.equal(completed.status, 'completed')
    assert.ok(completed.winnerTeamId)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    assert.equal(standings.response.status, 200, standings.payload.message)
    assert.deepEqual(standings.payload.standings, standingsBefore)

    const reports = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, { token })
    assert.equal(reports.response.status, 200, reports.payload.message)
    const reportRows = reports.payload.report.rows
    assert.equal(reportRows.length, reportCountBefore - 1)
    assert.equal(reportRows.some((row) => row.matchStatus === 'completed'), true)
    assert.equal(reportRows.some((row) => row.matchNumber === completedMatch.matchCode), true)

    const seriesCount = await Series.countDocuments({ tournamentId })
    assert.equal(seriesCount, 0)
  })
})
