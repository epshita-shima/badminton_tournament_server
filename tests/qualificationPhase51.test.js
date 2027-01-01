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

describe('phase 5.1 automatic qualification', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groupA
  let teams = []
  let incompleteMatchId
  let playerCount = 0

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
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `Q51-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  async function completeLeagueMatch({ teamA, teamB, winner, matchNumber, stage = 'league', scores = [15, 8] }) {
    const match = await models.Match.create({
      tournamentId,
      matchNumber,
      teamA: teamA.id,
      teamB: teamB.id,
      groupId: groupA.id,
      stage,
      status: 'completed',
      winnerTeamId: winner.id,
      createdBy: teams[0].createdBy,
      completedAt: new Date(),
    })
    await models.Game.create({
      matchId: match._id,
      gameNumber: 1,
      status: 'completed',
      teamAScore: String(winner.id) === String(teamA.id) ? scores[0] : scores[1],
      teamBScore: String(winner.id) === String(teamA.id) ? scores[1] : scores[0],
      winnerTeamId: winner.id,
    })
    await models.Game.create({
      matchId: match._id,
      gameNumber: 2,
      status: 'completed',
      teamAScore: String(winner.id) === String(teamA.id) ? scores[0] : scores[1],
      teamBScore: String(winner.id) === String(teamA.id) ? scores[1] : scores[0],
      winnerTeamId: winner.id,
    })
    return match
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
      ['tadmin', 'tournament_admin'],
      ['other', 'tournament_admin'],
      ['scorekeeper', 'scorekeeper'],
      ['viewer', 'viewer'],
    ]) {
      const email = `phase51-${key}@example.com`
      await models.User.create({ name: `Phase 51 ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 51 Open', tournamentDate: '2027-01-10', venue: 'Main Hall' } },
      201,
    )
    tournamentId = created.tournament.id

    const tadmin = await models.User.findOne({ email: 'phase51-tadmin@example.com' })
    tadmin.authorizedTournamentIds = [tournamentId]
    await tadmin.save()
    const tadminLogin = await request('/auth/login', {
      method: 'POST',
      body: { email: 'phase51-tadmin@example.com', password: 'password123' },
    })
    tokens.tadmin = tadminLogin.payload.accessToken

    const groups = await expectOk(`/tournaments/${tournamentId}/groups`, { method: 'POST', body: { name: 'Group A' } }, 201)
    groupA = groups.groups[0]

    const registrationTeams = []
    for (const name of ['Alpha', 'Bravo', 'Charlie']) {
      registrationTeams.push({ ...(await newPair(name)), groupId: groupA.id })
    }
    const registered = await expectOk(
      '/teams/register',
      { method: 'POST', body: { tournamentId, teams: registrationTeams } },
      201,
    )
    teams = registered.teams
    teams[0].createdBy = (await models.User.findOne({ email: 'phase51-admin@example.com' }))._id

    const unfinished = await models.Match.create({
      tournamentId,
      matchNumber: 1,
      teamA: teams[0].id,
      teamB: teams[1].id,
      groupId: groupA.id,
      stage: 'league',
      status: 'scheduled',
      createdBy: teams[0].createdBy,
    })
    incompleteMatchId = unfinished._id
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

  test('shows only configured league groups and default official counts', async () => {
    const payload = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.equal(payload.leagueQualification.slots.length, 1)
    assert.equal(payload.leagueQualification.slots[0].key, 'A')
    assert.equal(payload.leagueQualification.slots[0].qualifyCount, 4)
    assert.equal(payload.leagueQualification.slots.some((slot) => String(slot.key).startsWith('B')), false)
    assert.equal(payload.leagueQualification.slots[0].leagueComplete, false)
    assert.equal(payload.leagueQualification.qualifiedTeams.length, 0)
    assert.match(payload.leagueQualification.slots[0].message, /\b1\b|unfinished league matches/)
  })

  test('keeps scorekeepers, viewers, and unassigned admins from changing qualification rules', async () => {
    const scorekeeper = await request(`/tournaments/${tournamentId}/qualification/rules`, {
      method: 'PUT',
      as: 'scorekeeper',
      body: { rules: [{ groupId: groupA.id, qualifyCount: 2 }] },
    })
    const viewer = await request(`/tournaments/${tournamentId}/qualification/ties`, {
      method: 'POST',
      as: 'viewer',
      body: { groupId: groupA.id, teamIds: [teams[0].id], reason: 'Viewer attempt' },
    })
    const otherAdmin = await request(`/tournaments/${tournamentId}/qualification/rules`, {
      method: 'PUT',
      as: 'other',
      body: { rules: [{ groupId: groupA.id, qualifyCount: 2 }] },
    })
    assert.equal(scorekeeper.status, 403)
    assert.equal(viewer.status, 403)
    assert.equal(otherAdmin.status, 403)
  })

  test('requires a manual decision when teams are tied at the qualification boundary', async () => {
    await models.Match.deleteOne({ _id: incompleteMatchId })
    await completeLeagueMatch({
      teamA: teams[0],
      teamB: teams[1],
      winner: teams[0],
      matchNumber: 1,
      scores: [15, 10],
    })
    await completeLeagueMatch({
      teamA: teams[1],
      teamB: teams[2],
      winner: teams[1],
      matchNumber: 2,
      scores: [15, 10],
    })
    await completeLeagueMatch({
      teamA: teams[2],
      teamB: teams[0],
      winner: teams[2],
      matchNumber: 3,
      scores: [15, 10],
    })

    await expectOk(`/tournaments/${tournamentId}/qualification/rules`, {
      method: 'PUT',
      as: 'tadmin',
      body: { rules: [{ groupId: groupA.id, qualifyCount: 2 }] },
    })

    const review = await expectOk(`/tournaments/${tournamentId}/qualification`)
    const slot = review.leagueQualification.slots[0]
    const tied = slot.standings.filter((row) => row.qualificationReviewStatus === 'tie_review')
    assert.equal(slot.leagueComplete, true)
    assert.equal(tied.length, 3)
    assert.equal(slot.tie.slotsRemaining, 2)
    assert.equal(review.leagueQualification.ready, false)

    const resolved = await expectOk(`/tournaments/${tournamentId}/qualification/ties`, {
      method: 'POST',
      as: 'tadmin',
      body: {
        groupId: groupA.id,
        teamIds: [tied[0].teamId, tied[1].teamId],
        reason: 'Admin selected the qualifying pairs after reviewing the tied league table.',
      },
    })
    assert.equal(resolved.slots[0].tie, null)
    assert.equal(resolved.slots[0].ready, true)
    assert.equal(resolved.qualifiedTeams.length, 2)
  })

  test('recalculates qualification from league results and ignores knockout matches', async () => {
    const before = await expectOk(`/tournaments/${tournamentId}/qualification`)
    await completeLeagueMatch({
      teamA: teams[1],
      teamB: teams[2],
      winner: teams[2],
      matchNumber: 4,
      stage: 'knockout',
      scores: [15, 0],
    })
    const afterKnockout = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.deepEqual(
      afterKnockout.leagueQualification.qualifiedTeams.map((team) => team.teamId).sort(),
      before.leagueQualification.qualifiedTeams.map((team) => team.teamId).sort(),
    )

    const leagueMatch = await models.Match.findOne({ tournamentId, matchNumber: { $in: [1, '1'] } })
    await models.Game.updateMany({ matchId: leagueMatch._id }, { teamAScore: 15, teamBScore: 13 })
    const afterLeagueChange = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.equal(afterLeagueChange.leagueQualification.slots[0].leagueComplete, true)
    assert.notEqual(
      JSON.stringify(afterLeagueChange.leagueQualification.slots[0].standings.map((row) => [row.teamId, row.extra])),
      JSON.stringify(before.leagueQualification.slots[0].standings.map((row) => [row.teamId, row.extra])),
    )
  })
})
