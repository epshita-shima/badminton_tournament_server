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

function assertNoPrivateFields(value) {
  const serialized = JSON.stringify(value)
  assert.equal(serialized.includes('employeeId'), false)
  assert.equal(serialized.includes('phone'), false)
  assert.equal(serialized.includes('password'), false)
  assert.equal(serialized.includes('passwordHash'), false)
  assert.equal(serialized.includes('accessToken'), false)
  assert.equal(serialized.includes('refreshToken'), false)
  assert.equal(serialized.includes('designation'), false)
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

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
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

describe('public player directory', { concurrency: 1 }, () => {
  let token
  let admin
  let scorekeeper
  let tournamentId
  let otherTournamentId
  let teamA
  let teamB
  let match
  let liveMatch
  let leader
  let partner
  let opponent
  let inactivePlayer
  let withdrawnPlayer
  let unregisteredPlayer

  async function scorePoint(matchId, team, playerId) {
    return request(`/api/v1/matches/${matchId}/scoring/points`, {
      method: 'POST',
      token,
      body: {
        teamId: String(team._id),
        playerId: String(playerId),
      },
    })
  }

  async function scoreMany(matchId, team, playerId, count) {
    for (let index = 0; index < count; index += 1) {
      const result = await scorePoint(matchId, team, playerId)
      assert.equal(result.response.status, 200, result.payload.message)
    }
  }

  test('sets up registered players, scoring history, and ineligible records', async () => {
    token = await login('super@example.com')
    admin = await User.findOne({ email: 'super@example.com' })
    scorekeeper = await User.findOne({ email: 'scorekeeper@example.com' })

    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Public Directory Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    tournamentId = createdTournament.payload.tournament.id

    const otherTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: {
        name: 'Reserve Cup',
        tournamentDate: '2026-12-31',
        venue: 'Side Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-30',
      },
    })
    otherTournamentId = otherTournament.payload.tournament.id

    leader = await Player.create({
      name: 'Asha Rahman',
      employeeId: 'EMP-ASHA',
      phone: '01700000001',
      department: 'Operations',
      designation: 'Coordinator',
      profileImage: '/uploads/players/asha.jpg',
    })
    partner = await Player.create({
      name: 'Bimal Karim',
      employeeId: 'EMP-BIMAL',
      phone: '01700000002',
      department: 'Finance',
    })
    opponent = await Player.create({
      name: 'Chitra Sen',
      employeeId: 'EMP-CHITRA',
      phone: '01700000003',
      department: 'Sales',
    })
    const opponentPartner = await Player.create({
      name: 'Dipak Hasan',
      employeeId: 'EMP-DIPAK',
      phone: '01700000004',
    })
    inactivePlayer = await Player.create({
      name: 'Inactive Player',
      employeeId: 'EMP-INACTIVE',
      phone: '01700000005',
      isActive: false,
    })
    withdrawnPlayer = await Player.create({
      name: 'Withdrawn Player',
      employeeId: 'EMP-WITHDRAWN',
      phone: '01700000006',
    })
    unregisteredPlayer = await Player.create({
      name: 'Unregistered Player',
      employeeId: 'EMP-FREE',
      phone: '01700000007',
    })

    teamA = await Team.create({
      tournamentId,
      name: 'Falcons',
      players: [leader._id, partner._id],
      leaderPlayerId: leader._id,
      createdBy: admin._id,
      registrationStatus: 'registered',
    })
    teamB = await Team.create({
      tournamentId,
      name: 'Hawks',
      players: [opponent._id, opponentPartner._id],
      leaderPlayerId: opponent._id,
      createdBy: admin._id,
      registrationStatus: 'registered',
    })
    await Team.create({
      tournamentId,
      name: 'Withdrawn Side',
      players: [withdrawnPlayer._id, inactivePlayer._id],
      leaderPlayerId: withdrawnPlayer._id,
      createdBy: admin._id,
      registrationStatus: 'withdrawn',
    })

    const extraPlayers = []
    for (let index = 1; index <= 12; index += 1) {
      extraPlayers.push(
        await Player.create({
          name: `Directory Player ${String(index).padStart(2, '0')}`,
          employeeId: `EMP-DIR-${index}`,
          phone: `017000001${String(index).padStart(2, '0')}`,
        }),
      )
    }
    for (let index = 0; index < extraPlayers.length; index += 2) {
      await Team.create({
        tournamentId: otherTournamentId,
        name: `Reserve Team ${index / 2 + 1}`,
        players: [extraPlayers[index]._id, extraPlayers[index + 1]._id],
        leaderPlayerId: extraPlayers[index]._id,
        createdBy: admin._id,
        registrationStatus: 'registered',
      })
    }

    const court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 01', code: 'C01' },
      })
    ).payload.court
    const courtTwo = (
      await request('/api/v1/courts', {
        method: 'POST',
        token,
        body: { name: 'Court 02', code: 'C02' },
      })
    ).payload.court

    const createdMatch = await request('/api/v1/matches', {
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
    assert.equal(createdMatch.response.status, 201, createdMatch.payload.message)
    match = createdMatch.payload.match

    const createdLiveMatch = await request('/api/v1/matches', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: String(teamA._id),
        teamB: String(teamB._id),
        matchDate: '2026-12-29',
        startTime: '12:00',
        matchNumber: '002',
      },
    })
    assert.equal(createdLiveMatch.response.status, 201, createdLiveMatch.payload.message)
    liveMatch = createdLiveMatch.payload.match

    const assigned = await request(`/api/v1/matches/${match.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: court.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    const assignedLive = await request(`/api/v1/matches/${liveMatch.id}/assignment`, {
      method: 'POST',
      token,
      body: { courtId: courtTwo.id, assignedScorekeeperId: String(scorekeeper._id) },
    })
    assert.equal(assigned.response.status, 200, assigned.payload.message)
    assert.equal(assignedLive.response.status, 200, assignedLive.payload.message)

    const started = await request(`/api/v1/matches/${match.id}/scoring/start`, { method: 'POST', token })
    assert.equal(started.response.status, 200, started.payload.message)
    await scorePoint(match.id, teamA, leader._id)
    await scorePoint(match.id, teamA, leader._id)
    const undone = await request(`/api/v1/matches/${match.id}/scoring/undo`, { method: 'POST', token })
    assert.equal(undone.response.status, 200)
    await scorePoint(match.id, teamA, partner._id)
    const board = await request(`/api/v1/matches/${match.id}/scoreboard`, { token })
    const corrected = await request(`/api/v1/matches/${match.id}/scoring/correct`, {
      method: 'POST',
      token,
      body: {
        eventId: board.payload.scoreboard.lastActiveEvent.id,
        teamId: String(teamA._id),
        playerId: String(leader._id),
        correctionReason: 'Point belonged to the team leader',
      },
    })
    assert.equal(corrected.response.status, 200)
    await scoreMany(match.id, teamA, leader._id, 13)
    await request(`/api/v1/matches/${match.id}/scoring/next-game`, { method: 'POST', token })
    await scoreMany(match.id, teamA, leader._id, 15)

    const completed = await request(`/api/v1/matches/${match.id}/scoreboard`, { token })
    assert.equal(completed.payload.scoreboard.match.status, 'completed')
    assert.equal(completed.payload.scoreboard.match.winnerTeamId, String(teamA._id))

    await request(`/api/v1/matches/${liveMatch.id}/scoring/start`, { method: 'POST', token })
    await scorePoint(liveMatch.id, teamB, opponent._id)
  })

  test('lists eligible players without authentication or private fields', async () => {
    const { response, payload } = await request('/api/v1/public/players?limit=50')
    assert.equal(response.status, 200)
    assert.equal(payload.success, true)
    assert.equal(payload.items.some((player) => player.name === 'Asha Rahman'), true)
    assert.equal(payload.items.some((player) => player.name === 'Inactive Player'), false)
    assert.equal(payload.items.some((player) => player.name === 'Withdrawn Player'), false)
    assert.equal(payload.items.some((player) => player.name === 'Unregistered Player'), false)
    assertNoPrivateFields(payload)

    const asha = payload.items.find((player) => player.name === 'Asha Rahman')
    assert.equal(asha.currentTeam.name, 'Falcons')
    assert.equal(asha.department, 'Operations')
    assert.equal(asha.totalPoints, 30)
    assert.equal(asha.matchesPlayed, 1)
    assert.equal(asha.isActive, true)
  })

  test('searches, filters, and paginates the public directory', async () => {
    const search = await request('/api/v1/public/players?search=Asha')
    assert.equal(search.response.status, 200)
    assert.equal(search.payload.items.length, 1)
    assert.equal(search.payload.items[0].name, 'Asha Rahman')

    const byTournament = await request(`/api/v1/public/players?tournamentId=${tournamentId}&limit=50`)
    assert.equal(byTournament.payload.items.every((player) => player.tournaments.some((item) => item.id === tournamentId)), true)
    assert.equal(byTournament.payload.items.some((player) => player.name.startsWith('Directory Player')), false)

    const byTeam = await request(`/api/v1/public/players?teamId=${teamA._id}`)
    assert.equal(byTeam.payload.items.length, 2)

    const pageOne = await request('/api/v1/public/players?page=1&limit=12')
    const pageTwo = await request('/api/v1/public/players?page=2&limit=12')
    assert.equal(pageOne.payload.items.length, 12)
    assert.equal(pageOne.payload.pagination.pages >= 2, true)
    assert.equal(pageTwo.payload.items.length > 0, true)
    assert.notEqual(pageOne.payload.items[0].id, pageTwo.payload.items[0].id)
  })

  test('returns a public profile with authoritative statistics', async () => {
    const { response, payload } = await request(`/api/v1/public/players/${leader._id}`)
    assert.equal(response.status, 200)
    assertNoPrivateFields(payload)
    assert.equal(payload.player.name, 'Asha Rahman')
    assert.equal(payload.player.publicId, String(leader._id))
    assert.equal(payload.player.isLeader, true)
    assert.equal(payload.player.currentTeam.name, 'Falcons')
    assert.equal(payload.player.statistics.totalPoints, 30)
    assert.equal(payload.player.statistics.matchesPlayed, 1)
    assert.equal(payload.player.statistics.matchesWon, 1)
    assert.equal(payload.player.statistics.matchesLost, 0)
    assert.equal(payload.player.statistics.winPercentage, 100)
    assert.equal(payload.player.statistics.tournamentCount, 1)

    const completedMatch = payload.player.matchHistory.find((item) => item.matchId === match.id)
    assert.equal(completedMatch.result, 'Win')
    assert.equal(completedMatch.playerPoints, 30)
    assert.equal(completedMatch.opponentTeam, 'Hawks')
    assert.equal(completedMatch.tournamentName, 'Public Directory Open')

    const unfinished = payload.player.matchHistory.find((item) => item.matchId === liveMatch.id)
    assert.equal(unfinished.result, null)
    assert.equal(payload.player.tournamentHistory[0].teamName, 'Falcons')
    assert.equal(payload.player.tournamentHistory[0].totalPoints, 30)
  })

  test('does not count unfinished matches as wins or losses', async () => {
    const { payload } = await request(`/api/v1/public/players/${opponent._id}`)
    assert.equal(payload.player.statistics.matchesPlayed, 1)
    assert.equal(payload.player.statistics.matchesLost, 1)
    assert.equal(payload.player.statistics.totalPoints, 1)
    assert.equal(payload.player.matchHistory.some((item) => item.matchId === liveMatch.id && item.result === null), true)
  })

  test('hides ineligible players and rejects invalid identifiers', async () => {
    const inactive = await request(`/api/v1/public/players/${inactivePlayer._id}`)
    const withdrawn = await request(`/api/v1/public/players/${withdrawnPlayer._id}`)
    const unregistered = await request(`/api/v1/public/players/${unregisteredPlayer._id}`)
    const invalid = await request('/api/v1/public/players/not-a-valid-id')

    assert.equal(inactive.response.status, 404)
    assert.equal(withdrawn.response.status, 404)
    assert.equal(unregistered.response.status, 404)
    assert.equal(invalid.response.status, 400)
  })

  test('keeps public endpoints read-only and authenticated management protected', async () => {
    const publicCreate = await request('/api/v1/public/players', {
      method: 'POST',
      body: { name: 'Should Not Create' },
    })
    const publicUpdate = await request(`/api/v1/public/players/${leader._id}`, {
      method: 'PATCH',
      body: { name: 'Hacked' },
    })
    const managedList = await request('/api/v1/players')
    const managedCreate = await request('/api/v1/players', {
      method: 'POST',
      body: { name: 'Public Visitor' },
    })
    const managedProfile = await request(`/api/v1/players/${leader._id}`)

    assert.equal(publicCreate.response.status, 404)
    assert.equal(publicUpdate.response.status, 404)
    assert.equal(managedList.response.status, 401)
    assert.equal(managedCreate.response.status, 401)
    assert.equal(managedProfile.response.status, 401)

    const authenticated = await request(`/api/v1/players/${leader._id}`, { token })
    assert.equal(authenticated.response.status, 200)
    assert.equal(authenticated.payload.player.employeeId, 'EMP-ASHA')
    assert.equal(authenticated.payload.player.phone, '01700000001')
  })
})
