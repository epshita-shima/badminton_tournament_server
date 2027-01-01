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

describe('phase 5.2 Group A knockout bracket', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groupA
  let teams = []
  let createdBy
  let playerCount = 0
  let nextLeagueNumber = 1
  let leagueSnapshot

  async function request(path, { method = 'GET', body, as = 'admin' } = {}) {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tokens[as] ? { Authorization: `Bearer ${tokens[as]}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, payload: await response.json() }
  }

  async function expectOk(path, options, status = 200) {
    const result = await request(path, options)
    assert.equal(result.status, status, `${path}: ${result.payload.message}`)
    return result.payload
  }

  async function newPair(name) {
    const players = await models.Player.create(
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `P52-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  async function completeMatch({ teamA, teamB, winner, matchNumber, stage = 'league', scores = [15, 8] }) {
    const match = await models.Match.create({
      tournamentId,
      matchNumber,
      teamA: teamA.id || teamA,
      teamB: teamB.id || teamB,
      groupId: groupA.id,
      stage,
      status: 'completed',
      winnerTeamId: winner.id || winner,
      createdBy,
      completedAt: new Date(),
      startedAt: new Date(),
    })
    await models.Game.create({
      matchId: match._id,
      gameNumber: 1,
      status: 'completed',
      teamAScore: String(winner.id || winner) === String(teamA.id || teamA) ? scores[0] : scores[1],
      teamBScore: String(winner.id || winner) === String(teamA.id || teamA) ? scores[1] : scores[0],
      winnerTeamId: winner.id || winner,
    })
    await models.Game.create({
      matchId: match._id,
      gameNumber: 2,
      status: 'completed',
      teamAScore: String(winner.id || winner) === String(teamA.id || teamA) ? scores[0] : scores[1],
      teamBScore: String(winner.id || winner) === String(teamA.id || teamA) ? scores[1] : scores[0],
      winnerTeamId: winner.id || winner,
    })
    return match
  }

  function fixture(payload, fixtureKey) {
    return payload.fixtures.find((item) => item.fixtureKey === fixtureKey)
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
      ['scorekeeper', 'scorekeeper'],
      ['viewer', 'viewer'],
      ['other', 'tournament_admin'],
    ]) {
      const email = `phase52-${key}@example.com`
      await models.User.create({ name: `Phase 52 ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 52 Open', tournamentDate: '2027-01-10', venue: 'Main Hall' } },
      201,
    )
    tournamentId = created.tournament.id
    createdBy = (await models.User.findOne({ email: 'phase52-admin@example.com' }))._id

    const groups = await expectOk(`/tournaments/${tournamentId}/groups`, { method: 'POST', body: { name: 'Group A' } }, 201)
    groupA = groups.groups[0]

    const registrationTeams = []
    for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) {
      registrationTeams.push({ ...(await newPair(name)), groupId: groupA.id })
    }
    const registered = await expectOk(
      '/teams/register',
      { method: 'POST', body: { tournamentId, teams: registrationTeams } },
      201,
    )
    teams = registered.teams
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

  test('refuses bracket generation while Group A qualification is incomplete', async () => {
    const blocked = await request(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST' })
    assert.equal(blocked.status, 409)
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(bracket.generated, false)
    assert.equal(bracket.canGenerate, false)
  })

  test('generates the four Group A fixtures from unique qualification positions', async () => {
    const [alpha, bravo, charlie, delta] = teams
    const fixtures = [
      [alpha, bravo, alpha],
      [alpha, charlie, alpha],
      [alpha, delta, alpha],
      [bravo, charlie, bravo],
      [bravo, delta, bravo],
      [charlie, delta, charlie],
    ]
    for (const [teamA, teamB, winner] of fixtures) {
      await completeMatch({ teamA, teamB, winner, matchNumber: nextLeagueNumber })
      nextLeagueNumber += 1
    }

    const qualification = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.equal(qualification.leagueQualification.slots[0].ready, true)
    assert.equal(qualification.leagueQualification.qualifiedTeams.length, 4)

    const generated = await expectOk(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST' })
    assert.equal(generated.generated, true)
    assert.equal(generated.fixtures.length, 4)

    const qualifier1 = fixture(generated, 'qualifier-1').match
    const eliminator = fixture(generated, 'eliminator').match
    const qualifier2 = fixture(generated, 'qualifier-2').match
    const final = fixture(generated, 'final').match

    assert.equal(qualifier1.teamA.id, generated.seeds[0].teamId)
    assert.equal(qualifier1.teamB.id, generated.seeds[1].teamId)
    assert.equal(eliminator.teamA.id, generated.seeds[2].teamId)
    assert.equal(eliminator.teamB.id, generated.seeds[3].teamId)
    assert.equal(qualifier2.teamA, null)
    assert.equal(qualifier2.teamB, null)
    assert.equal(qualifier2.teamAPlaceholder, 'Loser Qualifier 1')
    assert.equal(qualifier2.teamBPlaceholder, 'Winner Eliminator')
    assert.equal(final.teamAPlaceholder, 'Winner Qualifier 1')
    assert.equal(final.teamBPlaceholder, 'Winner Qualifier 2')
    assert.equal(qualifier1.stage, 'knockout')
    assert.equal(qualifier1.matchDate, null)
    assert.equal(qualifier1.startTime, '')
    assert.equal(qualifier1.courtId, null)
    assert.equal(qualifier1.durationMinutes, null)
    assert.ok(generated.seeds.every((seed) => seed.officialTeamId && seed.pairName))
    assert.equal(new Set(generated.fixtures.map((item) => item.match.matchNumber)).size, 4)
    leagueSnapshot = await expectOk(`/tournaments/${tournamentId}/standings`)
  })

  test('does not create duplicate fixtures when generation is repeated', async () => {
    const first = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const second = await expectOk(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST' })
    assert.deepEqual(
      second.fixtures.map((item) => item.match.id),
      first.fixtures.map((item) => item.match.id),
    )
    const count = await models.Match.countDocuments({ tournamentId, bracketKey: 'group-a' })
    assert.equal(count, 4)
  })

  test('progresses winners and losers after completed knockout results', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier1 = fixture(bracket, 'qualifier-1').match
    const eliminator = fixture(bracket, 'eliminator').match

    await models.Match.updateOne(
      { _id: qualifier1.id },
      { status: 'completed', winnerTeamId: qualifier1.teamA.id, startedAt: new Date(), completedAt: new Date() },
    )
    await models.Match.updateOne(
      { _id: eliminator.id },
      { status: 'completed', winnerTeamId: eliminator.teamB.id, startedAt: new Date(), completedAt: new Date() },
    )

    const progressed = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier2 = fixture(progressed, 'qualifier-2').match
    const final = fixture(progressed, 'final').match
    assert.equal(qualifier2.teamA.id, qualifier1.teamB.id)
    assert.equal(qualifier2.teamB.id, eliminator.teamB.id)
    assert.equal(final.teamA.id, qualifier1.teamA.id)
    assert.equal(final.teamB, null)
    assert.equal(final.teamBPlaceholder, 'Winner Qualifier 2')
  })

  test('updates downstream participants when a completed source result is corrected', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier1 = fixture(bracket, 'qualifier-1').match
    await models.Match.updateOne({ _id: qualifier1.id }, { winnerTeamId: qualifier1.teamB.id })

    const corrected = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier2 = fixture(corrected, 'qualifier-2').match
    const final = fixture(corrected, 'final').match
    assert.equal(qualifier2.teamA.id, qualifier1.teamA.id)
    assert.equal(final.teamA.id, qualifier1.teamB.id)
  })

  test('protects a started downstream match and flags the conflict', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier1 = fixture(bracket, 'qualifier-1').match
    const qualifier2 = fixture(bracket, 'qualifier-2').match
    await models.Match.updateOne(
      { _id: qualifier2.id },
      { status: 'live', startedAt: new Date() },
    )
    await models.Match.updateOne({ _id: qualifier1.id }, { winnerTeamId: qualifier1.teamA.id })

    const conflicted = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const protectedMatch = fixture(conflicted, 'qualifier-2').match
    assert.equal(protectedMatch.teamA.id, qualifier2.teamA.id)
    assert.equal(protectedMatch.teamB.id, qualifier2.teamB.id)
    assert.equal(protectedMatch.progressionConflict, true)
    assert.match(protectedMatch.progressionConflictMessage, /already started or completed/)

    const scorekeeper = await request(
      `/tournaments/${tournamentId}/knockout/group-a/matches/${qualifier2.id}/resolve-conflict`,
      { method: 'POST', as: 'scorekeeper' },
    )
    assert.equal(scorekeeper.status, 403)
  })

  test('keeps knockout results out of league standings and qualification', async () => {
    const qualificationBefore = await expectOk(`/tournaments/${tournamentId}/qualification`)
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier2 = fixture(bracket, 'qualifier-2').match
    await models.Match.updateOne(
      { _id: qualifier2.id },
      {
        status: 'completed',
        winnerTeamId: qualifier2.teamA.id,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    )

    const afterKnockout = await expectOk(`/tournaments/${tournamentId}/standings`)
    const qualificationAfter = await expectOk(`/tournaments/${tournamentId}/qualification`)

    assert.deepEqual(
      afterKnockout.leagueTables[0].standings.map((row) => [row.teamId, row.tournamentPoints, row.extra]),
      leagueSnapshot.leagueTables[0].standings.map((row) => [row.teamId, row.tournamentPoints, row.extra]),
    )
    assert.deepEqual(
      qualificationAfter.leagueQualification.qualifiedTeams.map((team) => team.teamId).sort(),
      qualificationBefore.leagueQualification.qualifiedTeams.map((team) => team.teamId).sort(),
    )
  })

  test('keeps scorekeepers, viewers, and unassigned admins from generating the bracket', async () => {
    const scorekeeper = await request(`/tournaments/${tournamentId}/knockout/group-a/generate`, {
      method: 'POST',
      as: 'scorekeeper',
    })
    const viewer = await request(`/tournaments/${tournamentId}/knockout/group-a/generate`, {
      method: 'POST',
      as: 'viewer',
    })
    const otherAdmin = await request(`/tournaments/${tournamentId}/knockout/group-a/generate`, {
      method: 'POST',
      as: 'other',
    })
    const otherAdminRead = await request(`/tournaments/${tournamentId}/knockout/group-a`, { as: 'other' })
    assert.equal(scorekeeper.status, 403)
    assert.equal(viewer.status, 403)
    assert.equal(otherAdmin.status, 403)
    assert.equal(otherAdminRead.status, 403)
  })

  test('refuses generation when Group A qualification has an unresolved tie', async () => {
    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 52 Tie', tournamentDate: '2027-01-11', venue: 'Main Hall' } },
      201,
    )
    const tieTournamentId = created.tournament.id
    const groups = await expectOk(`/tournaments/${tieTournamentId}/groups`, { method: 'POST', body: { name: 'Group A' } }, 201)
    const tieGroup = groups.groups[0]
    const registrationTeams = []
    for (const name of ['TieAlpha', 'TieBravo', 'TieCharlie', 'TieDelta', 'TieEcho']) {
      registrationTeams.push({ ...(await newPair(name)), groupId: tieGroup.id })
    }
    const registered = await expectOk(
      '/teams/register',
      { method: 'POST', body: { tournamentId: tieTournamentId, teams: registrationTeams } },
      201,
    )
    const [alpha, bravo, charlie, delta, echo] = registered.teams
    const results = [
      [alpha, bravo, alpha],
      [alpha, charlie, alpha],
      [alpha, delta, alpha],
      [alpha, echo, alpha],
      [bravo, charlie, bravo],
      [bravo, delta, bravo],
      [bravo, echo, bravo],
      [charlie, delta, charlie],
      [delta, echo, delta],
      [echo, charlie, echo],
    ]
    let matchNumber = 1
    for (const [teamA, teamB, winner] of results) {
      const match = await models.Match.create({
        tournamentId: tieTournamentId,
        matchNumber,
        teamA: teamA.id,
        teamB: teamB.id,
        groupId: tieGroup.id,
        stage: 'league',
        status: 'completed',
        winnerTeamId: winner.id,
        createdBy,
        completedAt: new Date(),
        startedAt: new Date(),
      })
      await models.Game.create({
        matchId: match._id,
        gameNumber: 1,
        status: 'completed',
        teamAScore: String(winner.id) === String(teamA.id) ? 15 : 8,
        teamBScore: String(winner.id) === String(teamA.id) ? 8 : 15,
        winnerTeamId: winner.id,
      })
      await models.Game.create({
        matchId: match._id,
        gameNumber: 2,
        status: 'completed',
        teamAScore: String(winner.id) === String(teamA.id) ? 15 : 8,
        teamBScore: String(winner.id) === String(teamA.id) ? 8 : 15,
        winnerTeamId: winner.id,
      })
      matchNumber += 1
    }

    const qualification = await expectOk(`/tournaments/${tieTournamentId}/qualification`)
    assert.equal(qualification.leagueQualification.slots[0].ready, false)
    assert.ok(qualification.leagueQualification.slots[0].tie)

    const blocked = await request(`/tournaments/${tieTournamentId}/knockout/group-a/generate`, { method: 'POST' })
    assert.equal(blocked.status, 409)
    const bracket = await expectOk(`/tournaments/${tieTournamentId}/knockout/group-a`)
    assert.equal(bracket.generated, false)
  })
})
