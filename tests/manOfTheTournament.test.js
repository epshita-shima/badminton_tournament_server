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
  const assigned = await request(`/api/v1/matches/${created.payload.match.id}/assignment`, {
    method: 'POST',
    token,
    body: { courtId },
  })
  assert.equal(assigned.response.status, 200, assigned.payload.message)
  const started = await request(`/api/v1/matches/${created.payload.match.id}/scoring/start`, {
    method: 'POST',
    token,
  })
  assert.equal(started.response.status, 200, started.payload.message)
  return created.payload.match
}

async function scorePoint(token, matchId, team, player) {
  return request(`/api/v1/matches/${matchId}/scoring/points`, {
    method: 'POST',
    token,
    body: { teamId: String(team._id), playerId: String(player) },
  })
}

async function scoreMany(token, matchId, team, player, count) {
  let last
  for (let index = 0; index < count; index += 1) {
    last = await scorePoint(token, matchId, team, player)
    assert.equal(last.response.status, 200, last.payload.message)
  }
  return last
}

async function playFifteenThirteen(token, matchId, winnerTeam, winnerPlayer, loserTeam, loserPlayer) {
  for (let index = 0; index < 13; index += 1) {
    await scoreMany(token, matchId, winnerTeam, winnerPlayer, 1)
    await scoreMany(token, matchId, loserTeam, loserPlayer, 1)
  }
  await scoreMany(token, matchId, winnerTeam, winnerPlayer, 2)
}

async function awardFor(token, tournamentId) {
  const result = await request(`/api/v1/tournaments/${tournamentId}/man-of-the-tournament`, { token })
  assert.equal(result.response.status, 200, result.payload.message)
  return result.payload
}

function winnerIds(award) {
  return (award.winners || []).map((player) => player.playerId).sort()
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
  await createUser({ email: 'viewer@example.com', role: 'viewer' })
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

describe('man of the tournament', { concurrency: 1 }, () => {
  let token
  let viewerToken
  let admin
  let scorekeeper
  let tournamentId
  let otherTournamentId
  let emptyTournamentId
  let teamA
  let teamB
  let teamC
  let teamD
  let otherTeamA
  let otherTeamB
  let matchOne
  let matchTwo
  let playerA
  let playerB

  test('returns an empty award when a tournament has no scoring events', async () => {
    token = await login('super@example.com')
    viewerToken = await login('viewer@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    emptyTournamentId = await createTournament(token, 'Empty MOTM Open')
    await createRegisteredTeam({
      tournamentId: emptyTournamentId,
      name: 'Empty Team A',
      createdBy: admin._id,
      prefix: 'EA',
    })

    const award = await awardFor(token, emptyTournamentId)
    assert.equal(award.tournamentId, emptyTournamentId)
    assert.equal(award.awardState, 'empty')
    assert.equal(award.isFinal, false)
    assert.equal(award.highestPoints, 0)
    assert.equal(award.isTie, false)
    assert.deepEqual(award.winners, [])
    assert.deepEqual(award.ranking, [])
    assert.equal(award.hasScoringEvents, false)

    const unauthenticated = await request(`/api/v1/tournaments/${emptyTournamentId}/man-of-the-tournament`)
    assert.equal(unauthenticated.response.status, 401)

    const viewerAward = await awardFor(viewerToken, emptyTournamentId)
    assert.equal(viewerAward.awardState, 'empty')
  })

  test('identifies the highest individual scorer and keeps a provisional ranking while ongoing', async () => {
    tournamentId = await createTournament(token, 'MOTM Open')
    await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'upcoming' },
    })
    await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'ongoing' },
    })

    teamA = await createRegisteredTeam({ tournamentId, name: 'MOTM Team A', createdBy: admin._id, prefix: 'MA' })
    teamB = await createRegisteredTeam({ tournamentId, name: 'MOTM Team B', createdBy: admin._id, prefix: 'MB' })
    teamC = await createRegisteredTeam({ tournamentId, name: 'MOTM Team C', createdBy: admin._id, prefix: 'MC' })
    teamD = await createRegisteredTeam({ tournamentId, name: 'MOTM Team D', createdBy: admin._id, prefix: 'MD' })
    playerA = String(teamA.players[0])
    playerB = String(teamB.players[0])

    const courtOne = await createCourt(token, 'MOTM Court 1', 'MC1')
    const courtTwo = await createCourt(token, 'MOTM Court 2', 'MC2')
    matchOne = await createAssignedMatch({
      token,
      tournamentId,
      teamA,
      teamB,
      courtId: courtOne.id,
      startTime: '10:00',
    })

    await playFifteenThirteen(token, matchOne.id, teamA, teamA.players[0], teamB, teamB.players[0])
    const nextGame = await request(`/api/v1/matches/${matchOne.id}/scoring/next-game`, { method: 'POST', token })
    assert.equal(nextGame.response.status, 200, nextGame.payload.message)
    await scoreMany(token, matchOne.id, teamA, teamA.players[0], 5)
    await scoreMany(token, matchOne.id, teamB, teamB.players[0], 2)

    const award = await awardFor(token, tournamentId)
    assert.equal(award.tournamentStatus, 'ongoing')
    assert.equal(award.awardState, 'provisional')
    assert.equal(award.isFinal, false)
    assert.equal(award.highestPoints, 20)
    assert.equal(award.isTie, false)
    assert.equal(award.winners.length, 1)
    assert.equal(award.winners[0].playerId, playerA)
    assert.equal(award.winners[0].playerName, 'MA A')
    assert.equal(award.winners[0].teamName, 'MOTM Team A')
    assert.equal(award.winners[0].profileImage, '/uploads/MA-A.png')
    assert.equal(award.winners[0].totalPoints, 20)
    assert.equal(award.ranking[0].playerId, playerA)
    assert.equal(award.ranking[1].playerId, playerB)
    assert.equal(award.ranking[1].totalPoints, 15)

    matchTwo = await createAssignedMatch({
      token,
      tournamentId,
      teamA: teamC,
      teamB: teamD,
      courtId: courtTwo.id,
      startTime: '11:00',
    })
    await scoreMany(token, matchTwo.id, teamC, teamC.players[0], 4)

    const afterSecondMatch = await awardFor(token, tournamentId)
    assert.equal(afterSecondMatch.winners[0].playerId, playerA)
    assert.equal(afterSecondMatch.winners[0].totalPoints, 20)
    const playerC = afterSecondMatch.ranking.find((player) => player.playerId === String(teamC.players[0]))
    assert.equal(playerC.totalPoints, 4)
  })

  test('aggregates points across matches in the same tournament', async () => {
    const extra = await scoreMany(token, matchTwo.id, teamC, teamC.players[1], 3)
    assert.equal(extra.response.status, 200)

    const stats = await request(`/api/v1/tournaments/${tournamentId}/player-stats`, { token })
    const firstMatchPlayer = stats.payload.players.find((player) => player.playerId === playerA)
    const secondMatchPlayer = stats.payload.players.find((player) => player.playerId === String(teamC.players[0]))
    assert.equal(firstMatchPlayer.totalPoints, 20)
    assert.equal(secondMatchPlayer.totalPoints, 4)
  })

  test('shows a tie when two players share the highest total', async () => {
    await scoreMany(token, matchOne.id, teamB, teamB.players[0], 5)
    const award = await awardFor(token, tournamentId)
    assert.equal(award.highestPoints, 20)
    assert.equal(award.isTie, true)
    assert.deepEqual(winnerIds(award), [playerA, playerB].sort())
    assert.equal(award.awardState, 'provisional')
  })

  test('excludes undone points from the ranking', async () => {
    const undone = await request(`/api/v1/matches/${matchOne.id}/scoring/undo`, { method: 'POST', token })
    assert.equal(undone.response.status, 200, undone.payload.message)

    const award = await awardFor(token, tournamentId)
    assert.equal(award.isTie, false)
    assert.equal(award.winners[0].playerId, playerA)
    assert.equal(award.highestPoints, 20)
    const playerBStats = award.ranking.find((player) => player.playerId === playerB)
    assert.equal(playerBStats.totalPoints, 19)
  })

  test('applies a correction to the final player attribution only', async () => {
    const board = await request(`/api/v1/matches/${matchTwo.id}/scoreboard`, { token })
    const originalEventId = board.payload.scoreboard.lastActiveEvent.id
    const corrected = await request(`/api/v1/matches/${matchTwo.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: originalEventId,
        teamId: String(teamC._id),
        playerId: String(teamC.players[0]),
        correctionReason: 'Point attributed to the wrong partner',
      },
    })
    assert.equal(corrected.response.status, 200, corrected.payload.message)

    const stats = await request(`/api/v1/tournaments/${tournamentId}/player-stats`, { token })
    const partner = stats.payload.players.find((player) => player.playerId === String(teamC.players[1]))
    const leader = stats.payload.players.find((player) => player.playerId === String(teamC.players[0]))
    assert.equal(partner.totalPoints, 2)
    assert.equal(leader.totalPoints, 5)
  })

  test('never mixes statistics from another tournament', async () => {
    otherTournamentId = await createTournament(token, 'Other MOTM Open')
    otherTeamA = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Other Team A',
      createdBy: admin._id,
      prefix: 'OA',
    })
    otherTeamB = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Other Team B',
      createdBy: admin._id,
      prefix: 'OB',
    })
    const court = await createCourt(token, 'MOTM Court 3', 'MC3')
    const otherMatch = await createAssignedMatch({
      token,
      tournamentId: otherTournamentId,
      teamA: otherTeamA,
      teamB: otherTeamB,
      courtId: court.id,
      startTime: '12:00',
    })
    await scoreMany(token, otherMatch.id, otherTeamA, otherTeamA.players[0], 9)

    const original = await awardFor(token, tournamentId)
    const other = await awardFor(token, otherTournamentId)
    assert.equal(original.winners[0].playerId, playerA)
    assert.equal(original.highestPoints, 20)
    assert.equal(other.winners[0].playerId, String(otherTeamA.players[0]))
    assert.equal(other.highestPoints, 9)
    assert.equal(
      original.ranking.some((player) => player.playerId === String(otherTeamA.players[0])),
      false,
    )
  })

  test('aggregates points across multiple matches', async () => {
    const court = await createCourt(token, 'MOTM Match Court', 'MSC')
    const firstMatches = []
    for (const startTime of ['14:00', '15:00', '16:00']) {
      firstMatches.push(
        await createAssignedMatch({
          token,
          tournamentId,
          teamA,
          teamB: teamC,
          courtId: court.id,
          startTime,
        }),
      )
    }

    async function winMatch(match, team, player) {
      await scoreMany(token, match.id, team, player, 15)
      const nextGame = await request(`/api/v1/matches/${match.id}/scoring/next-game`, { method: 'POST', token })
      assert.equal(nextGame.response.status, 200, nextGame.payload.message)
      await scoreMany(token, match.id, team, player, 15)
    }

    await winMatch(firstMatches[0], teamA, teamA.players[0])
    await winMatch(firstMatches[1], teamA, teamA.players[0])
    await winMatch(firstMatches[2], teamA, teamA.players[0])

    const afterFirstMatches = await awardFor(token, tournamentId)
    assert.equal(afterFirstMatches.winners[0].playerId, playerA)
    assert.equal(afterFirstMatches.highestPoints, 110)

    const secondMatch = await createAssignedMatch({
      token,
      tournamentId,
      teamA,
      teamB: teamD,
      courtId: court.id,
      startTime: '17:00',
    })
    await scoreMany(token, secondMatch.id, teamA, teamA.players[0], 6)

    const afterSecondMatch = await awardFor(token, tournamentId)
    assert.equal(afterSecondMatch.winners[0].playerId, playerA)
    assert.equal(afterSecondMatch.highestPoints, 116)
    assert.equal(afterSecondMatch.awardState, 'provisional')
  })

  test('shows the final Man of the Tournament only after completion', async () => {
    const ongoing = await awardFor(token, tournamentId)
    assert.equal(ongoing.awardState, 'provisional')
    assert.equal(ongoing.isFinal, false)

    const completed = await request(`/api/v1/tournaments/${tournamentId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'completed' },
    })
    assert.equal(completed.response.status, 200, completed.payload.message)

    const award = await awardFor(token, tournamentId)
    assert.equal(award.tournamentStatus, 'completed')
    assert.equal(award.awardState, 'final')
    assert.equal(award.isFinal, true)
    assert.equal(award.isTie, false)
    assert.equal(award.winners[0].playerId, playerA)
    assert.equal(award.winners[0].totalPoints, 116)
  })
})
