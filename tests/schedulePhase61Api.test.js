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
let hashPassword
let closeSocketServer

async function request(path, { method = 'GET', body, token, raw = false } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (raw) {
    return { response, buffer: Buffer.from(await response.arrayBuffer()) }
  }
  return { response, payload: await response.json() }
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

describe('phase 6.1 printable schedule API', { concurrency: 1 }, () => {
  let token
  let tournamentId
  let upcomingMatch
  let liveMatch
  let completedMatch
  let knockoutMatch

  before(async () => {
    const admin = await User.create({
      name: 'Schedule Admin',
      email: 'schedule61@example.com',
      passwordHash: await hashPassword('password123'),
      role: 'super_admin',
      isActive: true,
    })
    const login = await request('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'schedule61@example.com', password: 'password123' },
    })
    token = login.payload.accessToken

    const tournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: { name: 'Printable Open', venue: 'Main Hall', tournamentDate: '2027-01-02' },
    })
    tournamentId = tournament.payload.tournament.id

    async function createTeam(name, prefix) {
      const playerA = await Player.create({ name: `${prefix} One`, employeeId: `${prefix}-1` })
      const playerB = await Player.create({ name: `${prefix} Two`, employeeId: `${prefix}-2` })
      return Team.create({
        tournamentId,
        name,
        players: [playerA._id, playerB._id],
        leaderPlayerId: playerA._id,
        officialTeamId: prefix,
        createdBy: admin._id,
        registrationStatus: 'registered',
      })
    }

    const teamA = await createTeam('Print A', 'A-1')
    const teamB = await createTeam('Print B', 'A-2')
    const teamC = await createTeam('Print C', 'A-3')
    const teamD = await createTeam('Print D', 'A-4')

    upcomingMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token,
        body: {
          tournamentId,
          teamA: String(teamA._id),
          teamB: String(teamB._id),
          matchDate: '2027-01-02',
          startTime: '09:00',
          matchNumber: '001',
        },
      })
    ).payload.match

    liveMatch = await Match.create({
      tournamentId,
      matchNumber: 20,
      teamA: teamA._id,
      teamB: teamC._id,
      stage: 'league',
      status: 'live',
      matchDate: new Date('2027-01-02T00:00:00.000Z'),
      startTime: '11:00',
      createdBy: admin._id,
    })
    await Game.create({
      matchId: liveMatch._id,
      gameNumber: 1,
      status: 'live',
      teamAScore: 8,
      teamBScore: 6,
    })

    completedMatch = await Match.create({
      tournamentId,
      matchNumber: 21,
      teamA: teamA._id,
      teamB: teamD._id,
      stage: 'league',
      status: 'completed',
      winnerTeamId: teamA._id,
      matchDate: new Date('2027-01-03T00:00:00.000Z'),
      startTime: '10:00',
      createdBy: admin._id,
    })
    await Game.create([
      { matchId: completedMatch._id, gameNumber: 1, status: 'completed', teamAScore: 15, teamBScore: 10, winnerTeamId: teamA._id },
      { matchId: completedMatch._id, gameNumber: 2, status: 'completed', teamAScore: 15, teamBScore: 12, winnerTeamId: teamA._id },
      {
        matchId: completedMatch._id,
        gameNumber: 3,
        status: 'completed',
        teamAScore: 15,
        teamBScore: 0,
        winnerTeamId: teamA._id,
        autoAwarded: true,
      },
    ])

    knockoutMatch = await Match.create({
      tournamentId,
      matchNumber: 22,
      teamA: teamB._id,
      teamB: teamC._id,
      stage: 'knockout',
      bracketKey: 'group-a',
      fixtureKey: 'final',
      roundName: 'Final',
      status: 'scheduled',
      matchDate: new Date('2027-01-04T00:00:00.000Z'),
      startTime: '16:00',
      createdBy: admin._id,
    })
  })

  test('returns upcoming, live, completed, and knockout schedule scores from stored games', async () => {
    const schedule = await request(`/api/v1/matches/schedule?tournamentId=${tournamentId}`, { token })
    assert.equal(schedule.response.status, 200, schedule.payload.message)
    assert.equal(schedule.payload.tournament.dateRange, '2027-01-02')

    const upcoming = schedule.payload.items.find((item) => item.id === upcomingMatch.id)
    assert.equal(upcoming.scoreLabel, 'Upcoming')
    assert.equal(upcoming.winnerLabel, '')
    assert.equal(upcoming.matchDate, '2027-01-02')
    assert.equal(upcoming.day, 'Saturday')

    const live = schedule.payload.items.find((item) => item.id === String(liveMatch._id))
    assert.equal(live.scoreLabel, 'Set 01: Team-1 8–6 Team-2 — Live')

    const completed = schedule.payload.items.find((item) => item.id === String(completedMatch._id))
    assert.match(completed.scoreLabel, /Auto-awarded \(15–0\)/)
    assert.match(completed.winnerLabel, /A-1/)
    assert.equal(completed.stageLabel, 'League')

    const knockout = schedule.payload.items.find((item) => item.id === String(knockoutMatch._id))
    assert.equal(knockout.stageLabel, 'Knockout')
    assert.equal(knockout.scoreLabel, 'Upcoming')
  })

  test('respects date, status, and knockout filters and exports a PDF', async () => {
    const dated = await request(`/api/v1/matches/schedule?tournamentId=${tournamentId}&dateFrom=2027-01-03&dateTo=2027-01-03`, {
      token,
    })
    assert.equal(dated.response.status, 200, dated.payload.message)
    assert.equal(dated.payload.items.length, 1)
    assert.equal(dated.payload.items[0].id, String(completedMatch._id))

    const knockout = await request(`/api/v1/matches/schedule?tournamentId=${tournamentId}&competition=knockout`, { token })
    assert.equal(knockout.payload.items.length, 1)
    assert.equal(knockout.payload.items[0].stageLabel, 'Knockout')

    const pdf = await request(`/api/v1/matches/schedule/pdf?tournamentId=${tournamentId}&dateFrom=2027-01-03&dateTo=2027-01-03`, {
      token,
      raw: true,
    })
    assert.equal(pdf.response.status, 200)
    assert.match(pdf.response.headers.get('content-type') || '', /pdf/)
    assert.match(pdf.buffer.toString('latin1'), /Tournament Match Schedule/)
    assert.match(pdf.buffer.toString('latin1'), /Page 1 of/)
  })
})
