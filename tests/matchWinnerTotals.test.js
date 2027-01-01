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

describe('match winner, sets won, totals, and series points', { concurrency: 1 }, () => {
  let token
  let admin
  let tournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let teamE
  let teamF
  let court
  let scorekeeper
  let exampleMatch
  let sweepMatch
  let fewerPointsMatch
  let series
  let seriesMatches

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

  async function scoreSetTo(match, scoreA, scoreB) {
    const shared = Math.min(scoreA, scoreB)
    for (let index = 0; index < shared; index += 1) {
      await scoreMany(match, teamA, teamA.players[0], 1)
      await scoreMany(match, teamB, teamB.players[0], 1)
    }
    if (scoreA > shared) {
      await scoreMany(match, teamA, teamA.players[0], scoreA - shared)
    }
    if (scoreB > shared) {
      await scoreMany(match, teamB, teamB.players[0], scoreB - shared)
    }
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
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    return created
  }

  async function winMatchTwoNil(match, team, player) {
    const started = await request(`/api/v1/matches/${match.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)
    await scoreMany(match, team, player, 15)
    await request(`/api/v1/matches/${match.id}/scoring/next-game`, { method: 'POST', token })
    return scoreMany(match, team, player, 15)
  }

  test('creates the tournament fixtures used by the scoring cases', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Winner Totals Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id

    teamA = await createRegisteredTeam({ tournamentId, name: 'Totals Team A', createdBy: admin._id, prefix: 'TTA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'Totals Team B', createdBy: admin._id, prefix: 'TTB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'Totals Team C', createdBy: admin._id, prefix: 'TTC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'Totals Team D', createdBy: admin._id, prefix: 'TTD' })
    teamE = await createRegisteredTeam({ tournamentId, name: 'Totals Team E', createdBy: admin._id, prefix: 'TTE' })
    teamF = await createRegisteredTeam({ tournamentId, name: 'Totals Team F', createdBy: admin._id, prefix: 'TTF' })

    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Totals Court', code: 'TC1' },
      })
    ).payload.court

    exampleMatch = await createAssignedMatch(teamA, teamB, '10:00')
    sweepMatch = await createAssignedMatch(teamC, teamD, '11:00')
    fewerPointsMatch = await createAssignedMatch(teamE, teamF, '12:00')
  })

  test('decides the example match by sets won and keeps totals independent', async () => {
    const started = await request(`/api/v1/matches/${exampleMatch.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)

    await scoreSetTo(exampleMatch, 13, 15)
    let board = await request(`/api/v1/matches/${exampleMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.games[0].status, 'completed')
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 0)
    assert.equal(board.payload.scoreboard.teamB.gamesWon, 1)
    assert.equal(board.payload.scoreboard.match.teamATotalPoints, 13)
    assert.equal(board.payload.scoreboard.match.teamBTotalPoints, 15)

    await request(`/api/v1/matches/${exampleMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreSetTo(exampleMatch, 15, 12)
    board = await request(`/api/v1/matches/${exampleMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.games[1].status, 'completed')
    assert.equal(board.payload.scoreboard.games[2].status, 'ready')
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(board.payload.scoreboard.teamB.gamesWon, 1)
    assert.equal(board.payload.scoreboard.match.status, 'live')
    assert.equal(board.payload.scoreboard.match.teamATotalPoints, 28)
    assert.equal(board.payload.scoreboard.match.teamBTotalPoints, 27)

    await request(`/api/v1/matches/${exampleMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreMany(exampleMatch, teamA, teamA.players[0], 4)
    await scoreMany(exampleMatch, teamB, teamB.players[0], 3)
    board = await request(`/api/v1/matches/${exampleMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.games[2].status, 'live')
    assert.equal(board.payload.scoreboard.games[2].teamAScore, 4)
    assert.equal(board.payload.scoreboard.games[2].teamBScore, 3)
    assert.equal(board.payload.scoreboard.match.teamATotalPoints, 28)
    assert.equal(board.payload.scoreboard.match.teamBTotalPoints, 27)

    await scoreMany(exampleMatch, teamA, teamA.players[0], 9)
    await scoreMany(exampleMatch, teamB, teamB.players[0], 12)
    board = await request(`/api/v1/matches/${exampleMatch.id}/scoreboard`, { token })
    const publicBoard = await request(`/api/v1/public/matches/${exampleMatch.id}/scoreboard`)
    const exampleStandings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const exampleStandingA = exampleStandings.payload.standings.find((item) => item.teamId === String(teamA._id))
    const exampleStandingB = exampleStandings.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(exampleStandingA.totalPointsScored, 41)
    assert.equal(exampleStandingA.totalPointsConceded, 42)
    assert.equal(exampleStandingB.totalPointsScored, 42)
    assert.equal(exampleStandingB.totalPointsConceded, 41)
    assert.equal(exampleStandingB.matchesWon, 1)
    assert.equal(exampleStandingA.matchesPlayed, 1)
    assert.equal(exampleStandingB.setsWon, 2)
    assert.equal(exampleStandingA.setsWon, 1)

    assert.equal(board.payload.scoreboard.match.status, 'completed')
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(board.payload.scoreboard.teamB.gamesWon, 2)
    assert.equal(board.payload.scoreboard.match.winnerTeamId, String(teamB._id))
    assert.equal(board.payload.scoreboard.match.teamATotalPoints, 41)
    assert.equal(board.payload.scoreboard.match.teamBTotalPoints, 42)
    assert.equal(board.payload.scoreboard.match.teamAMatchPoints, 1)
    assert.equal(board.payload.scoreboard.match.teamBMatchPoints, 2)
    assert.equal(board.payload.scoreboard.match.matchPoints.teamA, 1)
    assert.equal(board.payload.scoreboard.match.matchPoints.teamB, 2)
    assert.equal(exampleStandingA.tournamentPoints, 1)
    assert.equal(exampleStandingB.tournamentPoints, 2)
    assert.equal(exampleStandingA.matchesPlayed, 1)
    assert.equal(exampleStandingB.matchesWon, 1)
    assert.equal(exampleStandingA.setsWon, 1)
    assert.equal(exampleStandingB.setsWon, 2)
    assert.equal(publicBoard.payload.scoreboard.match.winnerTeamId, board.payload.scoreboard.match.winnerTeamId)
    assert.equal(publicBoard.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(publicBoard.payload.scoreboard.teamB.gamesWon, 2)
    assert.equal(publicBoard.payload.scoreboard.match.teamATotalPoints, 41)
    assert.equal(publicBoard.payload.scoreboard.match.teamBTotalPoints, 42)
    assert.equal(publicBoard.payload.scoreboard.match.teamAMatchPoints, 1)
    assert.equal(publicBoard.payload.scoreboard.match.teamBMatchPoints, 2)
    assert.deepEqual(
      publicBoard.payload.scoreboard.games.map((game) => [game.teamAScore, game.teamBScore, game.status]),
      board.payload.scoreboard.games.map((game) => [game.teamAScore, game.teamBScore, game.status]),
    )
  })

  test('auto-awards the third set after a 2-0 win', async () => {
    const finished = await winMatchTwoNil(sweepMatch, teamC, teamC.players[0])
    assert.equal(finished.payload.scoreboard.match.status, 'completed')
    assert.equal(finished.payload.scoreboard.teamA.gamesWon, 3)
    assert.equal(finished.payload.scoreboard.games[2].status, 'completed')
    assert.equal(finished.payload.scoreboard.games[2].autoAwarded, true)
    assert.equal(finished.payload.scoreboard.games[2].teamAScore, 15)
    assert.equal(finished.payload.scoreboard.games[2].teamBScore, 0)
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamC._id))
    assert.equal(finished.payload.scoreboard.match.teamATotalPoints, 45)
    assert.equal(finished.payload.scoreboard.match.teamBTotalPoints, 0)
    assert.equal(finished.payload.scoreboard.match.teamAMatchPoints, 3)
    assert.equal(finished.payload.scoreboard.match.teamBMatchPoints, 0)
    const blockedNext = await request(`/api/v1/matches/${sweepMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(blockedNext.response.status, 409)
  })

  test('lets a team win 2-1 even with fewer total rally points', async () => {
    const started = await request(`/api/v1/matches/${fewerPointsMatch.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)

    async function scoreTeamSet(homeScore, awayScore) {
      const shared = Math.min(homeScore, awayScore)
      for (let index = 0; index < shared; index += 1) {
        await scoreMany(fewerPointsMatch, teamE, teamE.players[0], 1)
        await scoreMany(fewerPointsMatch, teamF, teamF.players[0], 1)
      }
      if (homeScore > shared) {
        await scoreMany(fewerPointsMatch, teamE, teamE.players[0], homeScore - shared)
      }
      if (awayScore > shared) {
        await scoreMany(fewerPointsMatch, teamF, teamF.players[0], awayScore - shared)
      }
    }

    await scoreTeamSet(15, 13)
    await request(`/api/v1/matches/${fewerPointsMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreTeamSet(10, 15)
    await request(`/api/v1/matches/${fewerPointsMatch.id}/scoring/next-game`, { method: 'POST', token })
    await scoreTeamSet(15, 13)

    const board = await request(`/api/v1/matches/${fewerPointsMatch.id}/scoreboard`, { token })
    assert.equal(board.payload.scoreboard.teamA.gamesWon, 2)
    assert.equal(board.payload.scoreboard.teamB.gamesWon, 1)
    assert.equal(board.payload.scoreboard.match.winnerTeamId, String(teamE._id))
    assert.equal(board.payload.scoreboard.match.teamATotalPoints, 40)
    assert.equal(board.payload.scoreboard.match.teamBTotalPoints, 41)
    assert.equal(board.payload.scoreboard.match.teamAMatchPoints, 2)
    assert.equal(board.payload.scoreboard.match.teamBMatchPoints, 1)
  })

  test('awards one tournament point for each set won in a completed match', async () => {
    const extraMatch = await createAssignedMatch(teamA, teamB, '14:00')
    seriesMatches = [extraMatch]
    const finished = await winMatchTwoNil(extraMatch, teamB, teamB.players[1])
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamB._id))
    assert.equal(finished.payload.scoreboard.match.teamAMatchPoints, 0)
    assert.equal(finished.payload.scoreboard.match.teamBMatchPoints, 3)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingA = standings.payload.standings.find((item) => item.teamId === String(teamA._id))
    const standingB = standings.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(standingA.tournamentPoints, 1)
    assert.equal(standingA.matchesLost, 2)
    assert.equal(standingB.tournamentPoints, 5)
    assert.equal(standingB.matchesWon, 2)
    assert.equal(standingB.setsWon >= 4, true)
    assert.equal(standingA.totalPointsScored > 0, true)
    assert.equal(standingB.totalPointsConceded > 0, true)
  })

  test('undo and correction recalculate match tournament points without duplicating them', async () => {
    const lastMatch = seriesMatches[0]
    const undone = await request(`/api/v1/matches/${lastMatch.id}/scoring/undo`, {
      method: 'POST',
      token,
    })
    assert.equal(undone.response.status, 200, undone.payload.message)
    assert.equal(undone.payload.scoreboard.match.status, 'live')
    assert.equal(undone.payload.scoreboard.games[1].status, 'live')
    assert.equal(undone.payload.scoreboard.games[1].teamBScore, 14)
    assert.equal(undone.payload.scoreboard.match.teamATotalPoints, 0)
    assert.equal(undone.payload.scoreboard.match.teamBTotalPoints, 15)
    assert.equal(undone.payload.scoreboard.match.teamAMatchPoints, 0)
    assert.equal(undone.payload.scoreboard.match.teamBMatchPoints, 0)

    const afterUndo = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const undoneStandingB = afterUndo.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(undoneStandingB.tournamentPoints, 2)

    const restored = await scorePoint(lastMatch, teamB, teamB.players[1])
    assert.equal(restored.payload.scoreboard.match.status, 'completed')
    assert.equal(restored.payload.scoreboard.match.winnerTeamId, String(teamB._id))
    assert.equal(restored.payload.scoreboard.match.teamBMatchPoints, 3)

    const lastEvent = restored.payload.scoreboard.lastActiveEvent
    const corrected = await request(`/api/v1/matches/${lastMatch.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: lastEvent.id,
        teamId: String(teamB._id),
        playerId: String(teamB.players[0]),
        correctionReason: 'Point awarded to the wrong player',
      },
    })
    assert.equal(corrected.response.status, 200, corrected.payload.message)
    assert.equal(corrected.payload.scoreboard.match.winnerTeamId, String(teamB._id))
    const correction = await ScoreEvent.findOne({ relatedEventId: lastEvent.id, eventType: 'correction' })
    assert.ok(correction)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingB = standings.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(standingB.tournamentPoints, 5)
  })

  test('recalculates tournament points when a completed match correction changes the winner', async () => {
    const lastMatch = seriesMatches[0]
    const before = await request(`/api/v1/matches/${lastMatch.id}/scoreboard`, { token })
    const lastEvent = before.payload.scoreboard.lastActiveEvent
    const corrected = await request(`/api/v1/matches/${lastMatch.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: lastEvent.id,
        teamId: String(teamA._id),
        playerId: String(teamA.players[0]),
        correctionReason: 'Winning point belonged to Team A',
      },
    })
    assert.equal(corrected.response.status, 200, corrected.payload.message)
    assert.equal(corrected.payload.scoreboard.match.status, 'live')
    assert.equal(corrected.payload.scoreboard.match.teamAMatchPoints, 0)
    assert.equal(corrected.payload.scoreboard.match.teamBMatchPoints, 0)
    assert.equal(corrected.payload.scoreboard.games[1].teamAScore, 1)
    assert.equal(corrected.payload.scoreboard.games[1].teamBScore, 14)

    const setTwoWin = await scoreMany(lastMatch, teamA, teamA.players[0], 14)
    assert.equal(setTwoWin.payload.scoreboard.games[1].status, 'completed')
    assert.equal(setTwoWin.payload.scoreboard.games[1].teamAScore, 15)
    assert.equal(setTwoWin.payload.scoreboard.games[1].teamBScore, 14)
    assert.equal(setTwoWin.payload.scoreboard.teamA.gamesWon, 1)
    assert.equal(setTwoWin.payload.scoreboard.teamB.gamesWon, 1)
    const nextSet = await request(`/api/v1/matches/${lastMatch.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(nextSet.response.status, 200, nextSet.payload.message)
    assert.equal(nextSet.payload.scoreboard.currentGame.gameNumber, 3)
    const finished = await scoreMany(lastMatch, teamA, teamA.players[0], 15)
    assert.equal(finished.payload.scoreboard.match.winnerTeamId, String(teamA._id))
    assert.equal(finished.payload.scoreboard.match.teamAMatchPoints, 2)
    assert.equal(finished.payload.scoreboard.match.teamBMatchPoints, 1)

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`, { token })
    const standingA = standings.payload.standings.find((item) => item.teamId === String(teamA._id))
    const standingB = standings.payload.standings.find((item) => item.teamId === String(teamB._id))
    assert.equal(standingA.tournamentPoints, 3)
    assert.equal(standingB.tournamentPoints, 3)
    assert.equal(await ScoreEvent.countDocuments({ matchId: lastMatch.id, eventType: 'correction' }) >= 1, true)
  })
})
