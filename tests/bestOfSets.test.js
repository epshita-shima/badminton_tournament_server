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

describe('best of three sets in one match', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let court
  let decidingMatch
  let sweepMatch
  let scorekeeper

  async function scorePoint(match, team, player) {
    return request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      token,
      body: { teamId: String(team._id), playerId: String(player) },
    })
  }

  async function scoreMany(match, team, player, count) {
    let last
    for (let index = 0; index < count; index += 1) {
      last = await scorePoint(match, team, player)
      assert.equal(last.response.status, 200, last.payload.message)
    }
    return last
  }

  test('creates one match with three set slots', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Best of Three Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id

    teamA = await createRegisteredTeam({ tournamentId, name: 'Set Team A', createdBy: admin._id, prefix: 'BOA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Set Team B', createdBy: admin._id, prefix: 'BOB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Set Team C', createdBy: admin._id, prefix: 'BOC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Set Team D', createdBy: admin._id, prefix: 'BOD' })

    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 01', code: 'C01' },
      })
    ).payload.court

    decidingMatch = (
      await request('/api/v1/matches', {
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
    ).payload.match
    sweepMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(teamC._id),
          teamB: String(teamD._id),
          matchDate: '2026-12-28',
          startTime: '11:00',
          matchNumber: '002',
        },
      })
    ).payload.match

    assert.equal(await Match.countDocuments({ tournamentId }), 2)
    const slots = await Game.find({ matchId: decidingMatch.id }).sort({ gameNumber: 1 })
    assert.equal(slots.length, 3)
    assert.deepEqual(
      slots.map((game) => game.gameNumber),
      [1, 2, 3],
    )

    await request(`/api/v1/matches/${decidingMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    await request(`/api/v1/matches/${sweepMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
  })

  test('completes set 01, prepares set 02, and keeps the court occupied', async () => {
    const started = await request(`/api/v1/matches/${decidingMatch.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200)
    assert.equal(started.payload.scoreboard.games.length, 3)
    assert.equal(started.payload.scoreboard.currentGame.gameNumber, 1)
    assert.equal(started.payload.scoreboard.currentGame.status, 'live')

    const socket = createClient(baseUrl, { transports: ['websocket'] })
    await new Promise((resolve) => socket.on('connect', resolve))
    await new Promise((resolve, reject) => {
      socket.emit('match:subscribe', { matchId: decidingMatch.id }, (ack) => {
        if (ack?.success) resolve(ack)
        else reject(new Error(ack?.message || 'Unable to subscribe'))
      })
    })
    const received = []
    socket.on('match:scoreUpdated', (payload) => received.push(payload))

    await scoreMany(decidingMatch, teamA, teamA.players[0], 15)
    await wait(250)
    socket.close()

    const board = await request(`/api/v1/matches/${decidingMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.games[0].status, 'completed')
    assert.equal(board.payload.scoreboard.games[1].status, 'ready')
    assert.equal(board.payload.scoreboard.games[2].status, 'pending')
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(board.payload.scoreboard.match.status, 'live')
    assert.equal(board.payload.scoreboard.currentGame.gameNumber, 1)
    assert.equal(board.payload.scoreboard.currentGame.status, 'completed')
    assert.equal(board.payload.scoreboard.teamA.currentScore, 15)
    assert.equal(board.payload.scoreboard.teamB.currentScore, 0)
    assert.equal(board.payload.scoreboard.permissions.canStartNextGame, true)
    assert.equal(received.some((item) => item.games?.[1]?.status === 'ready'), true)
    assert.equal(received.some((item) => item.currentGame?.status === 'completed' && item.teamA?.currentScore === 15), true)

    const publicBoard = await request(`/api/v1/public/matches/${decidingMatch.id}/scoreboard`)
    assert.equal(publicBoard.payload.scoreboard.currentGame.gameNumber, 1)
    assert.equal(publicBoard.payload.scoreboard.teamA.currentScore, 15)
    assert.equal(publicBoard.payload.scoreboard.teamB.currentScore, 0)

    const overview = await request('/api/v1/courts/overview', { token })
    const occupied = overview.payload.items.find((item) => item.court.id === court.id)
    assert.equal(occupied.state, 'live')
    assert.equal(occupied.currentMatch.id, decidingMatch.id)
    assert.equal(occupied.currentMatch.liveScore.currentSet, 1)
    assert.equal(occupied.currentMatch.liveScore.currentSetStatus, 'completed')
    assert.equal(occupied.currentMatch.liveScore.teamASetsWon, 1)
  })

  test('undo after set completion restores the previous set without corrupting later slots', async () => {
    const undone = await request(`/api/v1/matches/${decidingMatch.id}/scoring/undo`, {
      method: 'POST',
      token,
    })
    assert.equal(undone.response.status, 200)
    assert.equal(undone.payload.scoreboard.games[0].status, 'live')
    assert.equal(undone.payload.scoreboard.games[0].teamAScore, 14)
    assert.equal(undone.payload.scoreboard.games[1].status, 'pending')
    assert.equal(undone.payload.scoreboard.teamA.gamesWon, 0)

    const restored = await scorePoint(decidingMatch, teamA, teamA.players[0])
    assert.equal(restored.payload.scoreboard.games[0].status, 'completed')
    assert.equal(restored.payload.scoreboard.games[1].status, 'ready')
    assert.equal(restored.payload.scoreboard.currentGame.gameNumber, 1)
    assert.equal(restored.payload.scoreboard.teamA.currentScore, 15)
  })

  test('completes set 02 at 1-1 and makes set 03 ready', async () => {
    const viewerA = createClient(baseUrl, { transports: ['websocket'] })
    const viewerB = createClient(baseUrl, { transports: ['websocket'] })
    await Promise.all([
      new Promise((resolve) => viewerA.on('connect', resolve)),
      new Promise((resolve) => viewerB.on('connect', resolve)),
    ])
    await Promise.all(
      [viewerA, viewerB].map(
        (socket) =>
          new Promise((resolve, reject) => {
            socket.emit('match:subscribe', { matchId: decidingMatch.id }, (ack) => {
              if (ack?.success) resolve(ack)
              else reject(new Error(ack?.message || 'Unable to subscribe'))
            })
          }),
      ),
    )
    const receivedA = []
    const receivedB = []
    viewerA.on('match:scoreUpdated', (payload) => receivedA.push(payload))
    viewerB.on('match:scoreUpdated', (payload) => receivedB.push(payload))

    const started = await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(started.response.status, 200)
    const startedAgain = await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(startedAgain.response.status, 200)
    await wait(250)
    viewerA.close()
    viewerB.close()
    assert.equal(startedAgain.payload.scoreboard.currentGame.gameNumber, 2)
    assert.equal(startedAgain.payload.scoreboard.games.filter((game) => game.status === 'live').length, 1)
    assert.equal(started.payload.scoreboard.teamA.currentScore, 0)
    assert.equal(started.payload.scoreboard.teamB.currentScore, 0)
    assert.equal(started.payload.scoreboard.games[0].teamAScore, 15)
    assert.equal(
      receivedA.some((item) => item.currentGame?.gameNumber === 2 && item.teamA?.currentScore === 0 && item.teamB?.currentScore === 0),
      true,
    )
    assert.equal(
      receivedB.some((item) => item.currentGame?.gameNumber === 2 && item.teamA?.currentScore === 0 && item.teamB?.currentScore === 0),
      true,
    )

    await scoreMany(decidingMatch, teamB, teamB.players[0], 15)
    const board = await request(`/api/v1/matches/${decidingMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.games[1].status, 'completed')
    assert.equal(board.payload.scoreboard.games[2].status, 'ready')
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(board.payload.scoreboard.teamB.gamesWon, 1)
    assert.equal(board.payload.scoreboard.match.status, 'live')
    assert.equal(board.payload.scoreboard.currentGame.gameNumber, 2)
    assert.equal(board.payload.scoreboard.currentGame.status, 'completed')
    assert.equal(board.payload.scoreboard.teamA.currentScore, 0)
    assert.equal(board.payload.scoreboard.teamB.currentScore, 15)
    assert.equal(board.payload.scoreboard.permissions.canStartNextGame, true)
  })

  test('completes set 03 and finishes the match once', async () => {
    const started = await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(started.payload.scoreboard.currentGame.gameNumber, 3)

    await scoreMany(decidingMatch, teamA, teamA.players[1], 15)
    const board = await request(`/api/v1/public/matches/${decidingMatch.id}/scoreboard`)
    assert.equal(board.payload.scoreboard.match.status, 'completed')
    assert.equal(board.payload.scoreboard.match.winnerTeamId, String(teamA._id))
    assert.equal(board.payload.scoreboard.games[2].status, 'completed')
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 2)
    assert.equal(board.payload.scoreboard.teamB.gamesWon, 1)

    const stats = await request(`/api/v1/tournaments/${tournamentId}/player-stats`, { token })
    const player = stats.payload.players.find((item) => item.playerId === String(teamA.players[0]))
    assert.equal(player.totalPoints, 15)

    const profile = await request(`/api/v1/public/players/${teamA.players[0]}`)
    assert.equal(profile.response.status, 200)
    assert.equal(profile.payload.player.statistics.matchesWon, 1)
    assert.equal(profile.payload.player.statistics.matchesPlayed, 1)
    assert.equal(profile.payload.player.matchHistory[0].sets.length, 3)

    const overview = await request('/api/v1/courts/overview', { token })
    const occupied = overview.payload.items.find((item) => item.court.id === court.id)
    assert.notEqual(occupied.state, 'live')
  })

  test('auto-awards set 03 as 15-0 after a 2-0 win', async () => {
    await request(`/api/v1/matches/${sweepMatch.id}/scoring/start`, { method: 'POST', token })
    await scoreMany(sweepMatch, teamC, teamC.players[0], 15)
    await request(`/api/v1/matches/${sweepMatch.id}/scoring/next-game`, { method: 'POST', token })
    const finished = await scoreMany(sweepMatch, teamC, teamC.players[0], 15)

    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.teamA.gamesWon, 3)
    assert.equal(finished.payload.scoreboard.games[2].status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(finished.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[2].teamBScore, 0)
    assert.equal(finished.payload.scoreboard.currentGame.gameNumber, 3)
    assert.equal(finished.payload.scoreboard.teamA.currentScore, 15)
    assert.equal(finished.payload.scoreboard.permissions.canStartNextGame, false)
    const blockedNext = await request(`/api/v1/matches/${sweepMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(blockedNext.response.status, 409)
    assert.equal(await Match.countDocuments({ _id: sweepMatch.id }), 1)
    assert.equal(await Game.countDocuments({ matchId: sweepMatch.id }), 3)
  })
})
