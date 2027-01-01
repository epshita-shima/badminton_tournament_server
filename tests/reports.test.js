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

async function request(path, { method = 'GET', body, token, raw = false } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(raw ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

  if (raw) {
    return { response, buffer: Buffer.from(await response.arrayBuffer()) }
  }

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

describe('match and team reports', { concurrency: 1 }, () => {
  let superToken
  let adminToken
  let otherAdminToken
  let scorekeeperToken
  let viewerToken
  let tournamentId
  let otherTournamentId
  let teamA
  let teamB
  let completedMatch
  let scheduledMatch
  let cancelledMatch
  let court

  async function scoreMany(match, team, player, count) {
    for (let index = 0; index < count; index += 1) {
      const scored = await request(`/api/v1/matches/${match.id}/scoring/points`, {
        method: 'POST',
        token: superToken,
        body: { teamId: String(team._id), playerId: String(player) },
      })
      assert.equal(scored.response.status, 200, scored.payload.message)
    }
  }

  test('prepares report fixtures', async () => {
    await createUser({ email: 'super@example.com', role: 'super_admin' })
    const admin = await createUser({ email: 'tadmin@example.com', role: 'tournament_admin' })
    await createUser({ email: 'other-admin@example.com', role: 'tournament_admin' })
    await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
    await createUser({ email: 'viewer@example.com', role: 'viewer' })

    superToken = await login('super@example.com')
    const createdTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: {
        name: 'Reports Open',
        tournamentDate: '2026-12-30',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
        assignedAdminIds: [String(admin._id)],
      },
    })
    tournamentId = createdTournament.payload.tournament.id
    admin.authorizedTournamentIds = [tournamentId]
    await admin.save()

    const otherTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token: superToken,
      body: {
        name: 'Other Reports Open',
        tournamentDate: '2026-12-30',
        venue: 'Side Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-29',
      },
    })
    otherTournamentId = otherTournament.payload.tournament.id

    adminToken = await login('tadmin@example.com')
    otherAdminToken = await login('other-admin@example.com')
    scorekeeperToken = await login('scorekeeper@example.com')
    viewerToken = await login('viewer@example.com')

    teamA = await createRegisteredTeam({
      tournamentId,
      name: 'Report Team A',
      createdBy: admin._id,
      prefix: 'RPA',
    })
    teamB = await createRegisteredTeam({
      tournamentId,
      name: 'Report Team B',
      createdBy: admin._id,
      prefix: 'RPB',
    })
    court = (
      await request('/api/v1/courts', {
        method: 'POST',
        token: superToken,
        body: { name: 'Report Court', code: 'RPC' },
      })
    ).payload.court

    completedMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token: superToken,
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
    scheduledMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token: superToken,
        body: {
          tournamentId,
          teamA: String(teamA._id),
          teamB: String(teamB._id),
          matchDate: '2026-12-29',
          startTime: '11:00',
          matchNumber: '002',
        },
      })
    ).payload.match
    cancelledMatch = (
      await request('/api/v1/matches', {
        method: 'POST',
        token: superToken,
        body: {
          tournamentId,
          teamA: String(teamB._id),
          teamB: String(teamA._id),
          matchDate: '2026-12-27',
          startTime: '09:00',
          matchNumber: '003',
        },
      })
    ).payload.match

    await request(`/api/v1/matches/${completedMatch.id}/assignment`, {
      method: 'POST',
      token: superToken,
      body: { courtId: court.id },
    })
    await request(`/api/v1/matches/${completedMatch.id}/scoring/start`, { method: 'POST', token: superToken })
    await scoreMany(completedMatch, teamA, teamA.players[0], 15)
    await request(`/api/v1/matches/${completedMatch.id}/scoring/next-game`, { method: 'POST', token: superToken })
    await scoreMany(completedMatch, teamA, teamA.players[0], 15)
    await request(`/api/v1/matches/${cancelledMatch.id}/cancel`, { method: 'POST', token: superToken })
  })

  test('filters the match schedule report and hides cancelled matches by default', async () => {
    const report = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, { token: superToken })
    assert.equal(report.response.status, 200, report.payload.message)
    assert.equal(report.payload.report.title, 'Match Schedule & Results')
    assert.equal(report.payload.report.rows.length, 2)
    assert.equal(report.payload.report.rows.some((row) => row.matchStatus === 'cancelled'), false)

    const completed = report.payload.report.rows.find((row) => row.matchStatus === 'completed')
    const scheduled = report.payload.report.rows.find((row) => row.matchStatus === 'scheduled')
    assert.equal(completed.set1Score, '15-0')
    assert.equal(completed.set2Score, '15-0')
    assert.equal(completed.set3Score, 'Auto-awarded (15–0)')
    assert.equal(completed.teamATournamentPoints, 3)
    assert.equal(completed.teamBTournamentPoints, 0)
    assert.equal(completed.winningTeam, 'Report Team A')
    assert.equal(completed.teamAPlayer1, 'RPA A')
    assert.equal(completed.court, 'Report Court')
    assert.equal(scheduled.winningTeam, '')
    assert.equal(scheduled.set1Score, '-')
    assert.equal(scheduled.teamATournamentPoints, null)
    assert.equal(scheduled.teamATournamentPointsLabel, 'Pending')

    const teamFiltered = await request(
      `/api/v1/reports/matches?tournamentId=${tournamentId}&teamId=${teamA._id}&status=completed`,
      { token: superToken },
    )
    assert.equal(teamFiltered.payload.report.rows.length, 1)
    assert.equal(teamFiltered.payload.report.team.name, 'Report Team A')

    const cancelled = await request(
      `/api/v1/reports/matches?tournamentId=${tournamentId}&status=cancelled`,
      { token: superToken },
    )
    assert.equal(cancelled.payload.report.rows.length, 1)
    assert.equal(cancelled.payload.report.rows[0].matchStatus, 'cancelled')

    const dated = await request(
      `/api/v1/reports/matches?tournamentId=${tournamentId}&dateFrom=2026-12-29&dateTo=2026-12-29`,
      { token: superToken },
    )
    assert.equal(dated.payload.report.rows.length, 1)
    assert.equal(dated.payload.report.rows[0].matchStatus, 'scheduled')
  })

  test('returns the detailed match report with every status and per-set scores', async () => {
    const path = `/api/v1/reports/matches/detailed?tournamentId=${tournamentId}`
    const report = await request(path, { token: superToken })
    assert.equal(report.response.status, 200, report.payload.message)
    const { title, rows } = report.payload.report
    assert.equal(title, 'Detailed Match Schedule & Score Entry Report')
    assert.deepEqual(rows.map((row) => row.matchStatus), ['cancelled', 'completed', 'scheduled'])

    const completed = rows[1]
    assert.equal(completed.matchDate, '2026-12-28')
    assert.equal(completed.day, 'Monday')
    assert.equal(completed.court, 'Report Court')
    assert.equal(completed.startTime, '10:00')
    assert.equal(completed.team, '')
    assert.equal(completed.round, '')
    assert.equal(completed.team1Name, 'Report Team A')
    assert.equal(completed.team1Players, 'RPA A & RPA B')
    assert.equal(completed.team2Name, 'Report Team B')
    assert.equal(completed.team2Players, 'RPB A & RPB B')
    assert.deepEqual([completed.set1Team1, completed.set1Team2], [15, 0])
    assert.deepEqual([completed.set2Team1, completed.set2Team2], [15, 0])
    assert.deepEqual([completed.set3Team1, completed.set3Team2], [15, 0])
    assert.equal(completed.set3AutoAwarded, true)
    assert.equal(completed.winningTeam, 'Report Team A')
    assert.deepEqual([completed.totalPointTeam1, completed.totalPointTeam2], [45, 0])
    assert.equal(completed.team1TournamentPoints, 3)
    assert.equal(completed.team2TournamentPoints, 0)

    const scheduled = rows[2]
    assert.equal(scheduled.court, '')
    assert.equal(scheduled.set1Team1, null)
    assert.equal(scheduled.set3Team2, null)
    assert.equal(scheduled.set3AutoAwarded, false)
    assert.equal(scheduled.winningTeam, '')
    assert.equal(scheduled.totalPointTeam1, null)
  })

  test('does not count a set that was not required and keeps the auto-award on the Team 2 side', async () => {
    const { Game } = await import('../src/models/index.js')
    const setThree = await Game.findOne({ matchId: completedMatch.id, gameNumber: 3 }).lean()
    const path = `/api/v1/reports/matches/detailed?tournamentId=${tournamentId}&status=completed`

    await Game.updateOne({ _id: setThree._id }, { status: 'not_required', autoAwarded: false, teamAScore: 0 })
    const notRequired = (await request(path, { token: superToken })).payload.report.rows[0]
    assert.deepEqual([notRequired.set3Team1, notRequired.set3Team2], [null, null])
    assert.deepEqual([notRequired.totalPointTeam1, notRequired.totalPointTeam2], [30, 0])

    await Game.updateOne({ _id: setThree._id }, { status: 'completed', autoAwarded: true, teamAScore: 0, teamBScore: 15 })
    const teamTwo = (await request(path, { token: superToken })).payload.report.rows[0]
    assert.deepEqual([teamTwo.set3Team1, teamTwo.set3Team2, teamTwo.set3AutoAwarded], [0, 15, true])

    await Game.replaceOne({ _id: setThree._id }, setThree)
  })

  test('filters the detailed match report and shows a stored round name', async () => {
    const { Match } = await import('../src/models/index.js')
    await Match.updateOne({ _id: scheduledMatch.id }, { roundName: 'Quarter-Final' })
    const base = `/api/v1/reports/matches/detailed?tournamentId=${tournamentId}`

    const dated = await request(`${base}&dateFrom=2026-12-29&dateTo=2026-12-29`, { token: superToken })
    assert.equal(dated.payload.report.rows.length, 1)
    assert.equal(dated.payload.report.rows[0].round, 'Quarter-Final')

    const cancelled = await request(`${base}&status=cancelled&teamId=${teamA._id}`, { token: superToken })
    assert.equal(cancelled.payload.report.rows.length, 1)
    assert.equal(cancelled.payload.report.team.name, 'Report Team A')

    const invalidStatus = await request(`${base}&status=unknown`, { token: superToken })
    assert.equal(invalidStatus.response.status, 400)

    const foreignTeam = await createRegisteredTeam({
      tournamentId: otherTournamentId,
      name: 'Foreign Team',
      createdBy: teamA.createdBy,
      prefix: 'FRN',
    })
    const foreign = await request(`${base}&teamId=${foreignTeam._id}`, { token: adminToken })
    assert.equal(foreign.response.status, 400)
    assert.doesNotMatch(JSON.stringify(foreign.payload), /Foreign Team/)
  })

  test('enforces detailed report access and exports its PDF', async () => {
    const path = `/api/v1/reports/matches/detailed`
    const anonymous = await request(`${path}?tournamentId=${tournamentId}`)
    assert.equal(anonymous.response.status, 401)

    for (const suffix of ['', '/pdf']) {
      const blocked = await request(`${path}${suffix}?tournamentId=${tournamentId}`, { token: otherAdminToken })
      assert.equal(blocked.response.status, 403)
    }

    for (const token of [scorekeeperToken, viewerToken]) {
      const view = await request(`${path}?tournamentId=${tournamentId}`, { token })
      assert.equal(view.response.status, 200, view.payload.message)
      assert.equal(view.payload.report.permissions.canExport, false)
      const exported = await request(`${path}/pdf?tournamentId=${tournamentId}`, { token })
      assert.equal(exported.response.status, 403)
    }

    const pdf = await request(`${path}/pdf?tournamentId=${tournamentId}&status=completed`, {
      token: adminToken,
      raw: true,
    })
    assert.equal(pdf.response.status, 200)
    assert.equal(pdf.response.headers.get('content-type'), 'application/pdf')
    const content = pdf.buffer.toString('latin1')
    assert.match(content, /Detailed Match Schedule & Score Entry Report/)
    assert.match(content, /Filters: Match Status: Completed/)
    assert.doesNotMatch(content, /Date From/)
    assert.match(content, /\(\\\(15\x960\\\)\)/)
  })

  test('returns a team report with existing team and player data', async () => {
    const report = await request(
      `/api/v1/reports/teams?tournamentId=${tournamentId}&teamId=${teamA._id}&playerId=${teamA.players[0]}`,
      { token: superToken },
    )
    assert.equal(report.response.status, 200, report.payload.message)
    assert.equal(report.payload.report.team.name, 'Report Team A')
    assert.equal(report.payload.report.team.tournamentName, 'Reports Open')
    assert.equal(report.payload.report.team.leader, 'RPA A')
    assert.equal(report.payload.report.team.player1, 'RPA A')
    assert.equal(report.payload.report.team.player2, 'RPA B')
    assert.equal(report.payload.report.player.name, 'RPA A')
    assert.equal(report.payload.report.performance.matchesWon, 1)
    assert.equal(report.payload.report.performance.tournamentPoints, 3)
    assert.equal(report.payload.report.history.some((row) => row.winningTeam === 'Report Team A'), true)
  })

  test('enforces report authorization and export permissions', async () => {
    const adminReport = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, { token: adminToken })
    assert.equal(adminReport.response.status, 200, adminReport.payload.message)

    const blockedAdmin = await request(`/api/v1/reports/matches?tournamentId=${otherTournamentId}`, {
      token: otherAdminToken,
    })
    assert.equal(blockedAdmin.response.status, 403)

    const scorekeeperReport = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, {
      token: scorekeeperToken,
    })
    assert.equal(scorekeeperReport.response.status, 200, scorekeeperReport.payload.message)
    assert.equal(scorekeeperReport.payload.report.permissions.canExport, false)

    const scorekeeperTeam = await request(
      `/api/v1/reports/teams?tournamentId=${tournamentId}&teamId=${teamA._id}`,
      { token: scorekeeperToken },
    )
    assert.equal(scorekeeperTeam.response.status, 403)

    const viewerReport = await request(`/api/v1/reports/matches?tournamentId=${tournamentId}`, { token: viewerToken })
    assert.equal(viewerReport.response.status, 200, viewerReport.payload.message)

    const scorekeeperPdf = await request(`/api/v1/reports/matches/pdf?tournamentId=${tournamentId}`, {
      token: scorekeeperToken,
      raw: true,
    })
    assert.equal(scorekeeperPdf.response.status, 403)

    const pdf = await request(`/api/v1/reports/matches/pdf?tournamentId=${tournamentId}&status=completed`, {
      token: superToken,
      raw: true,
    })
    assert.equal(pdf.response.status, 200)
    assert.equal(pdf.response.headers.get('content-type'), 'application/pdf')
    assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF')
    assert.match(pdf.buffer.toString('utf8'), /Match Schedule & Results/)
    assert.match(pdf.buffer.toString('utf8'), /Reports Open/)
    assert.match(pdf.buffer.toString('utf8'), /Page 1 of/)
    assert.match(pdf.buffer.toString('latin1'), /T1 Pts/)

    const teamPdf = await request(`/api/v1/reports/teams/pdf?tournamentId=${tournamentId}&teamId=${teamA._id}`, {
      token: adminToken,
      raw: true,
    })
    assert.equal(teamPdf.response.status, 200)
    assert.equal(teamPdf.buffer.subarray(0, 4).toString(), '%PDF')
    assert.match(teamPdf.buffer.toString('utf8'), /Team Report/)
  })
})
