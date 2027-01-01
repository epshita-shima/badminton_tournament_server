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
  ;({ User, Player, Team, Match, Game, ScoreEvent } = await import('../src/models/index.js'))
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

  await createUser({ email: 'standings-super@example.com', role: 'super_admin' })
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

describe('official tournament points table', { concurrency: 1 }, () => {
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

  async function scorePoint(match, team, player) {
    return request(`/api/v1/matches/${match.id}/scoring/points`, {
      method: 'POST',
      token,
      body: {
        teamId: String(team._id),
        playerId: String(player),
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

  async function scoreSetFor(match, home, away, homeScore, awayScore) {
    const shared = Math.min(homeScore, awayScore)
    for (let index = 0; index < shared; index += 1) {
      await scoreMany(match, home, home.players[0], 1)
      await scoreMany(match, away, away.players[0], 1)
    }
    if (homeScore > shared) {
      await scoreMany(match, home, home.players[0], homeScore - shared)
    }
    if (awayScore > shared) {
      await scoreMany(match, away, away.players[0], awayScore - shared)
    }
  }

  async function scoreSet(match, homeScore, awayScore) {
    const shared = Math.min(homeScore, awayScore)
    for (let index = 0; index < shared; index += 1) {
      await scoreMany(match, teamC, teamC.players[0], 1)
      await scoreMany(match, teamD, teamD.players[0], 1)
    }
    if (homeScore > shared) {
      await scoreMany(match, teamC, teamC.players[0], homeScore - shared)
    }
    if (awayScore > shared) {
      await scoreMany(match, teamD, teamD.players[0], awayScore - shared)
    }
  }

  let nextTestMatchNumber = 1

  async function createAssignedMatch(home, away, startTime) {
    const created = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(home._id),
          teamB: String(away._id),
          matchDate: '2027-01-02',
          startTime,
          matchNumber: String(nextTestMatchNumber).padStart(3, '0'),
        },
      })
    ).payload.match
    nextTestMatchNumber += 1
    await request(`/api/v1/matches/${created.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id },
    })
    return created
  }

  async function snapshotHistory(matchId) {
    const [match, games, events] = await Promise.all([
      Match.findById(matchId).lean(),
      Game.find({ matchId }).sort({ gameNumber: 1 }).lean(),
      ScoreEvent.find({ matchId }).sort({ createdAt: 1 }).lean(),
    ])
    return JSON.stringify({ match, games, events })
  }

  test('creates the official standings fixtures', async () => {
    token = await login('standings-super@example.com')
    admin = await User.findOne({ email: 'standings-super@example.com' })
    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Official Standings Open',
        tournamentDate: '2027-01-02',
        venue: 'Main Hall',
      },
    })
    assert.equal(createdTournament.response.status, 201, createdTournament.payload.message)
    tournamentId = createdTournament.payload.tournament.id
    teamA = await createRegisteredTeam({ tournamentId, name: 'Standings A', createdBy: admin._id, prefix: 'STA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Standings B', createdBy: admin._id, prefix: 'STB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Standings C', createdBy: admin._id, prefix: 'STC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Standings D', createdBy: admin._id, prefix: 'STD' })
    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Standings Court', code: 'ST1' },
      })
    ).payload.court
    sweepMatch = await createAssignedMatch(teamA, teamB, '10:00')
    decidingMatch = await createAssignedMatch(teamC, teamD, '11:00')
  })

  test('records a 3-0 result with automatic set 3 and tournament points 3-0', async () => {
    await request(`/api/v1/matches/${sweepMatch.id}/scoring/start`, { method: 'POST', token })
    await scoreSetFor(sweepMatch, teamA, teamB, 15, 10)
    await request(`/api/v1/matches/${sweepMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreSetFor(sweepMatch, teamA, teamB, 15, 12)
    const finished = await request(`/api/v1/matches/${sweepMatch.id}/scoreboard`, { token })

    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(finished.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[2].teamBScore, 0)
    assert.equal(finished.payload.scoreboard.match.teamAMatchPoints, 3)
    assert.equal(finished.payload.scoreboard.match.teamBMatchPoints, 0)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingA = standings.payload.standings.find((row) => row.teamId === String(teamA._id))
    const standingB = standings.payload.standings.find((row) => row.teamId === String(teamB._id))
    assert.equal(standingA.setsPlayed, 3)
    assert.equal(standingA.setsWon, 3)
    assert.equal(standingA.setsLost, 0)
    assert.equal(standingA.tournamentPoints, 3)
    assert.equal(standingA.totalScore, 45)
    assert.equal(standingA.extra, 23)
    assert.equal(standingB.setsPlayed, 3)
    assert.equal(standingB.setsWon, 0)
    assert.equal(standingB.setsLost, 3)
    assert.equal(standingB.tournamentPoints, 0)
    assert.equal(standingB.totalScore, 22)
    assert.equal(standingB.extra, -23)
  })

  test('records a 2-1 result as tournament points 2-1', async () => {
    await request(`/api/v1/matches/${decidingMatch.id}/scoring/start`, { method: 'POST', token })
    await scoreSet(decidingMatch, 15, 10)
    await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreSet(decidingMatch, 15, 12)
    await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreSet(decidingMatch, 10, 15)

    const board = await request(`/api/v1/matches/${decidingMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.match.status, 'completed')
    assert.equal(board.payload.scoreboard.games[2].autoAwarded, false)
    assert.equal(board.payload.scoreboard.match.teamAMatchPoints, 2)
    assert.equal(board.payload.scoreboard.match.teamBMatchPoints, 1)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingC = standings.payload.standings.find((row) => row.teamId === String(teamC._id))
    const standingD = standings.payload.standings.find((row) => row.teamId === String(teamD._id))
    assert.equal(standingC.tournamentPoints, 2)
    assert.equal(standingD.tournamentPoints, 1)
    assert.equal(standingC.setsWon, 2)
    assert.equal(standingD.setsWon, 1)
    assert.equal(standingC.extra, 3)
    assert.equal(standingD.extra, -3)
  })

  test('does not modify historical match records when standings are calculated', async () => {
    const beforeSweep = await snapshotHistory(sweepMatch.id)
    const beforeDeciding = await snapshotHistory(decidingMatch.id)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    assert.equal(standings.response.status, 200, standings.payload.message)

    assert.equal(await snapshotHistory(sweepMatch.id), beforeSweep)
    assert.equal(await snapshotHistory(decidingMatch.id), beforeDeciding)
  })
})
