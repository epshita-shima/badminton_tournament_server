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

describe('official match scoring and standings', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let court
  let sweepMatch
  let decidingMatch
  let cancelledMatch
  let unfinishedMatch

  async function scorePoint(match, team, player, clientEventId) {
    return request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      token,
      body: {
        teamId: String(team._id),
        playerId: String(player),
        ...(clientEventId ? { clientEventId } : {}),
      },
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

  async function createAssignedMatch(home, away, startTime) {
    const created = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(home._id),
          teamB: String(away._id),
          matchDate: '2026-12-28',
          startTime,
          matchNumber: String(startTime).replace(':', ''),
        },
      })
    ).payload.match
    await request(`/api/v1/matches/${created.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id },
    })
    return created
  }

  test('creates independent matches without a series', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Official Rules Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id
    teamA = await createRegisteredTeam({ tournamentId, name: 'Rules A', createdBy: admin._id, prefix: 'RLA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Rules B', createdBy: admin._id, prefix: 'RLB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Rules C', createdBy: admin._id, prefix: 'RLC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Rules D', createdBy: admin._id, prefix: 'RLD' })
    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Rules Court', code: 'RC1' },
      })
    ).payload.court

    sweepMatch = await createAssignedMatch(teamA, teamB, '10:00')
    decidingMatch = await createAssignedMatch(teamC, teamD, '11:00')
    cancelledMatch = await createAssignedMatch(teamA, teamC, '12:00')
    unfinishedMatch = await createAssignedMatch(teamB, teamD, '13:00')
    assert.equal(sweepMatch.seriesId, null)
  })

  test('completes a 15-0 set and rejects further points', async () => {
    const started = await request(`/api/v1/matches/${sweepMatch.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)
    const finishedSet = await scoreMany(sweepMatch, teamA, teamA.players[0], 15)
    assert.equal(finishedSet.payload.scoreboard.games[0].status, 'completed')
    assert.equal(finishedSet.payload.scoreboard.games[0].teamAScore, 15)
    assert.equal(finishedSet.payload.scoreboard.games[0].teamBScore, 0)

    const blocked = await scorePoint(sweepMatch, teamB, teamB.players[0])
    assert.equal(blocked.response.status, 409)
  })

  test('completes a 2-0 match and auto-awards set 3 as 15-0', async () => {
    await request(`/api/v1/matches/${sweepMatch.id}/scoring/next-game`, { method: 'POST', token })
    for (let index = 0; index < 14; index += 1) {
      await scorePoint(sweepMatch, teamA, teamA.players[0])
      await scorePoint(sweepMatch, teamB, teamB.players[0])
    }
    const finished = await scorePoint(sweepMatch, teamA, teamA.players[1])
    assert.equal(finished.payload.scoreboard.games[1].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[1].teamBScore, 14)
    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(finished.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[2].teamBScore, 0)
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamA._id))

    const blocked = await scorePoint(sweepMatch, teamB, teamB.players[0])
    assert.equal(blocked.response.status, 409)
    const blockedNext = await request(`/api/v1/matches/${sweepMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(blockedNext.response.status, 409)
  })

  test('requires set 3 after 1-1 and completes the match when set 3 is won', async () => {
    const started = await request(`/api/v1/matches/${decidingMatch.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)
    await scoreMany(decidingMatch, teamC, teamC.players[0], 15)
    await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    for (let index = 0; index < 14; index += 1) {
      await scorePoint(decidingMatch, teamC, teamC.players[0])
      await scorePoint(decidingMatch, teamD, teamD.players[0])
    }
    const setTwo = await scorePoint(decidingMatch, teamD, teamD.players[0])
    assert.equal(setTwo.payload.scoreboard.games[1].teamAScore, 14)
    assert.equal(setTwo.payload.scoreboard.games[1].teamBScore, 15)
    assert.equal(setTwo.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(setTwo.payload.scoreboard.teamB.gamesWon, 1)
    assert.equal(setTwo.payload.scoreboard.match.status, 'live')
    assert.equal(setTwo.payload.scoreboard.games[2].status, 'ready')

    const next = await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(next.response.status, 200, next.payload.message)
    const finished = await scoreMany(decidingMatch, teamD, teamD.players[1], 15)
    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamD._id))
    assert.equal(finished.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(finished.payload.scoreboard.teamB.gamesWon, 2)
  })

  test('undoes the winning point and rebuilds set and match state', async () => {
    const undone = await request(`/api/v1/matches/${decidingMatch.id}/scoring/undo`, { method: 'POST', token })
    assert.equal(undone.response.status, 200, undone.payload.message)
    assert.equal(undone.payload.scoreboard.match.status, 'live')
    assert.equal(undone.payload.scoreboard.games[2].status, 'live')
    assert.equal(undone.payload.scoreboard.games[2].teamBScore, 14)
    assert.equal(undone.payload.scoreboard.match.winnerTeamId, null)

    const restored = await scorePoint(decidingMatch, teamD, teamD.players[1])
    assert.equal(restored.payload.scoreboard.match.status, 'completed')
    assert.equal(restored.payload.scoreboard.match.winnerTeamId, String(teamD._id))
  })

  test('protects duplicate point events', async () => {
    const clientEventId = 'rules-dup-1'
    const first = await scorePoint(unfinishedMatch, teamB, teamB.players[0], clientEventId)
    assert.equal(first.response.status, 409)

    const started = await request(`/api/v1/matches/${unfinishedMatch.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)
    const point = await scorePoint(unfinishedMatch, teamB, teamB.players[0], clientEventId)
    const retry = await scorePoint(unfinishedMatch, teamB, teamB.players[0], clientEventId)
    assert.equal(point.response.status, 200, point.payload.message)
    assert.equal(retry.response.status, 200, retry.payload.message)
    assert.equal(retry.payload.scoreboard.teamA.currentScore, 1)
    assert.equal(await ScoreEvent.countDocuments({ matchId: unfinishedMatch.id, clientEventId }), 1)
  })

  test('awards standings points only for completed matches', async () => {
    const cancelled = await request(`/api/v1/matches/${cancelledMatch.id}/cancel`, { method: 'POST', token })
    assert.equal(cancelled.response.status, 200, cancelled.payload.message)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingA = standings.payload.standings.find((item) => item.teamId === String(teamA._id))
    const standingB = standings.payload.standings.find((item) => item.teamId === String(teamB._id))
    const standingC = standings.payload.standings.find((item) => item.teamId === String(teamC._id))
    const standingD = standings.payload.standings.find((item) => item.teamId === String(teamD._id))

    assert.equal(standingA.tournamentPoints, 3)
    assert.equal(standingA.matchesWon, 1)
    assert.equal(standingB.tournamentPoints, 0)
    assert.equal(standingB.matchesLost, 1)
    assert.equal(standingC.tournamentPoints, 1)
    assert.equal(standingD.tournamentPoints, 2)
    assert.equal(standingA.matchesPlayed, 1)
    assert.equal(standingB.matchesPlayed, 1)
    assert.equal(standings.payload.standings[0].tournamentPoints >= standings.payload.standings[1].tournamentPoints, true)
  })
})
