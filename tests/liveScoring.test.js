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
let ScoreEvent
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

function connectSocket(token) {
  return createClient(baseUrl, {
    transports: ['websocket'],
    auth: token ? { token } : {},
  })
}

function subscribe(socket, matchId) {
  return new Promise((resolve, reject) => {
    socket.emit('match:subscribe', { matchId }, (ack) => {
      if (ack?.success) resolve(ack)
      else reject(new Error(ack?.message || 'Unable to subscribe'))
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
  ;({ User, Player, Team, ScoreEvent } = await import('../src/models/index.js'))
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
  await createUser({ email: 'tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
  await createUser({ email: 'other-scorekeeper@example.com', role: 'scorekeeper' })
  await createUser({ email: 'viewer@example.com', role: 'viewer' })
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

describe('live match scoring', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let courtOne
  let courtTwo
  let matchOne
  let matchTwo
  let scorekeeper
  let otherScorekeeper
  let scorekeeperToken
  let otherScorekeeperToken
  let viewerToken

  async function scorePoint(match, team, player, authToken = token, clientEventId) {
    return request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      token: authToken,
      body: {
        teamId: String(team._id),
        playerId: String(player),
        ...(clientEventId ? { clientEventId } : {}),
      },
    })
  }

  async function scoreMany(match, team, player, count, authToken = token) {
    let last
    for (let index = 0; index < count; index += 1) {
      last = await scorePoint(match, team, player, authToken)
      assert.equal(last.response.status, 200, last.payload.message)
    }
    return last
  }

  test('sets up assigned matches for live scoring', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })
    otherScorekeeper = await User.findOne({ email: 'other-scorekeeper@example.com' })
    scorekeeperToken = await login('scorekeeper@example.com')
    otherScorekeeperToken = await login('other-scorekeeper@example.com')
    viewerToken = await login('viewer@example.com')

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Scoring Open',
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

    teamA = await createRegisteredTeam({ tournamentId, name: 'Score Team A', createdBy: admin._id, prefix: 'SA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Score Team B', createdBy: admin._id, prefix: 'SB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Score Team C', createdBy: admin._id, prefix: 'SC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Score Team D', createdBy: admin._id, prefix: 'SD' })

    courtOne = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 01', code: 'C01' },
      })
    ).payload.court
    courtTwo = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 02', code: 'C02' },
      })
    ).payload.court

    matchOne = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(teamA._id),
          teamB: String(teamB._id),
          matchDate: '2026-12-28',
          startTime: '10:00',
        },
      })
    ).payload.match
    matchTwo = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(teamC._id),
          teamB: String(teamD._id),
          matchDate: '2026-12-28',
          startTime: '11:00',
        },
      })
    ).payload.match

    await request(`/api/v1/matches/${matchOne.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: courtOne.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    await request(`/api/v1/matches/${matchTwo.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: courtTwo.id, assignedScorekeeperId: String(otherScorekeeper._id) },
    })

    const started = await request(`/api/v1/matches/${matchOne.id}/scoring/start`, { method: 'POST', token })
    const startedTwo = await request(`/api/v1/matches/${matchTwo.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200)
    assert.equal(started.payload.scoreboard.match.status, 'live')
    assert.equal(startedTwo.response.status, 200)
  })

  test('records a valid scoring event with player attribution', async () => {
    const { response, payload } = await scorePoint(matchOne, teamA, teamA.players[0], scorekeeperToken)
    assert.equal(response.status, 200)
    assert.equal(payload.scoreboard.teamA.currentScore, 1)
    assert.equal(payload.scoreboard.teamB.currentScore, 0)
    assert.equal(payload.scoreboard.teamA.players[0].points, 1)
    assert.equal(payload.scoreboard.playerPoints[String(teamA.players[0])], 1)

    const events = await ScoreEvent.find({ matchId: matchOne.id, eventType: 'point' })
    assert.equal(events.length, 1)
    assert.equal(String(events[0].playerId), String(teamA.players[0]))
    assert.equal(String(events[0].teamId), String(teamA._id))
  })

  test('rejects invalid player attribution', async () => {
    const outsider = await Player.create({ name: 'Outsider', employeeId: 'OUT-1' })
    const { response, payload } = await scorePoint(matchOne, teamA, outsider._id)
    assert.equal(response.status, 400)
    assert.match(payload.message, /belong to the team/)
  })

  test('rejects a player who does not belong to the selected team', async () => {
    const { response, payload } = await request(`/api/v1/matches/${matchOne.id}/scoring/points`, {
      method: 'POST',
      token,
      body: {
        teamId: String(teamA._id),
        playerId: String(teamB.players[0]),
      },
    })
    assert.equal(response.status, 400)
    assert.match(payload.message, /belong to the team/)
  })

  test('rejects an unauthorized scorekeeper', async () => {
    const { response } = await scorePoint(matchOne, teamA, teamA.players[1], viewerToken)
    assert.equal(response.status, 403)
  })

  test('allows any scorekeeper to score a match without a personal assignment', async () => {
    const { response, payload } = await scorePoint(matchOne, teamA, teamA.players[1], otherScorekeeperToken)
    assert.equal(response.status, 200)
    assert.equal(payload.scoreboard.teamA.currentScore, 2)

    const undone = await request(`/api/v1/matches/${matchOne.id}/scoring/undo`, {
      method: 'POST',
      token,
      body: { clientEventId: 'undo-other-scorekeeper' },
    })
    assert.equal(undone.response.status, 200)
    assert.equal(undone.payload.scoreboard.teamA.currentScore, 1)
  })

  test('protects against duplicate scoring retries', async () => {
    const clientEventId = 'retry-point-1'
    const first = await scorePoint(matchOne, teamB, teamB.players[0], scorekeeperToken, clientEventId)
    const second = await scorePoint(matchOne, teamB, teamB.players[0], scorekeeperToken, clientEventId)
    assert.equal(first.response.status, 200)
    assert.equal(second.response.status, 200)
    assert.equal(first.payload.scoreboard.teamB.currentScore, 1)
    assert.equal(second.payload.scoreboard.teamB.currentScore, 1)
    const events = await ScoreEvent.find({ matchId: matchOne.id, clientEventId })
    assert.equal(events.length, 1)
  })

  test('undoes the last point without deleting history', async () => {
    const before = await request(`/api/v1/matches/${matchOne.id}/scoreboard`, { token })
    const undone = await request(`/api/v1/matches/${matchOne.id}/scoring/undo`, {
      method: 'POST',
      token: scorekeeperToken,
      body: { clientEventId: 'undo-1' },
    })
    assert.equal(undone.response.status, 200)
    assert.equal(undone.payload.scoreboard.teamB.currentScore, before.payload.scoreboard.teamB.currentScore - 1)
    const events = await ScoreEvent.find({ matchId: matchOne.id }).sort({ recordedAt: 1 })
    assert.equal(events.some((event) => event.eventType === 'undo'), true)
    assert.equal(events.filter((event) => event.eventType === 'point').length >= 2, true)
    assert.equal(undone.payload.scoreboard.teamB.players[0].points, 0)
  })

  test('corrects a point and preserves the audit history', async () => {
    const board = await request(`/api/v1/matches/${matchOne.id}/scoreboard`, { token })
    const originalEventId = board.payload.scoreboard.lastActiveEvent.id
    const corrected = await request(`/api/v1/matches/${matchOne.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: originalEventId,
        teamId: String(teamB._id),
        playerId: String(teamB.players[1]),
        correctionReason: 'Point awarded to the wrong player',
        clientEventId: 'correct-1',
      },
    })
    assert.equal(corrected.response.status, 200)
    const original = await ScoreEvent.findById(originalEventId)
    const correction = await ScoreEvent.findOne({ relatedEventId: originalEventId, eventType: 'correction' })
    assert.ok(original)
    assert.ok(correction)
    assert.equal(correction.correctionReason, 'Point awarded to the wrong player')
    assert.equal(String(correction.recordedBy), String(admin._id))
    assert.equal(corrected.payload.scoreboard.teamA.players[0].points, 0)
    assert.equal(corrected.payload.scoreboard.teamB.players[1].points, 1)
    assert.equal(corrected.payload.scoreboard.playerPoints[String(teamB.players[1])], 1)
  })

  test('completes a game with win-by-two', async () => {
    const current = await request(`/api/v1/matches/${matchOne.id}/scoreboard`, { token })
    const neededB = 13 - current.payload.scoreboard.teamB.currentScore
    const neededA = 15 - current.payload.scoreboard.teamA.currentScore
    if (neededB > 0) await scoreMany(matchOne, teamB, teamB.players[0], neededB)
    if (neededA > 0) await scoreMany(matchOne, teamA, teamA.players[0], neededA)
    const board = await request(`/api/v1/matches/${matchOne.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.games[0].status, 'completed')
    assert.equal(board.payload.scoreboard.games[0].teamAScore, 15)
    assert.equal(board.payload.scoreboard.games[0].teamBScore, 13)
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(board.payload.scoreboard.games.length, 3)
    assert.equal(board.payload.scoreboard.currentGame.gameNumber, 1)
    assert.equal(board.payload.scoreboard.currentGame.status, 'completed')
    assert.equal(board.payload.scoreboard.teamA.currentScore, 15)
    assert.equal(board.payload.scoreboard.teamB.currentScore, 13)
    assert.equal(board.payload.scoreboard.permissions.canStartNextGame, true)
    assert.equal(board.payload.scoreboard.permissions.canScore, false)
    assert.equal(board.payload.scoreboard.games[1].status, 'ready')
    assert.equal(board.payload.scoreboard.games[2].status, 'pending')

    const publicBoard = await request(`/api/v1/public/matches/${matchOne.id}/scoreboard`)
    assert.equal(publicBoard.payload.scoreboard.currentGame.gameNumber, 1)
    assert.equal(publicBoard.payload.scoreboard.currentGame.status, 'completed')
    assert.equal(publicBoard.payload.scoreboard.teamA.currentScore, 15)
    assert.equal(publicBoard.payload.scoreboard.teamB.currentScore, 13)

    const overview = await request('/api/v1/courts/overview', { token })
    const court = overview.payload.items.find((item) => item.court.id === courtOne.id)
    assert.equal(court.state, 'live')
    assert.equal(court.currentMatch.id, matchOne.id)
  })

  test('completes a 15-14 set and a 2-0 match', async () => {
    const started = await request(`/api/v1/matches/${matchOne.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(started.response.status, 200)
    assert.equal(started.payload.scoreboard.currentGame.gameNumber, 2)
    assert.equal(started.payload.scoreboard.currentGame.status, 'live')
    assert.equal(started.payload.scoreboard.teamA.currentScore, 0)
    assert.equal(started.payload.scoreboard.teamB.currentScore, 0)
    assert.equal(started.payload.scoreboard.games[0].status, 'completed')
    assert.equal(started.payload.scoreboard.games[0].teamAScore, 15)
    assert.equal(started.payload.scoreboard.games[0].teamBScore, 13)

    for (let index = 0; index < 14; index += 1) {
      await scorePoint(matchOne, teamA, teamA.players[0])
      await scorePoint(matchOne, teamB, teamB.players[0])
    }

    const deuce = await request(`/api/v1/matches/${matchOne.id}/scoreboard`, { token })
    assert.equal(deuce.payload.scoreboard.teamA.currentScore, 14)
    assert.equal(deuce.payload.scoreboard.teamB.currentScore, 14)

    const finished = await scorePoint(matchOne, teamA, teamA.players[1])
    assert.equal(finished.payload.scoreboard.games[1].status, 'completed')
    assert.equal(finished.payload.scoreboard.games[1].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[1].teamBScore, 14)
    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.teamA.gamesWon, 3)
    assert.ok(finished.payload.scoreboard.match.completedAt)
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamA._id))
    assert.equal(finished.payload.scoreboard.games[2].status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(finished.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[2].teamBScore, 0)
    assert.equal(finished.payload.scoreboard.currentGame.gameNumber, 3)
    assert.equal(finished.payload.scoreboard.currentGame.status, 'completed')
    assert.equal(finished.payload.scoreboard.teamA.currentScore, 15)
    assert.equal(finished.payload.scoreboard.teamB.currentScore, 0)
    assert.equal(finished.payload.scoreboard.permissions.canStartNextGame, false)

    const blockedNext = await request(`/api/v1/matches/${matchOne.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(blockedNext.response.status, 409)

    const blockedPoint = await scorePoint(matchOne, teamB, teamB.players[0])
    assert.equal(blockedPoint.response.status, 409)
  })

  test('blocks scoring after match completion', async () => {
    const { response, payload } = await scorePoint(matchOne, teamB, teamB.players[0])
    assert.equal(response.status, 409)
    assert.match(payload.message, /completed/)
  })

  test('keeps individual player points accurate after undo and correction on another match', async () => {
    await scorePoint(matchTwo, teamC, teamC.players[0], otherScorekeeperToken)
    await scorePoint(matchTwo, teamC, teamC.players[1], otherScorekeeperToken)
    const undone = await request(`/api/v1/matches/${matchTwo.id}/scoring/undo`, {
      method: 'POST',
      token: otherScorekeeperToken,
    })
    assert.equal(undone.payload.scoreboard.teamC?.currentScore ?? undone.payload.scoreboard.teamA.currentScore, 1)
    assert.equal(undone.payload.scoreboard.teamA.players[0].points, 1)
    assert.equal(undone.payload.scoreboard.teamA.players[1].points, 0)

    const board = await request(`/api/v1/matches/${matchTwo.id}/scoreboard`, { token })
    const corrected = await request(`/api/v1/matches/${matchTwo.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: board.payload.scoreboard.lastActiveEvent.id,
        teamId: String(teamD._id),
        playerId: String(teamD.players[0]),
        correctionReason: 'Wrong team received the rally',
      },
    })
    assert.equal(corrected.payload.scoreboard.teamA.currentScore, 0)
    assert.equal(corrected.payload.scoreboard.teamB.currentScore, 1)
    assert.equal(corrected.payload.scoreboard.teamA.players[0].points, 0)
    assert.equal(corrected.payload.scoreboard.teamB.players[0].points, 1)
  })

  test('keeps simultaneous live matches isolated', async () => {
    const first = await request(`/api/v1/matches/${matchOne.id}/scoreboard`, { token })
    const second = await request(`/api/v1/matches/${matchTwo.id}/scoreboard`, { token })
    assert.equal(first.payload.scoreboard.match.id, matchOne.id)
    assert.equal(second.payload.scoreboard.match.id, matchTwo.id)
    assert.notEqual(first.payload.scoreboard.teamA.name, second.payload.scoreboard.teamA.name)
    assert.equal(second.payload.scoreboard.teamB.currentScore, 1)
    assert.equal(first.payload.scoreboard.match.status, 'completed')
  })

  test('isolates Socket.IO updates by match room', async () => {
    const socket = connectSocket()
    await new Promise((resolve) => socket.on('connect', resolve))
    await subscribe(socket, matchTwo.id)

    const received = []
    socket.on('match:scoreUpdated', (payload) => received.push(payload))

    await scorePoint(matchTwo, teamD, teamD.players[1], otherScorekeeperToken)
    await wait(250)
    assert.equal(received.length >= 1, true)
    assert.equal(received.every((item) => item.match.id === matchTwo.id), true)

    const beforeCount = received.length
    await request(`/api/v1/matches/${matchOne.id}/scoring/undo`, { method: 'POST', token })
    await wait(250)
    assert.equal(received.length, beforeCount)
    socket.close()
  })

  test('exposes a public read-only viewer scoreboard', async () => {
    const publicBoard = await request(`/api/v1/public/matches/${matchTwo.id}/scoreboard`)
    assert.equal(publicBoard.response.status, 200)
    assert.equal(publicBoard.payload.scoreboard.permissions.canScore, false)
    assert.equal(publicBoard.payload.scoreboard.permissions.canUndo, false)
    assert.equal(publicBoard.payload.scoreboard.permissions.canCorrect, false)
    assert.equal(publicBoard.payload.scoreboard.match.assignedScorekeeper.email, undefined)
    assert.equal(publicBoard.payload.scoreboard.activeEvents, undefined)
    assert.equal(publicBoard.payload.scoreboard.match.venue, 'Main Hall')
    assert.equal(typeof publicBoard.payload.scoreboard.teamA.players[0].profileImage, 'string')
    assert.equal(Array.isArray(publicBoard.payload.scoreboard.pointHistory), true)
    assert.equal(
      publicBoard.payload.scoreboard.pointHistory.every((event) => event.playerId && event.teamId && event.gameId),
      true,
    )

    const viewerBoard = await request(`/api/v1/matches/${matchTwo.id}/scoreboard`, { token: viewerToken })
    assert.equal(viewerBoard.response.status, 200)
    assert.equal(viewerBoard.payload.scoreboard.permissions.canScore, false)

    const viewerWrite = await scorePoint(matchTwo, teamC, teamC.players[0], viewerToken)
    assert.equal(viewerWrite.response.status, 403)
  })

  test('calculates tournament-wide player statistics from valid events', async () => {
    const stats = await request(`/api/v1/tournaments/${tournamentId}/player-stats`, { token })
    assert.equal(stats.response.status, 200)
    const player = stats.payload.players.find((item) => item.playerId === String(teamA.players[0]))
    assert.ok(player)
    assert.equal(player.teamName, 'Score Team A')
    assert.equal(player.tournamentName, 'Scoring Open')
    assert.equal(player.totalPoints > 0, true)

    const reversedPlayer = stats.payload.players.find((item) => item.playerId === String(teamC.players[0]))
    assert.equal(reversedPlayer.totalPoints, 0)
  })

  test('lets authorized roles manage an unassigned match and keeps tournament scope', async () => {
    const teamE = await createRegisteredTeam({ tournamentId, name: 'Score Team E', createdBy: admin._id, prefix: 'SE' })
    const teamF = await createRegisteredTeam({ tournamentId, name: 'Score Team F', createdBy: admin._id, prefix: 'SF' })
    const courtThree = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 03', code: 'C03' },
      })
    ).payload.court

    const created = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamE._id),
        teamB: String(teamF._id),
        matchDate: '2026-12-28',
        startTime: '12:15',
      },
    })
    assert.equal(created.response.status, 201)
    assert.equal(created.payload.match.assignedScorekeeperId, null)

    const assigned = await request(`/api/v1/matches/${created.payload.match.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: courtThree.id },
    })
    assert.equal(assigned.response.status, 200)
    assert.equal(assigned.payload.match.assignedScorekeeperId, null)

    const started = await request(`/api/v1/matches/${created.payload.match.id}/scoring/start`, {
      method: 'POST',
      token,
    })
    assert.equal(started.response.status, 200)
    assert.equal(started.payload.scoreboard.match.status, 'live')
    assert.equal(started.payload.scoreboard.permissions.canScore, true)

    const scored = await scorePoint(created.payload.match, teamE, teamE.players[0], token)
    assert.equal(scored.response.status, 200)
    assert.equal(scored.payload.scoreboard.teamA.currentScore, 1)

    const undone = await request(`/api/v1/matches/${created.payload.match.id}/scoring/undo`, {
      method: 'POST',
      token,
      body: { clientEventId: 'unassigned-undo' },
    })
    assert.equal(undone.response.status, 200)
    assert.equal(undone.payload.scoreboard.teamA.currentScore, 0)

    const rescored = await scorePoint(created.payload.match, teamE, teamE.players[0], token)
    assert.equal(rescored.response.status, 200)
    const corrected = await request(`/api/v1/matches/${created.payload.match.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: rescored.payload.scoreboard.lastActiveEvent.id,
        teamId: String(teamE._id),
        playerId: String(teamE.players[1]),
        correctionReason: 'Point awarded to the wrong player',
        clientEventId: 'unassigned-correct',
      },
    })
    assert.equal(corrected.response.status, 200)
    assert.equal(corrected.payload.scoreboard.teamA.players[0].points, 0)
    assert.equal(corrected.payload.scoreboard.teamA.players[1].points, 1)

    const adminToken = await login('tadmin@example.com')
    const adminBoard = await request(`/api/v1/matches/${created.payload.match.id}/scoreboard`, { token: adminToken })
    assert.equal(adminBoard.response.status, 200)
    assert.equal(adminBoard.payload.scoreboard.permissions.canScore, true)
    const adminPoint = await scorePoint(created.payload.match, teamF, teamF.players[0], adminToken)
    assert.equal(adminPoint.response.status, 200)

    const scorekeeperPoint = await scorePoint(created.payload.match, teamF, teamF.players[1], scorekeeperToken)
    assert.equal(scorekeeperPoint.response.status, 200)

    const viewerPoint = await scorePoint(created.payload.match, teamE, teamE.players[0], viewerToken)
    assert.equal(viewerPoint.response.status, 403)

    await createUser({ email: 'other-tadmin@example.com', role: 'tournament_admin' })
    const otherAdminToken = await login('other-tadmin@example.com')
    const otherAdminPoint = await scorePoint(created.payload.match, teamE, teamE.players[0], otherAdminToken)
    assert.equal(otherAdminPoint.response.status, 403)

    const socket = connectSocket()
    await new Promise((resolve) => socket.on('connect', resolve))
    await subscribe(socket, created.payload.match.id)
    const received = []
    socket.on('match:scoreUpdated', (payload) => received.push(payload))
    const livePoint = await scorePoint(created.payload.match, teamE, teamE.players[0], token)
    assert.equal(livePoint.response.status, 200)
    await wait(250)
    assert.equal(received.length >= 1, true)
    assert.equal(received.every((item) => item.match.id === created.payload.match.id), true)
    socket.close()
  })

  test('returns the authoritative scoreboard after refresh', async () => {
    const first = await request(`/api/v1/matches/${matchTwo.id}/scoreboard`, { token })
    const second = await request(`/api/v1/public/matches/${matchTwo.id}/scoreboard`)
    assert.equal(first.payload.scoreboard.teamA.currentScore, second.payload.scoreboard.teamA.currentScore)
    assert.equal(first.payload.scoreboard.teamB.currentScore, second.payload.scoreboard.teamB.currentScore)
    assert.deepEqual(first.payload.scoreboard.playerPoints, second.payload.scoreboard.playerPoints)
  })
})
