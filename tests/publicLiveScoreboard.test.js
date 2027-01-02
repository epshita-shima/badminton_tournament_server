import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { io as createClient } from 'socket.io-client'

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
let Tournament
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

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function connectSocket() {
  return createClient(baseUrl, {
    transports: ['websocket'],
    auth: {},
  })
}

function subscribeLive(socket) {
  return new Promise((resolve, reject) => {
    socket.emit('live:subscribe', {}, (ack) => {
      if (ack?.success) resolve(ack)
      else reject(new Error(ack?.message || 'Unable to subscribe to live matches'))
    })
  })
}

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, Match, Tournament } = await import('../src/models/index.js'))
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
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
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

describe('public live scoreboard', { concurrency: 1 }, () => {
  let token
  let scorekeeperToken
  let match
  let teamA
  let teamB

  test('lists live matches publicly and keeps scoring protected', async () => {
    token = await login('super@example.com')
    scorekeeperToken = await login('scorekeeper@example.com')
    const admin = await User.findOne({ email: 'super@example.com' })
    const scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Public Live Open',
        tournamentDate: '2027-01-12',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2027-01-10',
      },
    })
    assert.equal(createdTournament.response.status, 201, createdTournament.payload.message)
    const tournamentId = createdTournament.payload.tournament.id

    teamA = await createRegisteredTeam({
      tournamentId,
      name: 'Public Team A',
      createdBy: admin._id,
      prefix: 'PLA',
    })
    teamB = await createRegisteredTeam({
      tournamentId,
      name: 'Public Team B',
      createdBy: admin._id,
      prefix: 'PLB',
    })
    const court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 01', code: 'C01' },
      })
    ).payload.court

    match = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(teamA._id),
          teamB: String(teamB._id),
          matchDate: '2027-01-12',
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

    const emptyPublic = await request('/api/v1/public/matches/live')
    assert.equal(emptyPublic.response.status, 200, emptyPublic.payload.message)
    assert.equal(Array.isArray(emptyPublic.payload.items), true)
    assert.equal(emptyPublic.payload.items.length, 0)

    const protectedLive = await request('/api/v1/matches/live')
    assert.equal(protectedLive.response.status, 401)

    const unauthenticatedStart = await request(`/api/v1/matches/${match.id}/scoring/start`, { method: 'POST' })
    assert.equal(unauthenticatedStart.response.status, 401)

    const socket = connectSocket()
    await new Promise((resolve) => socket.on('connect', resolve))
    await subscribeLive(socket)
    const received = []
    socket.on('match:scoreUpdated', (payload) => received.push(payload))

    const started = await request(`/api/v1/matches/${match.id}/scoring/start`, {
      method: 'POST',
      token: scorekeeperToken,
    })
    assert.equal(started.response.status, 200, started.payload.message)
    await wait(250)

    const livePublic = await request('/api/v1/public/matches/live')
    assert.equal(livePublic.response.status, 200, livePublic.payload.message)
    assert.equal(livePublic.payload.items.length, 1)
    assert.equal(livePublic.payload.items[0].publicView, true)
    assert.equal(livePublic.payload.items[0].match.id, match.id)
    assert.equal(livePublic.payload.items[0].match.status, 'live')
    assert.equal(livePublic.payload.items[0].teamA.players.length, 2)
    assert.equal(JSON.stringify(livePublic.payload).includes('"email"'), false)
    assert.equal(received.some((item) => item.match.id === match.id && item.match.status === 'live'), true)

    const point = await request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      token: scorekeeperToken,
      body: {
        teamId: String(teamA._id),
        playerId: String(teamA.players[0]),
      },
    })
    assert.equal(point.response.status, 200, point.payload.message)
    await wait(250)
    assert.equal(
      received.some((item) => item.match.id === match.id && item.teamA.currentScore === 1),
      true,
    )

    const unauthenticatedPoint = await request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      body: {
        teamId: String(teamA._id),
        playerId: String(teamA.players[0]),
      },
    })
    assert.equal(unauthenticatedPoint.response.status, 401)

    for (let index = 0; index < 14; index += 1) {
      const scored = await request(`/api/v1/matches/${match.id}/scoring/points`, {
        method: 'POST',
        token: scorekeeperToken,
        body: {
          teamId: String(teamA._id),
          playerId: String(teamA.players[0]),
        },
      })
      assert.equal(scored.response.status, 200, scored.payload.message)
    }

    const nextGame = await request(`/api/v1/matches/${match.id}/scoring/next-game`, {
      method: 'POST',
      token: scorekeeperToken,
    })
    assert.equal(nextGame.response.status, 200, nextGame.payload.message)

    for (let index = 0; index < 15; index += 1) {
      const scored = await request(`/api/v1/matches/${match.id}/scoring/points`, {
        method: 'POST',
        token: scorekeeperToken,
        body: {
          teamId: String(teamA._id),
          playerId: String(teamA.players[0]),
        },
      })
      assert.equal(scored.response.status, 200, scored.payload.message)
    }

    const finishedPublic = await request('/api/v1/public/matches/live')
    assert.equal(finishedPublic.response.status, 200, finishedPublic.payload.message)
    assert.equal(finishedPublic.payload.items.some((item) => item.match.id === match.id), false)

    const finishedBoard = await request(`/api/v1/public/matches/${match.id}/scoreboard`)
    assert.equal(finishedBoard.response.status, 200, finishedBoard.payload.message)
    assert.equal(finishedBoard.payload.scoreboard.match.status, 'completed')

    socket.close()
  })

  test('keeps valid public scoreboards working and rejects matches with missing tournaments', async () => {
    token = token || (await login('super@example.com'))
    scorekeeperToken = scorekeeperToken || (await login('scorekeeper@example.com'))
    const admin = await User.findOne({ email: 'super@example.com' })
    const scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Public Live Valid Tournament',
        tournamentDate: '2027-01-13',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2027-01-11',
      },
    })
    assert.equal(createdTournament.response.status, 201, createdTournament.payload.message)
    const tournamentId = createdTournament.payload.tournament.id

    const validTeamA = await createRegisteredTeam({
      tournamentId,
      name: 'Valid Team A',
      createdBy: admin._id,
      prefix: 'VLA',
    })
    const validTeamB = await createRegisteredTeam({
      tournamentId,
      name: 'Valid Team B',
      createdBy: admin._id,
      prefix: 'VLB',
    })
    const court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 09', code: 'C09' },
      })
    ).payload.court
    const validMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(validTeamA._id),
          teamB: String(validTeamB._id),
          matchDate: '2027-01-13',
          startTime: '11:00',
          matchNumber: '101',
        },
      })
    ).payload.match

    await request(`/api/v1/matches/${validMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    const started = await request(`/api/v1/matches/${validMatch.id}/scoring/start`, {
      method: 'POST',
      token: scorekeeperToken,
    })
    assert.equal(started.response.status, 200, started.payload.message)

    const validBoard = await request(`/api/v1/public/matches/${validMatch.id}/scoreboard`)
    assert.equal(validBoard.response.status, 200, validBoard.payload.message)
    assert.equal(validBoard.payload.scoreboard.match.tournamentId, tournamentId)
    assert.equal(validBoard.payload.scoreboard.match.status, 'live')

    const orphanTournament = await Tournament.create({
      name: 'Orphan Public Tournament',
      startDate: '2027-01-14',
      venue: 'Side Hall',
      createdBy: admin._id,
    })
    const orphanMatch = await Match.create({
      tournamentId: orphanTournament._id,
      matchNumber: '202',
      teamA: validTeamA._id,
      teamB: validTeamB._id,
      createdBy: admin._id,
      status: 'live',
      startedAt: new Date(),
    })
    await Tournament.deleteOne({ _id: orphanTournament._id })

    const missingBoard = await request(`/api/v1/public/matches/${orphanMatch._id}/scoreboard`)
    assert.equal(missingBoard.response.status, 404)
    assert.equal(missingBoard.payload.message, 'Tournament not found.')

    const liveList = await request('/api/v1/public/matches/live')
    assert.equal(liveList.response.status, 200, liveList.payload.message)
    assert.equal(liveList.payload.items.some((item) => item.match.id === validMatch.id), true)
    assert.equal(liveList.payload.items.some((item) => item.match.id === String(orphanMatch._id)), false)

    const authenticatedLive = await request('/api/v1/matches/live', { token })
    assert.equal(authenticatedLive.response.status, 200, authenticatedLive.payload.message)
    assert.equal(authenticatedLive.payload.items.some((item) => item.match.id === validMatch.id), true)
    assert.equal(authenticatedLive.payload.items.some((item) => item.match.id === String(orphanMatch._id)), false)

    const scored = await request(`/api/v1/matches/${validMatch.id}/scoring/points`, {
      method: 'POST',
      token: scorekeeperToken,
      body: {
        teamId: String(validTeamA._id),
        playerId: String(validTeamA.players[0]),
      },
    })
    assert.equal(scored.response.status, 200, scored.payload.message)
    assert.equal(scored.payload.scoreboard.teamA.currentScore, 1)
  })
})
