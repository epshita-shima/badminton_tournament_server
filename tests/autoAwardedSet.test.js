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
let Game
let ScoreEvent
let hashPassword
let compareStandings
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
  ;({ User, Player, Team, Game, ScoreEvent } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))
  ;({ compareStandings } = await import('../src/services/standingsService.js'))
  const socketModule = await import('../src/config/socket.js')
  closeSocketServer = socketModule.closeSocketServer

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  socketModule.initializeSocket(server)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'award-super@example.com', role: 'super_admin' })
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

describe('automatic third-set award and points table', { concurrency: 1 }, () => {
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

  async function winTwoNil(match, winner) {
    await request(`/api/v1/matches/${match.id}/scoring/start`, { method: 'POST', token })
    await scoreMany(match, winner, winner.players[0], 15)
    await request(`/api/v1/matches/${match.id}/scoring/next-game`, { method: 'POST', token })
    return scoreMany(match, winner, winner.players[0], 15)
  }

  test('creates the tournament fixtures', async () => {
    token = await login('award-super@example.com')
    admin = await User.findOne({ email: 'award-super@example.com' })
    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Auto Award Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id
    teamA = await createRegisteredTeam({ tournamentId, name: 'Award A', createdBy: admin._id, prefix: 'AWA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Award B', createdBy: admin._id, prefix: 'AWB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Award C', createdBy: admin._id, prefix: 'AWC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Award D', createdBy: admin._id, prefix: 'AWD' })
    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Award Court', code: 'AW1' },
      })
    ).payload.court
    sweepMatch = await createAssignedMatch(teamA, teamB, '10:00')
    decidingMatch = await createAssignedMatch(teamC, teamD, '11:00')
  })

  test('auto-awards set 3 as 15-0 after a 2-0 result and keeps tournament points at 3', async () => {
    const finished = await winTwoNil(sweepMatch, teamA)
    const setThree = finished.payload.scoreboard.games[2]
    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamA._id))
    assert.equal(setThree.status, 'completed')
    assert.equal(setThree.autoAwarded, true)
    assert.equal(setThree.teamAScore, 15)
    assert.equal(setThree.teamBScore, 0)
    assert.equal(finished.payload.scoreboard.match.teamAMatchPoints, 3)
    assert.equal(finished.payload.scoreboard.match.teamBMatchPoints, 0)
    assert.equal(finished.payload.scoreboard.match.teamATotalPoints, 45)
    assert.equal(finished.payload.scoreboard.match.teamBTotalPoints, 0)

    const blocked = await scorePoint(sweepMatch, teamB, teamB.players[0])
    assert.equal(blocked.response.status, 409)

    const events = await ScoreEvent.countDocuments({ matchId: sweepMatch.id })
    assert.equal(events, 30)
    assert.equal(await ScoreEvent.countDocuments({ matchId: sweepMatch.id, gameId: setThree.id }), 0)
    assert.equal(await Game.countDocuments({ matchId: sweepMatch.id, gameNumber: 3 }), 1)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingA = standings.payload.standings.find((item) => item.teamId === String(teamA._id))
    const standingB = standings.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(standingA.matchesPlayed, 1)
    assert.equal(standingA.setsPlayed, 3)
    assert.equal(standingA.setsWon, 3)
    assert.equal(standingA.setsLost, 0)
    assert.equal(standingA.totalScore, 45)
    assert.equal(standingA.extra, 45)
    assert.equal(standingA.tournamentPoints, 3)
    assert.equal(standingB.setsPlayed, 3)
    assert.equal(standingB.setsWon, 0)
    assert.equal(standingB.setsLost, 3)
    assert.equal(standingB.totalScore, 0)
    assert.equal(standingB.extra, -45)
    assert.equal(standingB.tournamentPoints, 0)
    assert.equal(standingA.position, 1)
  })

  test('requires a real third set after a 1-1 result', async () => {
    await request(`/api/v1/matches/${decidingMatch.id}/scoring/start`, { method: 'POST', token })
    await scoreMany(decidingMatch, teamC, teamC.players[0], 15)
    await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    const setTwo = await scoreMany(decidingMatch, teamD, teamD.players[0], 15)
    assert.equal(setTwo.payload.scoreboard.match.status, 'live')
    assert.equal(setTwo.payload.scoreboard.games[2].status, 'ready')
    assert.equal(setTwo.payload.scoreboard.games[2].autoAwarded, false)
    assert.equal(setTwo.payload.scoreboard.permissions.canStartNextGame, true)

    const next = await request(`/api/v1/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(next.response.status, 200, next.payload.message)
    const finished = await scoreMany(decidingMatch, teamD, teamD.players[1], 15)
    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].autoAwarded, false)
    assert.equal(finished.payload.scoreboard.games[2].teamBScore, 15)
    assert.equal(finished.payload.scoreboard.match.teamBMatchPoints, 3)
  })

  test('undo removes the automatic award and restores a playable match', async () => {
    const undone = await request(`/api/v1/matches/${sweepMatch.id}/scoring/undo`, { method: 'POST', token })
    assert.equal(undone.response.status, 200, undone.payload.message)
    assert.equal(undone.payload.scoreboard.match.status, 'live')
    assert.equal(undone.payload.scoreboard.games[1].status, 'live')
    assert.equal(undone.payload.scoreboard.games[1].teamAScore, 14)
    assert.equal(undone.payload.scoreboard.games[2].status, 'pending')
    assert.equal(undone.payload.scoreboard.games[2].autoAwarded, false)
    assert.equal(undone.payload.scoreboard.games[2].teamAScore, 0)
    assert.equal(undone.payload.scoreboard.match.winnerTeamId, null)
    assert.equal(await Game.countDocuments({ matchId: sweepMatch.id, gameNumber: 3 }), 1)
    assert.equal(await ScoreEvent.countDocuments({ matchId: sweepMatch.id, gameId: undone.payload.scoreboard.games[2].id }), 0)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingA = standings.payload.standings.find((item) => item.teamId === String(teamA._id))
    assert.equal(standingA.tournamentPoints, 0)
    assert.equal(standingA.matchesPlayed, 0)

    const restored = await scorePoint(sweepMatch, teamA, teamA.players[0])
    assert.equal(restored.payload.scoreboard.match.status, 'completed')
    assert.equal(restored.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(restored.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(await Game.countDocuments({ matchId: sweepMatch.id }), 3)
  })

  test('correction from 2-0 to 1-1 restores a playable third set, and correcting back re-awards it', async () => {
    const before = await request(`/api/v1/matches/${sweepMatch.id}/scoreboard`, { token })
    const lastEvent = before.payload.scoreboard.lastActiveEvent
    const corrected = await request(`/api/v1/matches/${sweepMatch.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: lastEvent.id,
        teamId: String(teamB._id),
        playerId: String(teamB.players[0]),
        correctionReason: 'Winning point belonged to Team B',
      },
    })
    assert.equal(corrected.response.status, 200, corrected.payload.message)
    assert.equal(corrected.payload.scoreboard.match.status, 'live')
    assert.equal(corrected.payload.scoreboard.games[1].teamAScore, 14)
    assert.equal(corrected.payload.scoreboard.games[1].teamBScore, 1)
    assert.equal(corrected.payload.scoreboard.games[2].autoAwarded, false)

    await scoreMany(sweepMatch, teamB, teamB.players[0], 14)
    const oneOne = await request(`/api/v1/matches/${sweepMatch.id}/scoreboard`, { token })
    assert.equal(oneOne.payload.scoreboard.games[1].teamAScore, 14)
    assert.equal(oneOne.payload.scoreboard.games[1].teamBScore, 15)
    assert.equal(oneOne.payload.scoreboard.match.status, 'live')
    assert.equal(oneOne.payload.scoreboard.games[2].status, 'ready')
    assert.equal(oneOne.payload.scoreboard.games[2].autoAwarded, false)
    assert.equal(oneOne.payload.scoreboard.permissions.canStartNextGame, true)

    const restoredSweep = await request(`/api/v1/matches/${sweepMatch.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: oneOne.payload.scoreboard.lastActiveEvent.id,
        teamId: String(teamA._id),
        playerId: String(teamA.players[0]),
        correctionReason: 'Set 2 winning point belonged to Team A',
      },
    })
    assert.equal(restoredSweep.response.status, 200, restoredSweep.payload.message)
    assert.equal(restoredSweep.payload.scoreboard.games[1].teamAScore, 15)
    assert.equal(restoredSweep.payload.scoreboard.games[1].teamBScore, 14)
    assert.equal(restoredSweep.payload.scoreboard.match.status, 'completed')
    assert.equal(restoredSweep.payload.scoreboard.match.winnerTeamId, String(teamA._id))
    assert.equal(restoredSweep.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(restoredSweep.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(restoredSweep.payload.scoreboard.games[2].teamBScore, 0)
    assert.equal(restoredSweep.payload.scoreboard.match.teamAMatchPoints, 3)
    assert.equal(await Game.countDocuments({ matchId: sweepMatch.id, gameNumber: 3 }), 1)
    assert.equal(
      await ScoreEvent.countDocuments({
        matchId: sweepMatch.id,
        gameId: restoredSweep.payload.scoreboard.games[2].id,
        eventType: 'point',
      }),
      0,
    )
  })

  test('ranks the points table with the backend tie-break order', async () => {
    const rows = [
      {
        teamName: 'Zulu',
        tournamentPoints: 3,
        matchesWon: 1,
        setsWon: 2,
        extra: 4,
        totalScore: 40,
        totalPointsScored: 40,
        totalPointsConceded: 36,
      },
      {
        teamName: 'Alpha',
        tournamentPoints: 6,
        matchesWon: 2,
        setsWon: 4,
        extra: 1,
        totalScore: 50,
        totalPointsScored: 50,
        totalPointsConceded: 49,
      },
      {
        teamName: 'Bravo',
        tournamentPoints: 3,
        matchesWon: 1,
        setsWon: 3,
        extra: 1,
        totalScore: 30,
        totalPointsScored: 30,
        totalPointsConceded: 29,
      },
      {
        teamName: 'Charlie',
        tournamentPoints: 3,
        matchesWon: 1,
        setsWon: 3,
        extra: 8,
        totalScore: 20,
        totalPointsScored: 20,
        totalPointsConceded: 12,
      },
      {
        teamName: 'Delta',
        tournamentPoints: 3,
        matchesWon: 1,
        setsWon: 3,
        extra: 8,
        totalScore: 28,
        totalPointsScored: 28,
        totalPointsConceded: 20,
      },
      {
        teamName: 'Echo',
        tournamentPoints: 3,
        matchesWon: 1,
        setsWon: 3,
        extra: 8,
        totalScore: 28,
        totalPointsScored: 28,
        totalPointsConceded: 20,
      },
    ]

    const ranked = [...rows].sort(compareStandings).map((row) => row.teamName)
    assert.deepEqual(ranked, ['Alpha', 'Delta', 'Echo', 'Charlie', 'Bravo', 'Zulu'])

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const positions = standings.payload.standings.map((row) => row.position)
    assert.deepEqual(positions, standings.payload.standings.map((_, index) => index + 1))
    for (let index = 1; index < standings.payload.standings.length; index += 1) {
      assert.ok(compareStandings(standings.payload.standings[index - 1], standings.payload.standings[index]) <= 0)
    }
  })
})
