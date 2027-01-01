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

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, Match, Game, ScoreEvent } = await import('../src/models/index.js'))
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

describe('team deletion', { concurrency: 1 }, () => {
  let token
  let adminToken
  let otherAdminToken
  let scorekeeperToken
  let viewerToken
  let admin
  let tournamentId
  let unused
  let assigned
  let assignedOpponent
  let scored
  let scoredOpponent
  let assignedMatch
  let scoredMatch
  let scoredGame
  let scoreEventCount

  test('sets up unused, assigned, and scored teams', async () => {
    token = await login('super@example.com')
    scorekeeperToken = await login('scorekeeper@example.com')
    viewerToken = await login('viewer@example.com')
    admin = await User.findOne({ email: 'super@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Team Delete Guard Open',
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
    adminToken = await login('tadmin@example.com')
    otherAdminToken = await login('other-tadmin@example.com')

    unused = await createRegisteredTeam({
      tournamentId,
      name: 'Unused Team',
      createdBy: admin._id,
      prefix: 'DEL-UNUSED',
    })
    assigned = await createRegisteredTeam({
      tournamentId,
      name: 'Assigned Team',
      createdBy: admin._id,
      prefix: 'DEL-ASSIGNED',
    })
    assignedOpponent = await createRegisteredTeam({
      tournamentId,
      name: 'Assigned Opponent',
      createdBy: admin._id,
      prefix: 'DEL-ASSIGNED-OPP',
    })
    scored = await createRegisteredTeam({
      tournamentId,
      name: 'Scored Team',
      createdBy: admin._id,
      prefix: 'DEL-SCORED',
    })
    scoredOpponent = await createRegisteredTeam({
      tournamentId,
      name: 'Scored Opponent',
      createdBy: admin._id,
      prefix: 'DEL-SCORED-OPP',
    })

    assignedMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(assigned.team._id),
          teamB: String(assignedOpponent.team._id),
          matchDate: '2026-12-28',
          startTime: '10:00',
          matchNumber: '001',
        },
      })
    ).payload.match

    const court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 01', code: 'C01' },
      })
    ).payload.court
    const scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    scoredMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(scored.team._id),
          teamB: String(scoredOpponent.team._id),
          matchDate: '2026-12-28',
          startTime: '11:00',
          matchNumber: '002',
        },
      })
    ).payload.match

    await request(`/api/v1/matches/${scoredMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    await request(`/api/v1/matches/${scoredMatch.id}/scoring/start`, { method: 'POST', token })
    const scoredPoint = await request(`/api/v1/matches/${scoredMatch.id}/scoring/points`, {
      method: 'POST',
      token,
      body: { teamId: String(scored.team._id), playerId: String(scored.playerA._id) },
    })
    assert.equal(scoredPoint.response.status, 200, scoredPoint.payload.message)

    await Match.findByIdAndUpdate(scoredMatch.id, {
      status: 'completed',
      winnerTeamId: scored.team._id,
      completedAt: new Date(),
    })
    scoredGame = await Game.findOneAndUpdate(
      { matchId: scoredMatch.id, gameNumber: 1 },
      {
        status: 'completed',
        winnerTeamId: scored.team._id,
        teamAScore: 21,
        teamBScore: 15,
        completedAt: new Date(),
      },
      { new: true },
    )
    scoreEventCount = await ScoreEvent.countDocuments({ teamId: scored.team._id })
    assert.equal(scoreEventCount > 0, true)
    assert.ok(scoredGame)
  })

  test('permanently deletes a team with no historical references and keeps its players', async () => {
    const playerIds = unused.team.players.map(String)
    const deleted = await request(`/api/v1/teams/${unused.team._id}`, {
      method: 'DELETE',
      token: adminToken,
    })
    assert.equal(deleted.response.status, 200)
    assert.equal(deleted.payload.deleted, true)
    assert.equal(await Team.findById(unused.team._id), null)
    assert.ok(await Player.findById(playerIds[0]))
    assert.ok(await Player.findById(playerIds[1]))

    const missing = await request(`/api/v1/teams/${unused.team._id}`, { token })
    assert.equal(missing.response.status, 404)
  })

  test('refuses to delete a team already assigned to a match', async () => {
    const blocked = await request(`/api/v1/teams/${assigned.team._id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /cannot be permanently deleted/)
    assert.ok(await Team.findById(assigned.team._id))
    const unchangedMatch = await Match.findById(assignedMatch.id)
    assert.equal(String(unchangedMatch.teamA), String(assigned.team._id))
    assert.ok(await Player.findById(assigned.playerA._id))
    assert.ok(await Player.findById(assigned.playerB._id))
  })

  test('refuses to delete a team with completed match and scoring history', async () => {
    const beforeEvents = await ScoreEvent.find({ teamId: scored.team._id }).lean()
    const blocked = await request(`/api/v1/teams/${scored.team._id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.ok(await Team.findById(scored.team._id))
    const afterEvents = await ScoreEvent.find({ teamId: scored.team._id }).lean()
    assert.equal(afterEvents.length, beforeEvents.length)
    const unchangedMatch = await Match.findById(scoredMatch.id)
    assert.equal(unchangedMatch.status, 'completed')
    assert.equal(String(unchangedMatch.winnerTeamId), String(scored.team._id))
    const unchangedGame = await Game.findById(scoredGame._id)
    assert.equal(unchangedGame.status, 'completed')
    assert.equal(String(unchangedGame.winnerTeamId), String(scored.team._id))
    assert.ok(await Player.findById(scored.playerA._id))
    assert.ok(await Player.findById(scored.playerB._id))
  })

  test('rejects unauthorized roles, unassigned admins, and invalid identifiers', async () => {
    const scorekeeper = await request(`/api/v1/teams/${assignedOpponent.team._id}`, {
      method: 'DELETE',
      token: scorekeeperToken,
    })
    const viewer = await request(`/api/v1/teams/${assignedOpponent.team._id}`, {
      method: 'DELETE',
      token: viewerToken,
    })
    const otherAdmin = await request(`/api/v1/teams/${assignedOpponent.team._id}`, {
      method: 'DELETE',
      token: otherAdminToken,
    })
    const anonymous = await request(`/api/v1/teams/${assignedOpponent.team._id}`, { method: 'DELETE' })
    const invalid = await request('/api/v1/teams/not-a-valid-id', {
      method: 'DELETE',
      token,
    })
    const missing = await request(`/api/v1/teams/${new mongoose.Types.ObjectId()}`, {
      method: 'DELETE',
      token,
    })

    assert.equal(scorekeeper.response.status, 403)
    assert.equal(viewer.response.status, 403)
    assert.equal(otherAdmin.response.status, 403)
    assert.equal(anonymous.response.status, 401)
    assert.equal(invalid.response.status, 400)
    assert.equal(missing.response.status, 404)
    assert.ok(await Team.findById(assignedOpponent.team._id))
  })
})
