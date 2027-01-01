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

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, ScoreEvent } = await import('../src/models/index.js'))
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

describe('player deletion', { concurrency: 1 }, () => {
  let token
  let adminToken
  let scorekeeperToken
  let viewerToken
  let admin
  let tournamentId
  let unusedPlayer
  let teamPlayer
  let partner
  let scoredPlayer
  let scoredPartner
  let opponentA
  let opponentB
  let team
  let scoredTeam
  let opponentTeam
  let match
  let scoreEventCount

  test('sets up unused, registered, and scored players', async () => {
    token = await login('super@example.com')
    adminToken = await login('tadmin@example.com')
    scorekeeperToken = await login('scorekeeper@example.com')
    viewerToken = await login('viewer@example.com')
    admin = await User.findOne({ email: 'super@example.com' })

    unusedPlayer = (
      await request('/api/v1/players', {
        method: 'POST',
        token,
        body: { name: 'Unused Player', employeeId: 'DEL-UNUSED' },
      })
    ).payload.player

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Delete Guard Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id

    teamPlayer = await Player.create({ name: 'Roster Player', employeeId: 'DEL-ROSTER' })
    partner = await Player.create({ name: 'Roster Partner', employeeId: 'DEL-PARTNER' })
    scoredPlayer = await Player.create({ name: 'Scored Player', employeeId: 'DEL-SCORED' })
    scoredPartner = await Player.create({ name: 'Scored Partner', employeeId: 'DEL-SCORED-P' })
    opponentA = await Player.create({ name: 'Opponent A', employeeId: 'DEL-OPP-A' })
    opponentB = await Player.create({ name: 'Opponent B', employeeId: 'DEL-OPP-B' })

    team = await Team.create({
      tournamentId,
      name: 'Roster Team',
      players: [teamPlayer._id, partner._id],
      leaderPlayerId: teamPlayer._id,
      createdBy: admin._id,
      registrationStatus: 'registered',
    })
    scoredTeam = await Team.create({
      tournamentId,
      name: 'Scored Team',
      players: [scoredPlayer._id, scoredPartner._id],
      leaderPlayerId: scoredPlayer._id,
      createdBy: admin._id,
      registrationStatus: 'registered',
    })
    opponentTeam = await Team.create({
      tournamentId,
      name: 'Opponent Team',
      players: [opponentA._id, opponentB._id],
      leaderPlayerId: opponentA._id,
      createdBy: admin._id,
      registrationStatus: 'registered',
    })

    const court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 01', code: 'C01' },
      })
    ).payload.court
    const scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    match = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(scoredTeam._id),
          teamB: String(opponentTeam._id),
          matchDate: '2026-12-28',
          startTime: '10:00',
          matchNumber: '001',
        },
      })
    ).payload.match

    await request(`/api/v1/matches/${match.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    await request(`/api/v1/matches/${match.id}/scoring/start`, { method: 'POST', token })
    const scored = await request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      token,
      body: { teamId: String(scoredTeam._id), playerId: String(scoredPlayer._id) },
    })
    assert.equal(scored.response.status, 200, scored.payload.message)
    scoreEventCount = await ScoreEvent.countDocuments({ playerId: scoredPlayer._id })
    assert.equal(scoreEventCount > 0, true)
  })

  test('permanently deletes a player with no historical references', async () => {
    const deleted = await request(`/api/v1/players/${unusedPlayer.id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(deleted.response.status, 200)
    assert.equal(deleted.payload.deleted, true)
    assert.equal(await Player.findById(unusedPlayer.id), null)

    const missing = await request(`/api/v1/players/${unusedPlayer.id}`, { token })
    assert.equal(missing.response.status, 404)
  })

  test('refuses to delete a player who belongs to a team', async () => {
    const blocked = await request(`/api/v1/players/${teamPlayer._id}`, {
      method: 'DELETE',
      token: adminToken,
    })
    assert.equal(blocked.response.status, 409)
    assert.match(blocked.payload.message, /historical team, match, or scoring records/)
    assert.ok(await Player.findById(teamPlayer._id))
    const unchangedTeam = await Team.findById(team._id)
    assert.equal(unchangedTeam.players.map(String).includes(String(teamPlayer._id)), true)
  })

  test('refuses to delete a player with scoring history and leaves records unchanged', async () => {
    const beforeEvents = await ScoreEvent.find({ playerId: scoredPlayer._id }).lean()
    const blocked = await request(`/api/v1/players/${scoredPlayer._id}`, {
      method: 'DELETE',
      token,
    })
    assert.equal(blocked.response.status, 409)
    assert.ok(await Player.findById(scoredPlayer._id))
    const afterEvents = await ScoreEvent.find({ playerId: scoredPlayer._id }).lean()
    assert.equal(afterEvents.length, beforeEvents.length)
    const unchangedMatch = await request(`/api/v1/matches/${match.id}`, { token })
    assert.equal(unchangedMatch.response.status, 200)
    assert.equal(unchangedMatch.payload.match.id, match.id)
  })

  test('rejects unauthorized roles and invalid identifiers', async () => {
    const scorekeeper = await request(`/api/v1/players/${partner._id}`, {
      method: 'DELETE',
      token: scorekeeperToken,
    })
    const viewer = await request(`/api/v1/players/${partner._id}`, {
      method: 'DELETE',
      token: viewerToken,
    })
    const anonymous = await request(`/api/v1/players/${partner._id}`, { method: 'DELETE' })
    const invalid = await request('/api/v1/players/not-a-valid-id', {
      method: 'DELETE',
      token,
    })
    const missing = await request(`/api/v1/players/${new mongoose.Types.ObjectId()}`, {
      method: 'DELETE',
      token,
    })

    assert.equal(scorekeeper.response.status, 403)
    assert.equal(viewer.response.status, 403)
    assert.equal(anonymous.response.status, 401)
    assert.equal(invalid.response.status, 400)
    assert.equal(missing.response.status, 404)
    assert.ok(await Player.findById(partner._id))
  })
})
