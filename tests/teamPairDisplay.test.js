import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { pairDisplayName } from '../src/utils/teamDisplay.js'

process.env.NODE_ENV = 'test'
process.env.JWT_ACCESS_SECRET = 'test-access-secret-value-32chars-min'
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-value-32chars-min'
process.env.JWT_ACCESS_EXPIRES_IN = '15m'
process.env.JWT_REFRESH_EXPIRES_IN = '7d'
process.env.CLIENT_ORIGIN = 'http://localhost:5174'
process.env.COOKIE_SECURE = 'false'
process.env.COOKIE_SAME_SITE = 'lax'

const PAIR_ONE = 'Dr. Ishak & SABBIR JR'
const PAIR_TWO = 'Hridoy Hasan & Rahabir'

describe('pairDisplayName', () => {
  test('joins the two players in registration order', () => {
    assert.equal(pairDisplayName({ name: 'Falcons', players: [{ name: 'Rahat' }, { name: 'Kawsar' }] }), 'Rahat & Kawsar')
    assert.equal(pairDisplayName({ name: 'Falcons', players: [{ name: 'Kawsar' }, { name: 'Rahat' }] }), 'Kawsar & Rahat')
  })

  test('falls back safely and never uses the custom team name', () => {
    assert.equal(pairDisplayName({ name: 'Falcons', players: [{ name: 'Rahat' }] }), 'Rahat & Player unavailable')
    assert.equal(pairDisplayName({ name: 'Falcons', players: [null, { name: ' Kawsar ' }] }), 'Player unavailable & Kawsar')
    for (const team of [
      null,
      undefined,
      {},
      { name: 'Falcons' },
      { name: 'Falcons', players: [] },
      { name: 'Falcons', players: [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()] },
    ]) {
      assert.equal(pairDisplayName(team), 'Players unavailable')
    }
  })
})

describe('player pairs in match responses and reports', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  let token
  let admin
  let tournamentId
  let teamOne
  let teamTwo
  let match

  async function request(path, { method = 'GET', body, raw = false } = {}) {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (raw) {
      assert.equal(response.status, 200)
      return Buffer.from(await response.arrayBuffer()).toString('latin1')
    }
    return { status: response.status, payload: await response.json() }
  }

  async function get(path) {
    const result = await request(path)
    assert.equal(result.status, 200, `${path}: ${result.payload.message}`)
    return result.payload
  }

  async function createTeam(name, playerNames, tournament = tournamentId) {
    const players = await models.Player.create(playerNames.map((playerName) => ({ name: playerName })))
    return models.Team.create({
      tournamentId: tournament,
      name,
      players: players.map((player) => player._id),
      leaderPlayerId: players[0]._id,
      createdBy: admin._id,
      registrationStatus: 'registered',
    })
  }

  async function createTournament(name) {
    const created = await request('/tournaments', {
      method: 'POST',
      body: {
        name,
        tournamentDate: '2027-01-02',
        venue: 'Main Hall',
        registrationStartDate: '2026-12-01',
        registrationEndDate: '2026-12-31',
      },
    })
    assert.equal(created.status, 201, created.payload.message)
    return created.payload.tournament.id
  }

  async function createMatch(teamA, teamB, startTime) {
    const created = await request('/matches', {
      method: 'POST',
      body: { tournamentId, teamA: String(teamA._id), teamB: String(teamB._id), matchDate: '2027-01-02', startTime, matchNumber: startTime.replace(':', '') },
    })
    assert.equal(created.status, 201, created.payload.message)
    return created.payload.match
  }

  async function winSet() {
    for (let point = 0; point < 15; point += 1) {
      const scored = await request(`/matches/${match.id}/scoring/points`, {
        method: 'POST',
        body: { teamId: String(teamOne._id), playerId: String(teamOne.players[0]) },
      })
      assert.equal(scored.status, 200, scored.payload.message)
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

    admin = await models.User.create({
      name: 'Pair Admin',
      email: 'pair-admin@example.com',
      passwordHash: await hashPassword('password123'),
      role: 'super_admin',
      isActive: true,
    })
    const login = await request('/auth/login', {
      method: 'POST',
      body: { email: 'pair-admin@example.com', password: 'password123' },
    })
    token = login.payload.accessToken

    tournamentId = await createTournament('Pair Open')
    teamOne = await createTeam('Custom Falcons', ['Dr. Ishak', 'SABBIR JR'])
    teamTwo = await createTeam('Custom Hawks', ['Hridoy Hasan', 'Rahabir'])
    match = await createMatch(teamOne, teamTwo, '19:00')
    await createMatch(teamTwo, teamOne, '20:00')

    const court = await request('/courts', { method: 'POST', body: { name: 'Court-1', code: 'PAIR1' } })
    await request(`/matches/${match.id}/assignment`, { method: 'POST', body: { courtId: court.payload.court.id } })
    await request(`/matches/${match.id}/scoring/start`, { method: 'POST' })
    await winSet()
    await request(`/matches/${match.id}/scoring/next-game`, { method: 'POST' })
    await winSet()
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

  test('adds the pair to match responses and keeps the stored name field', async () => {
    const details = (await get(`/matches/${match.id}`)).match
    assert.equal(details.teamA.pairName, PAIR_ONE)
    assert.equal(details.teamB.pairName, PAIR_TWO)
    assert.equal(details.teamA.name, 'Custom Falcons')
    assert.equal(details.teamA.id, String(teamOne._id))

    const eligible = (await get(`/matches/eligible-teams?tournamentId=${tournamentId}`)).teams
    assert.deepEqual(eligible.map((team) => team.pairName), [PAIR_ONE, PAIR_TWO])
  })

  test('lets a pair be Team-1 in one match and Team-2 in another', async () => {
    const { items } = await get(`/matches?tournamentId=${tournamentId}`)
    assert.deepEqual(
      items.map((item) => [item.teamA.pairName, item.teamB.pairName]),
      [
        [PAIR_ONE, PAIR_TWO],
        [PAIR_TWO, PAIR_ONE],
      ],
    )
  })

  test('names the match sides Team-1 and Team-2 in validation messages', async () => {
    const missingFirst = await request('/matches', { method: 'POST', body: { tournamentId } })
    assert.equal(missingFirst.status, 400)
    assert.match(missingFirst.payload.message, /Team-1/)

    const missingSecond = await request('/matches', {
      method: 'POST',
      body: { tournamentId, teamA: String(teamOne._id) },
    })
    assert.equal(missingSecond.status, 400)
    assert.match(missingSecond.payload.message, /Team-2/)
  })

  test('adds the pair to private, public and live scoreboards', async () => {
    const boards = [
      (await get(`/matches/${match.id}/scoreboard`)).scoreboard,
      (await get(`/public/matches/${match.id}/scoreboard`)).scoreboard,
      (await get('/matches/live')).items.find((item) => item.match.id === match.id),
    ]
    for (const board of boards) {
      assert.equal(board.teamA.pairName, PAIR_ONE)
      assert.equal(board.teamB.pairName, PAIR_TWO)
      assert.equal(board.match.winnerTeamId, String(teamOne._id))
    }
  })

  test('adds pairs to the dashboard, including the winner', async () => {
    const summary = await get('/dashboard/summary')
    assert.equal(summary.recentResults[0].winnerPairName, PAIR_ONE)
    assert.equal(summary.recentResults[0].winnerName, 'Custom Falcons')
    assert.equal(summary.recentResults[0].teamB.pairName, PAIR_TWO)
    assert.equal(summary.upcomingMatches[0].teamA.pairName, PAIR_TWO)
    assert.deepEqual(summary.teams.recent.map((team) => team.pairName).sort(), [PAIR_ONE, PAIR_TWO])
    assert.deepEqual(summary.teams.performance.map((team) => team.pairName).sort(), [PAIR_ONE, PAIR_TWO])
  })

  test('adds pairs to standings without changing the results or their order', async () => {
    const { standings } = await get(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(
      standings.map((row) => [row.position, row.pairName, row.teamName, row.tournamentPoints, row.setsWon, row.extra]),
      [
        [1, PAIR_ONE, 'Custom Falcons', 3, 3, 45],
        [2, PAIR_TWO, 'Custom Hawks', 0, 0, -45],
      ],
    )
  })

  test('keeps a full tie unresolved instead of ranking by team name', async () => {
    const tiedId = await createTournament('Tied Open')
    await createTeam('Zebra', ['Aaron', 'Abel'], tiedId)
    await createTeam('Alpha', ['Yusuf', 'Zahid'], tiedId)
    const { standings } = await get(`/tournaments/${tiedId}/standings`)
    assert.equal(standings.length, 2)
    assert.deepEqual(
      standings.map((row) => row.pairName).sort(),
      ['Aaron & Abel', 'Yusuf & Zahid'],
    )
    assert.deepEqual(
      standings.map((row) => [row.position, row.rankingTied, row.requiresAdminReview, row.tournamentPoints, row.extra]),
      [
        [1, true, true, 0, 0],
        [1, true, true, 0, 0],
      ],
    )
  })

  test('adds pairs to qualification and public match history', async () => {
    const qualification = await get(`/tournaments/${tournamentId}/qualification`)
    assert.deepEqual(qualification.standings.map((row) => row.pairName), [PAIR_ONE, PAIR_TWO])

    const history = await get(`/tournaments/${tournamentId}/teams/${teamOne._id}/matches`)
    assert.equal(history.matches[0].opponent.pairName, PAIR_TWO)

    const eliminated = await request(`/tournaments/${tournamentId}/teams/${teamTwo._id}/qualification`, {
      method: 'POST',
      body: { status: 'eliminated' },
    })
    assert.equal(eliminated.payload.event.pairName, PAIR_TWO)
    const events = await get(`/tournaments/${tournamentId}/qualification/history`)
    assert.equal(events.items[0].pairName, PAIR_TWO)

    const { player } = await get(`/public/players/${teamOne.players[0]}`)
    assert.ok(player.matchHistory.length > 0)
    assert.ok(player.matchHistory.every((item) => item.opponentPairName === PAIR_TWO))
  })

  test('adds pairs and winners to every report', async () => {
    const schedule = (await get(`/reports/matches?tournamentId=${tournamentId}&teamId=${teamOne._id}`)).report
    assert.equal(schedule.team.pairName, PAIR_ONE)
    assert.equal(schedule.rows[0].teamAPairName, PAIR_ONE)
    assert.equal(schedule.rows[0].teamBPairName, PAIR_TWO)
    assert.equal(schedule.rows[0].winnerPairName, PAIR_ONE)
    assert.equal(schedule.rows[1].winnerPairName, '')

    const detailed = (await get(`/reports/matches/detailed?tournamentId=${tournamentId}`)).report
    assert.equal(detailed.rows[0].team1Players, PAIR_ONE)
    assert.equal(detailed.rows[0].winnerPairName, PAIR_ONE)

    const team = (await get(`/reports/teams?tournamentId=${tournamentId}&teamId=${teamTwo._id}`)).report
    assert.equal(team.team.pairName, PAIR_TWO)
    assert.equal(team.history[0].opponentPairName, PAIR_ONE)
    assert.equal(team.history[0].winnerPairName, PAIR_ONE)

    const options = await get(`/reports/team-options?tournamentId=${tournamentId}`)
    assert.deepEqual(options.items.map((item) => item.pairName), [PAIR_ONE, PAIR_TWO])
  })

  test('prints player pairs and no custom team name in every PDF', async () => {
    for (const path of [
      `/reports/matches/pdf?tournamentId=${tournamentId}&teamId=${teamOne._id}`,
      `/reports/matches/detailed/pdf?tournamentId=${tournamentId}&teamId=${teamOne._id}`,
      `/reports/teams/pdf?tournamentId=${tournamentId}&teamId=${teamOne._id}`,
    ]) {
      const pdf = await request(path, { raw: true })
      assert.ok(pdf.includes(`Team: ${PAIR_ONE}`), path)
      assert.doesNotMatch(pdf, /Custom|Falcons|Hawks|Team A|Team B/, path)
      if (path.startsWith('/reports/matches')) {
        assert.match(pdf, /Team-1/)
        assert.match(pdf, /Team-2/)
      }
    }
  })

  test('refuses a report filter for a team from another tournament without naming its players', async () => {
    const otherId = await createTournament('Other Open')
    const foreign = await createTeam('Foreign Custom', ['Hidden One', 'Hidden Two'], otherId)
    for (const path of ['/reports/matches', '/reports/matches/detailed']) {
      const result = await request(`${path}?tournamentId=${tournamentId}&teamId=${foreign._id}`)
      assert.equal(result.status, 400)
      assert.doesNotMatch(JSON.stringify(result.payload), /Hidden|Foreign Custom/)
    }
  })

  test('leaves stored teams, results and score events unchanged and survives a missing player', async () => {
    const snapshot = async () => ({
      teams: await models.Team.find({ tournamentId }).select('name players').sort({ name: 1 }).lean(),
      match: await models.Match.findById(match.id).select('teamA teamB winnerTeamId teamATotalPoints teamBTotalPoints').lean(),
      games: await models.Game.find({ matchId: match.id }).select('teamAScore teamBScore winnerTeamId status').sort({ gameNumber: 1 }).lean(),
      events: await models.ScoreEvent.countDocuments({ matchId: match.id }),
    })
    const original = await snapshot()
    assert.deepEqual(original.teams.map((team) => team.name), ['Custom Falcons', 'Custom Hawks'])
    assert.equal(String(original.match.winnerTeamId), String(teamOne._id))
    assert.equal(original.events, 30)

    await models.Player.deleteOne({ _id: teamTwo.players[1] })
    const fallback = 'Hridoy Hasan & Player unavailable'

    assert.equal((await get(`/matches/${match.id}`)).match.teamB.pairName, fallback)
    assert.equal((await get(`/matches/${match.id}/scoreboard`)).scoreboard.teamB.pairName, fallback)
    assert.equal((await get('/dashboard/summary')).recentResults[0].teamB.pairName, fallback)
    assert.equal((await get(`/tournaments/${tournamentId}/standings`)).standings[1].pairName, fallback)
    assert.equal((await get(`/tournaments/${tournamentId}/qualification`)).standings[1].pairName, fallback)
    assert.equal((await get(`/reports/matches?tournamentId=${tournamentId}`)).report.rows[0].teamBPairName, fallback)
    assert.equal((await get(`/reports/matches/detailed?tournamentId=${tournamentId}`)).report.rows[0].team2Players, fallback)
    await request(`/reports/matches/pdf?tournamentId=${tournamentId}`, { raw: true })

    assert.deepEqual(await snapshot(), original)
  })
})
