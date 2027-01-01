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

describe('tournament points integration', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groupA
  let teamA
  let teamB
  let teamC
  let teamD
  let courtId
  let straightMatch
  let decidingMatch
  let liveMatch
  let unlinkedMatch
  let knockoutMatch

  async function request(path, { method = 'GET', body, as = 'admin', raw = false } = {}) {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: {
        ...(raw ? {} : { 'Content-Type': 'application/json' }),
        ...(tokens[as] ? { Authorization: `Bearer ${tokens[as]}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (raw) {
      return { status: response.status, buffer: Buffer.from(await response.arrayBuffer()), headers: response.headers }
    }
    return { status: response.status, payload: await response.json() }
  }

  async function expectOk(path, options, status = 200) {
    const result = await request(path, options)
    assert.equal(result.status, status, `${path}: ${result.payload?.message}`)
    return result.payload
  }

  async function createPair(name, prefix) {
    const players = await models.Player.create([
      { name: `${prefix} One`, employeeId: `${prefix}-1` },
      { name: `${prefix} Two`, employeeId: `${prefix}-2` },
    ])
    const registered = await expectOk(
      '/teams/register',
      {
        method: 'POST',
        body: {
          tournamentId,
          teams: [
            {
              name,
              players: players.map((player) => ({ playerId: String(player._id) })),
              leaderIndex: 0,
              groupId: groupA.id,
            },
          ],
        },
      },
      201,
    )
    return registered.teams[0]
  }

  let nextTestMatchNumber = 1

  async function createLeagueMatch(home, away, startTime) {
    const created = await expectOk(
      '/matches',
      {
        method: 'POST',
        body: {
          tournamentId,
          teamA: home.id,
          teamB: away.id,
          matchDate: '2027-01-02',
          startTime,
          stage: 'league',
          matchNumber: String(nextTestMatchNumber).padStart(3, '0'),
        },
      },
      201,
    )
    nextTestMatchNumber += 1
    await expectOk(`/matches/${created.match.id}/assignment`, {
      method: 'POST',
      body: { courtId },
    })
    return created.match
  }

  async function scoreSet(matchId, team, points = 15) {
    for (let index = 0; index < points; index += 1) {
      await expectOk(`/matches/${matchId}/scoring/points`, {
        method: 'POST',
        body: { teamId: team.id, playerId: team.players[0].id },
      })
    }
  }

  before(async () => {
    mongoServer = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ launchTimeout: 60000 }],
    })
    process.env.MONGODB_URI = mongoServer.getUri()

    const { app } = await import('../src/app.js')
    models = await import('../src/models/index.js')
    const { hashPassword } = await import('../src/utils/password.js')
    await mongoose.connect(process.env.MONGODB_URI)

    server = http.createServer(app)
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    baseUrl = `http://127.0.0.1:${server.address().port}`

    const passwordHash = await hashPassword('password123')
    for (const [key, role] of [
      ['admin', 'super_admin'],
      ['viewer', 'viewer'],
    ]) {
      const email = `points-${key}@example.com`
      await models.User.create({ name: `Points ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const createdTournament = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Points Open', tournamentDate: '2027-01-02', venue: 'Main Hall' } },
      201,
    )
    tournamentId = createdTournament.tournament.id
    const groups = await expectOk(`/tournaments/${tournamentId}/groups`, { method: 'POST', body: { name: 'Group A' } }, 201)
    groupA = groups.groups[0]
    teamA = await createPair('Points A', 'PTA')
    teamB = await createPair('Points B', 'PTB')
    teamC = await createPair('Points C', 'PTC')
    teamD = await createPair('Points D', 'PTD')
    courtId = (
      await expectOk('/courts', { method: 'POST', body: { name: 'Points Court', code: 'PTC' } }, 201)
    ).court.id

    straightMatch = await createLeagueMatch(teamA, teamB, '09:00')
    await expectOk(`/matches/${straightMatch.id}/scoring/start`, { method: 'POST' })
    await scoreSet(straightMatch.id, teamA)
    await expectOk(`/matches/${straightMatch.id}/scoring/next-game`, { method: 'POST' })
    await scoreSet(straightMatch.id, teamA)

    decidingMatch = await createLeagueMatch(teamA, teamC, '10:00')
    await expectOk(`/matches/${decidingMatch.id}/scoring/start`, { method: 'POST' })
    await scoreSet(decidingMatch.id, teamA)
    await expectOk(`/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST' })
    await scoreSet(decidingMatch.id, teamC)
    await expectOk(`/matches/${decidingMatch.id}/scoring/next-game`, { method: 'POST' })
    await scoreSet(decidingMatch.id, teamA)

    liveMatch = await createLeagueMatch(teamB, teamC, '11:00')
    await expectOk(`/matches/${liveMatch.id}/scoring/start`, { method: 'POST' })
    await scoreSet(liveMatch.id, teamB, 8)

    unlinkedMatch = await createLeagueMatch(teamB, teamA, '12:00')
    await models.Match.updateOne({ _id: unlinkedMatch.id }, { $unset: { groupId: 1, subGroupId: 1 } })
    await models.Match.updateOne(
      { _id: unlinkedMatch.id },
      {
        status: 'completed',
        winnerTeamId: teamB.id,
        completedAt: new Date(),
      },
    )
    await models.Game.updateMany(
      { matchId: unlinkedMatch.id, gameNumber: { $in: [1, 2] } },
      { status: 'completed', winnerTeamId: teamB.id, teamAScore: 8, teamBScore: 15 },
    )
    await models.Game.updateOne(
      { matchId: unlinkedMatch.id, gameNumber: 3 },
      { status: 'completed', winnerTeamId: teamB.id, teamAScore: 0, teamBScore: 15, autoAwarded: true },
    )

    knockoutMatch = await models.Match.create({
      tournamentId,
      matchNumber: 99,
      teamA: teamA.id,
      teamB: teamC.id,
      stage: 'knockout',
      status: 'completed',
      matchDate: new Date('2027-01-03'),
      startTime: '15:00',
      winnerTeamId: teamA.id,
      completedAt: new Date(),
      groupId: groupA.id,
      createdBy: (await models.User.findOne({ email: 'points-admin@example.com' }))._id,
    })
    await models.Game.create({
      matchId: knockoutMatch._id,
      gameNumber: 1,
      status: 'completed',
      teamAScore: 15,
      teamBScore: 4,
      winnerTeamId: teamA.id,
    })
    await models.Game.create({
      matchId: knockoutMatch._id,
      gameNumber: 2,
      status: 'completed',
      teamAScore: 15,
      teamBScore: 6,
      winnerTeamId: teamA.id,
    })
    await models.Game.create({
      matchId: knockoutMatch._id,
      gameNumber: 3,
      status: 'completed',
      teamAScore: 15,
      teamBScore: 0,
      winnerTeamId: teamA.id,
      autoAwarded: true,
    })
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

  test('awards 3-0 and 2-1 tournament points from completed sets', async () => {
    const standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    const table = standings.leagueTables.find((item) => item.key === 'A')
    const rowA = table.standings.find((row) => row.teamId === teamA.id)
    const rowB = table.standings.find((row) => row.teamId === teamB.id)
    const rowC = table.standings.find((row) => row.teamId === teamC.id)
    const rowD = table.standings.find((row) => row.teamId === teamD.id)

    assert.equal(rowA.tournamentPoints, 5)
    assert.equal(rowB.tournamentPoints, 0)
    assert.equal(rowC.tournamentPoints, 1)
    assert.equal(rowC.matchesPlayed, 1)
    assert.equal(rowD.matchesPlayed, 0)
    assert.equal(rowD.tournamentPoints, 0)
    assert.equal(standings.leagueReview.unlinkedLeagueMatches >= 1, true)
    assert.equal(
      standings.leagueReview.unlinkedLeagueMatchDetails.some((item) => item.reason === 'Match is missing groupId.'),
      true,
    )
  })

  test('dashboard, results, and reports expose the same official match points', async () => {
    const dashboard = await expectOk(`/dashboard/summary?tournamentId=${tournamentId}`)
    const recentStraight = dashboard.recentResults.find((item) => item.id === straightMatch.id)
    const recentDeciding = dashboard.recentResults.find((item) => item.id === decidingMatch.id)
    assert.equal(recentStraight.teamATournamentPoints, 3)
    assert.equal(recentStraight.teamBTournamentPoints, 0)
    assert.equal(recentDeciding.teamATournamentPoints, 2)
    assert.equal(recentDeciding.teamBTournamentPoints, 1)
    assert.equal(
      dashboard.operations.standingsOverview.some((table) => table.rows.some((row) => row.tournamentPoints === 5)),
      true,
    )
    const performanceA = dashboard.teams.performance.find((row) => row.id === teamA.id)
    assert.equal(performanceA.tournamentPoints, 5)
    assert.equal(performanceA.wins >= 2, true)

    const results = await expectOk(`/matches/results?tournamentId=${tournamentId}&status=all`)
    const resultStraight = results.items.find((item) => item.id === straightMatch.id)
    const resultLive = results.items.find((item) => item.id === liveMatch.id)
    assert.equal(resultStraight.teamATournamentPoints, 3)
    assert.equal(resultStraight.tournamentPointsFinal, true)
    assert.equal(resultLive.teamATournamentPoints, null)
    assert.equal(resultLive.tournamentPointsLabel, 'Live')

    const matchReport = await expectOk(`/reports/matches?tournamentId=${tournamentId}`)
    const reportStraight = matchReport.report.rows.find((row) => row.matchNumber === straightMatch.matchCode)
    const reportLive = matchReport.report.rows.find((row) => row.matchNumber === liveMatch.matchCode)
    assert.equal(reportStraight.teamATournamentPoints, 3)
    assert.equal(reportStraight.teamBTournamentPoints, 0)
    assert.equal(reportStraight.set3Score, 'Auto-awarded (15–0)')
    assert.equal(reportLive.teamATournamentPoints, null)
    assert.equal(reportLive.teamATournamentPointsLabel, 'Live')

    const detailed = await expectOk(`/reports/matches/detailed?tournamentId=${tournamentId}&status=completed`)
    const detailedStraight = detailed.report.rows.find((row) => row.matchNumber === straightMatch.matchCode)
    assert.equal(detailedStraight.team1TournamentPoints, 3)
    assert.equal(detailedStraight.team2TournamentPoints, 0)
    assert.deepEqual([detailedStraight.totalPointTeam1, detailedStraight.totalPointTeam2], [45, 0])

    const operations = await expectOk(`/reports/operations?tournamentId=${tournamentId}`)
    const operationsRow = operations.report.standings[0].rows.find((row) => row.officialTeamId === teamA.officialTeamId)
    assert.equal(operationsRow.tournamentPoints, 5)

    const teamReport = await expectOk(`/reports/teams?tournamentId=${tournamentId}&teamId=${teamA.id}`)
    assert.equal(teamReport.report.performance.tournamentPoints, 5)
  })

  test('pdf exports include tournament points and remain readable', async () => {
    const matchPdf = await request(`/reports/matches/pdf?tournamentId=${tournamentId}&status=completed`, { raw: true })
    assert.equal(matchPdf.status, 200)
    const matchText = matchPdf.buffer.toString('latin1')
    assert.match(matchText, /Match Schedule & Results/)
    assert.match(matchText, /T1 Pts/)
    assert.match(matchText, /T2 Pts/)
    assert.match(matchText, /Page 1 of/)

    const detailedPdf = await request(`/reports/matches/detailed/pdf?tournamentId=${tournamentId}&status=completed`, {
      raw: true,
    })
    assert.equal(detailedPdf.status, 200)
    const detailedText = detailedPdf.buffer.toString('latin1')
    assert.match(detailedText, /T1 Tournament Points/)
    assert.match(detailedText, /Rally Total/)
    assert.match(detailedText, /Page 1 of/)
  })

  test('viewers can read points displays for an authorized tournament only', async () => {
    const viewerResults = await request(`/matches/results?tournamentId=${tournamentId}`, { as: 'viewer' })
    assert.equal(viewerResults.status, 200)
    assert.equal(
      viewerResults.payload.items.some((item) => item.tournamentPointsFinal && item.teamATournamentPoints === 3),
      true,
    )
  })
})
