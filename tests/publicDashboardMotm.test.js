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

async function createRegisteredTeam({ tournamentId, name, createdBy, prefix }) {
  const playerA = await Player.create({
    name: `${prefix} A`,
    employeeId: `${prefix}-A`,
    phone: '01700000000',
    profileImage: `/uploads/${prefix}-A.png`,
  })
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

async function createTournament(token, name) {
  const created = await request('/api/v1/tournaments', {
    method: 'POST',
    token,
    body: {
      name,
      tournamentDate: '2026-12-30',
      venue: 'Main Hall',
      registrationStartDate: '2026-12-01',
      registrationEndDate: '2026-12-29',
    },
  })
  assert.equal(created.response.status, 201, created.payload.message)
  return created.payload.tournament.id
}

async function setStatus(token, tournamentId, status) {
  const result = await request(`/api/v1/tournaments/${tournamentId}/status`, {
    method: 'PATCH',
    token,
    body: { status },
  })
  assert.equal(result.response.status, 200, result.payload.message)
}

async function createCourt(token, name, code) {
  const created = await request('/api/v1/courts', {
    method: 'POST',
    token,
    body: { name, code },
  })
  assert.equal(created.response.status, 201, created.payload.message)
  return created.payload.court
}

async function createAssignedMatch({ token, tournamentId, teamA, teamB, courtId, startTime }) {
  const created = await request('/api/v1/matches', {
    method: 'POST',
    token,
    body: {
      tournamentId,
      teamA: String(teamA._id),
      teamB: String(teamB._id),
      matchDate: '2026-12-28',
      startTime,
      matchNumber: String(startTime).replace(':', ''),
    },
  })
  assert.equal(created.response.status, 201, created.payload.message)
  await request(`/api/v1/matches/${created.payload.match.id}/assignment`, {
    method: 'POST',
    token,
    body: { courtId },
  })
  const started = await request(`/api/v1/matches/${created.payload.match.id}/scoring/start`, {
    method: 'POST',
    token,
  })
  assert.equal(started.response.status, 200, started.payload.message)
  return created.payload.match
}

async function scoreMany(token, matchId, team, player, count) {
  for (let index = 0; index < count; index += 1) {
    const result = await request(`/api/v1/matches/${matchId}/scoring/points`, {
      method: 'POST',
      token,
      body: { teamId: String(team._id), playerId: String(player) },
    })
    assert.equal(result.response.status, 200, result.payload.message)
  }
}

async function publicDashboard() {
  const result = await request('/api/v1/public/dashboard/man-of-the-tournament?limit=12')
  assert.equal(result.response.status, 200, result.payload.message)
  return result.payload
}

function findAward(payload, tournamentId) {
  return (payload.items || []).find((item) => item.tournamentId === tournamentId)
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

  await createUser({ email: 'super@example.com', role: 'super_admin' })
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

describe('public dashboard man of the tournament', { concurrency: 1 }, () => {
  let token
  let admin
  let ongoingId
  let completedId
  let emptyCompletedId
  let teamA
  let teamB
  let otherTeamA
  let otherTeamB
  let match
  let otherMatch

  test('returns public awards without authentication and hides private player fields', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })

    ongoingId = await createTournament(token, 'Public Ongoing Open')
    completedId = await createTournament(token, 'Public Completed Open')
    emptyCompletedId = await createTournament(token, 'Public Empty Completed Open')
    await setStatus(token, ongoingId, 'upcoming')
    await setStatus(token, ongoingId, 'ongoing')
    await setStatus(token, completedId, 'upcoming')
    await setStatus(token, completedId, 'ongoing')
    await setStatus(token, emptyCompletedId, 'upcoming')
    await setStatus(token, emptyCompletedId, 'ongoing')
    await setStatus(token, emptyCompletedId, 'completed')

    teamA = await createRegisteredTeam({ tournamentId: ongoingId, name: 'Public Team A', createdBy: admin._id, prefix: 'PA' })
    teamB = await createRegisteredTeam({ tournamentId: ongoingId, name: 'Public Team B', createdBy: admin._id, prefix: 'PB' })
    otherTeamA = await createRegisteredTeam({
      tournamentId: completedId,
      name: 'Final Team A',
      createdBy: admin._id,
      prefix: 'FA',
    })
    otherTeamB = await createRegisteredTeam({
      tournamentId: completedId,
      name: 'Final Team B',
      createdBy: admin._id,
      prefix: 'FB',
    })

    const courtOne = await createCourt(token, 'Public Court 1', 'PC1')
    const courtTwo = await createCourt(token, 'Public Court 2', 'PC2')
    match = await createAssignedMatch({
      token,
      tournamentId: ongoingId,
      teamA,
      teamB,
      courtId: courtOne.id,
      startTime: '10:00',
    })
    otherMatch = await createAssignedMatch({
      token,
      tournamentId: completedId,
      teamA: otherTeamA,
      teamB: otherTeamB,
      courtId: courtTwo.id,
      startTime: '11:00',
    })

    await scoreMany(token, match.id, teamA, teamA.players[0], 8)
    await scoreMany(token, match.id, teamB, teamB.players[0], 5)
    await scoreMany(token, otherMatch.id, otherTeamA, otherTeamA.players[0], 6)
    await scoreMany(token, otherMatch.id, otherTeamB, otherTeamB.players[0], 6)

    const payload = await publicDashboard()
    const serialized = JSON.stringify(payload)
    assert.equal(serialized.includes('01700000000'), false)
    assert.equal(serialized.includes('employeeId'), false)
    assert.equal(serialized.includes('phone'), false)
    assert.equal(serialized.includes('password'), false)

    const ongoing = findAward(payload, ongoingId)
    const completedLive = findAward(payload, completedId)
    const emptyCompleted = findAward(payload, emptyCompletedId)
    assert.equal(ongoing.awardState, 'provisional')
    assert.equal(ongoing.isFinal, false)
    assert.equal(ongoing.winners[0].playerName, 'PA A')
    assert.equal(ongoing.winners[0].totalPoints, 8)
    assert.equal(ongoing.winners[0].profileImage, '/uploads/PA-A.png')
    assert.equal(completedLive.awardState, 'provisional')
    assert.equal(completedLive.isTie, true)
    assert.equal(completedLive.winners.length, 2)
    assert.equal(emptyCompleted.awardState, 'empty')
    assert.equal(emptyCompleted.tournamentStatus, 'completed')
    assert.notEqual(ongoing.winners[0].playerId, completedLive.winners[0].playerId)
  })

  test('updates public results after undo and correction', async () => {
    const undone = await request(`/api/v1/matches/${match.id}/scoring/undo`, { method: 'POST', token })
    assert.equal(undone.response.status, 200, undone.payload.message)

    let payload = await publicDashboard()
    let ongoing = findAward(payload, ongoingId)
    assert.equal(ongoing.winners[0].playerName, 'PA A')
    assert.equal(ongoing.winners[0].totalPoints, 8)
    const afterUndo = await request(`/api/v1/tournaments/${ongoingId}/man-of-the-tournament`, { token })
    assert.equal(afterUndo.payload.ranking.find((player) => player.playerName === 'PB A').totalPoints, 4)

    const board = await request(`/api/v1/matches/${match.id}/scoreboard`, { token })
    const corrected = await request(`/api/v1/matches/${match.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: board.payload.scoreboard.lastActiveEvent.id,
        teamId: String(teamB._id),
        playerId: String(teamB.players[1]),
        correctionReason: 'Point attributed to the wrong partner',
      },
    })
    assert.equal(corrected.response.status, 200, corrected.payload.message)

    payload = await publicDashboard()
    ongoing = findAward(payload, ongoingId)
    assert.equal(ongoing.winners[0].playerName, 'PA A')
    assert.equal(ongoing.winners[0].totalPoints, 8)
    const correctedPlayer = (await request(`/api/v1/tournaments/${ongoingId}/man-of-the-tournament`, { token })).payload
    assert.equal(correctedPlayer.ranking.find((player) => player.playerName === 'PB B').totalPoints, 1)
  })

  test('shows the final award after tournament completion', async () => {
    await setStatus(token, completedId, 'completed')
    const payload = await publicDashboard()
    const completed = findAward(payload, completedId)
    assert.equal(completed.awardState, 'final')
    assert.equal(completed.isFinal, true)
    assert.equal(completed.isTie, true)
    assert.equal(completed.highestPoints, 6)
    assert.equal(completed.winners.length, 2)
  })
})
