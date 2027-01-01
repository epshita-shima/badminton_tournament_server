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

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team } = await import('../src/models/index.js'))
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

describe('phase 2 authorization', { concurrency: 1 }, () => {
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
  let playerId

  test('sets up role accounts and an assigned match', async () => {
    await createUser({ email: 'sec-super@example.com', role: 'super_admin' })
    admin = await createUser({ email: 'sec-admin@example.com', role: 'tournament_admin' })
    await createUser({ email: 'sec-other-admin@example.com', role: 'tournament_admin' })
    scorekeeper = await createUser({ email: 'sec-scorekeeper@example.com', role: 'scorekeeper' })
    await createUser({ email: 'sec-other-scorekeeper@example.com', role: 'scorekeeper' })
    await createUser({ email: 'sec-viewer@example.com', role: 'viewer' })

    superToken = await login('sec-super@example.com')
    const tournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: { name: 'Security Open', venue: 'Main Hall', tournamentDate: '2027-01-02' },
    })
    assert.equal(tournament.response.status, 201, tournament.payload.message)
    tournamentId = tournament.payload.tournament.id

    const other = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: { name: 'Other Security Open', venue: 'Side Hall', tournamentDate: '2027-01-03' },
    })
    otherTournamentId = other.payload.tournament.id

    admin.authorizedTournamentIds = [tournamentId]
    await admin.save()
    adminToken = await login('sec-admin@example.com')
    otherAdminToken = await login('sec-other-admin@example.com')
    scorekeeperToken = await login('sec-scorekeeper@example.com')
    otherScorekeeperToken = await login('sec-other-scorekeeper@example.com')
    viewerToken = await login('sec-viewer@example.com')

    teamA = await createRegisteredTeam({ tournamentId, name: 'Security A', createdBy: admin._id, prefix: 'SEA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Security B', createdBy: admin._id, prefix: 'SEB' })
    playerId = String(teamA.players[0])
    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token: superToken,
        body: { name: 'Security Court', code: 'SEC1' },
      })
    ).payload.court

    assignedMatch = (
      await request('/api/v1/matches', {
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
    ).payload.match

    const assigned = await request(`/api/v1/matches/${assignedMatch.id}/assignment`, {
      method: 'POST',
      token: superToken,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    assert.equal(assigned.response.status, 200, assigned.payload.message)
  })

  test('lets a super admin grant and revoke tournament access', async () => {
    const target = await User.findOne({ email: 'sec-other-admin@example.com' })
    const granted = await request(`/api/v1/users/${target._id}`, {
      method: 'PATCH',
      token: superToken,
      body: { authorizedTournamentIds: [otherTournamentId] },
    })
    assert.equal(granted.response.status, 200, granted.payload.message)
    assert.deepEqual(granted.payload.user.authorizedTournamentIds, [otherTournamentId])

    const revoked = await request(`/api/v1/users/${target._id}`, {
      method: 'PATCH',
      token: superToken,
      body: { authorizedTournamentIds: [] },
    })
    assert.equal(revoked.response.status, 200, revoked.payload.message)
    assert.deepEqual(revoked.payload.user.authorizedTournamentIds, [])
  })

  test('stops a tournament admin from granting tournament access', async () => {
    const target = await User.findOne({ email: 'sec-viewer@example.com' })
    const denied = await request(`/api/v1/users/${target._id}`, {
      method: 'PATCH',
      token: adminToken,
      body: { authorizedTournamentIds: [tournamentId] },
    })
    assert.equal(denied.response.status, 403)

    const created = await request('/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Escalated Admin',
        email: 'escalated@example.com',
        password: 'password123',
        role: 'tournament_admin',
        authorizedTournamentIds: [otherTournamentId],
      },
    })
    assert.equal(created.response.status, 403)
  })

  test('stops a tournament admin from escalating their own access', async () => {
    const denied = await request(`/api/v1/users/${admin._id}`, {
      method: 'PATCH',
      token: adminToken,
      body: { authorizedTournamentIds: [tournamentId, otherTournamentId] },
    })
    assert.equal(denied.response.status, 403)

    const stored = await User.findById(admin._id)
    assert.deepEqual(stored.authorizedTournamentIds.map(String), [tournamentId])

    const otherTournament = await request(`/api/v1/tournaments/${otherTournamentId}`, { token: adminToken })
    assert.equal(otherTournament.response.status, 403)
    assert.equal(otherAdminToken.length > 0, true)
  })

  test('lets the assigned scorekeeper score and blocks other scorekeepers and viewers', async () => {
    const started = await request(`/api/v1/matches/${assignedMatch.id}/scoring/start`, {
      method: 'POST',
      token: scorekeeperToken,
    })
    assert.equal(started.response.status, 200, started.payload.message)

    const scored = await request(`/api/v1/matches/${assignedMatch.id}/scoring/points`, {
      method: 'POST',
      token: scorekeeperToken,
      body: { teamId: String(teamA._id), playerId },
    })
    assert.equal(scored.response.status, 200, scored.payload.message)

    const otherScore = await request(`/api/v1/matches/${assignedMatch.id}/scoring/points`, {
      method: 'POST',
      token: otherScorekeeperToken,
      body: { teamId: String(teamB._id), playerId: String(teamB.players[0]) },
    })
    assert.equal(otherScore.response.status, 403)

    const viewerScore = await request(`/api/v1/matches/${assignedMatch.id}/scoring/points`, {
      method: 'POST',
      token: viewerToken,
      body: { teamId: String(teamA._id), playerId },
    })
    assert.equal(viewerScore.response.status, 403)

    const viewerUndo = await request(`/api/v1/matches/${assignedMatch.id}/scoring/undo`, {
      method: 'POST',
      token: viewerToken,
    })
    assert.equal(viewerUndo.response.status, 403)
  })

  test('hides staff player fields from viewers and keeps them for admins', async () => {
    const viewerPlayer = await request(`/api/v1/players/${playerId}`, { token: viewerToken })
    assert.equal(viewerPlayer.response.status, 200, viewerPlayer.payload.message)
    assert.equal('phone' in viewerPlayer.payload.player, false)
    assert.equal('employeeId' in viewerPlayer.payload.player, false)

    const adminPlayer = await request(`/api/v1/players/${playerId}`, { token: adminToken })
    assert.equal(adminPlayer.response.status, 200, adminPlayer.payload.message)
    assert.equal(adminPlayer.payload.player.employeeId, 'SEA-A')
    assert.equal(adminPlayer.payload.player.phone, '017SEA')

    const publicProfile = await request(`/api/v1/public/players/${playerId}`)
    assert.equal(publicProfile.response.status, 200, publicProfile.payload.message)
    assert.equal('phone' in publicProfile.payload.player, false)
    assert.equal('employeeId' in publicProfile.payload.player, false)
  })

  test('keeps the public live scoreboard readable without login', async () => {
    const board = await request(`/api/v1/public/matches/${assignedMatch.id}/scoreboard`)
    assert.equal(board.response.status, 200, board.payload.message)
    assert.equal(board.payload.scoreboard.publicView, true)
  })

  test('blocks unfinished tournament completion and scorekeeper changes after a match is completed', async () => {
    const ongoing = await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token: superToken,
      body: { status: 'upcoming' },
    })
    assert.equal(ongoing.response.status, 200, ongoing.payload.message)
    const startedTournament = await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token: superToken,
      body: { status: 'ongoing' },
    })
    assert.equal(startedTournament.response.status, 200, startedTournament.payload.message)

    const blocked = await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token: superToken,
      body: { status: 'completed' },
    })
    assert.equal(blocked.response.status, 409)

    async function scoreMany(team, player, count) {
      for (let index = 0; index < count; index += 1) {
        const result = await request(`/api/v1/matches/${assignedMatch.id}/scoring/points`, {
          method: 'POST',
          token: scorekeeperToken,
          body: { teamId: String(team._id), playerId: String(player) },
        })
        assert.equal(result.response.status, 200, result.payload.message)
      }
    }

    await scoreMany(teamA, teamA.players[0], 14)
    await request(`/api/v1/matches/${assignedMatch.id}/scoring/next-game`, {
      method: 'POST',
      token: scorekeeperToken,
    })
    await scoreMany(teamA, teamA.players[0], 15)

    const completedBoard = await request(`/api/v1/matches/${assignedMatch.id}/scoreboard`, { token: scorekeeperToken })
    assert.equal(completedBoard.payload.scoreboard.match.status, 'completed')

    const scorekeeperUndo = await request(`/api/v1/matches/${assignedMatch.id}/scoring/undo`, {
      method: 'POST',
      token: scorekeeperToken,
    })
    assert.equal(scorekeeperUndo.response.status, 403)

    const viewerCorrect = await request(`/api/v1/matches/${assignedMatch.id}/scoring/correct`, {
      method: 'POST',
      token: viewerToken,
      body: { correctionReason: 'Viewer should not correct' },
    })
    assert.equal(viewerCorrect.response.status, 403)

    const completed = await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token: superToken,
      body: { status: 'completed' },
    })
    assert.equal(completed.response.status, 200, completed.payload.message)
  })
})
