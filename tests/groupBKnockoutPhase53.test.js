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

describe('phase 5.3 Group B knockout bracket', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groupB
  let teamsBySlot = {}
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
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `P53-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  async function completeLeagueMatch({ tournament, groupId, subGroupId, teamA, teamB, winner, matchNumber, scores = [15, 8] }) {
    const match = await models.Match.create({
      tournamentId: tournament,
      matchNumber,
      teamA: teamA.id,
      teamB: teamB.id,
      groupId,
      subGroupId,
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

  function fixture(payload, fixtureKey) {
    return payload.fixtures.find((item) => item.fixtureKey === fixtureKey)
  }

  async function configureGroupB(id) {
    const created = await expectOk(
      `/tournaments/${id}/groups`,
      { method: 'POST', body: { name: 'Group B', hasSubGroups: true } },
      201,
    )
    const group = created.groups.find((item) => item.name === 'Group B')
    let latest = created
    for (const name of ['A', 'B', 'C', 'D']) {
      latest = await expectOk(
        `/tournaments/${id}/groups/${group.id}/sub-groups`,
        { method: 'POST', body: { name } },
        201,
      )
    }
    return latest.groups.find((item) => item.name === 'Group B')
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
      const email = `phase53-${key}@example.com`
      await models.User.create({ name: `Phase 53 ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 53 Open', tournamentDate: '2027-01-12', venue: 'Main Hall' } },
      201,
    )
    tournamentId = created.tournament.id
    createdBy = (await models.User.findOne({ email: 'phase53-admin@example.com' }))._id
    groupB = await configureGroupB(tournamentId)

    for (const subGroup of groupB.subGroups) {
      const registrationTeams = []
      for (const rank of ['One', 'Two', 'Three']) {
        registrationTeams.push({
          ...(await newPair(`${subGroup.name}-${rank}`)),
          groupId: groupB.id,
          subGroupId: subGroup.id,
        })
      }
      const registered = await expectOk(
        '/teams/register',
        { method: 'POST', body: { tournamentId, teams: registrationTeams } },
        201,
      )
      teamsBySlot[subGroup.name] = registered.teams
    }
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

  test('refuses bracket generation while Group B qualification is incomplete', async () => {
    const blocked = await request(`/tournaments/${tournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.equal(blocked.status, 409)
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(bracket.generated, false)
    assert.equal(bracket.canGenerate, false)
  })

  test('generates the official Group B quarter-finals from eight qualified teams', async () => {
    for (const subGroup of groupB.subGroups) {
      const [one, two, three] = teamsBySlot[subGroup.name]
      const results = [
        [one, two, one],
        [one, three, one],
        [two, three, two],
      ]
      for (const [teamA, teamB, winner] of results) {
        await completeLeagueMatch({
          tournament: tournamentId,
          groupId: groupB.id,
          subGroupId: subGroup.id,
          teamA,
          teamB,
          winner,
          matchNumber: nextLeagueNumber,
        })
        nextLeagueNumber += 1
      }
    }

    const qualification = await expectOk(`/tournaments/${tournamentId}/qualification`)
    const groupBSlots = qualification.leagueQualification.slots.filter((slot) => String(slot.key).startsWith('B'))
    assert.equal(groupBSlots.length, 4)
    assert.equal(groupBSlots.every((slot) => slot.ready && slot.qualifyCount === 2), true)
    assert.equal(qualification.leagueQualification.qualifiedTeams.filter((team) => String(team.groupKey).startsWith('B')).length, 8)

    const generated = await expectOk(`/tournaments/${tournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.equal(generated.generated, true)
    assert.equal(generated.fixtures.length, 7)
    assert.equal(generated.seeds.length, 8)

    const seed = (slotKey, position) => generated.seeds.find((item) => item.slotKey === slotKey && item.position === position)
    assert.equal(fixture(generated, 'qf1').match.teamA.id, seed('BA', 1).teamId)
    assert.equal(fixture(generated, 'qf1').match.teamB.id, seed('BC', 2).teamId)
    assert.equal(fixture(generated, 'qf2').match.teamA.id, seed('BA', 2).teamId)
    assert.equal(fixture(generated, 'qf2').match.teamB.id, seed('BC', 1).teamId)
    assert.equal(fixture(generated, 'qf3').match.teamA.id, seed('BB', 1).teamId)
    assert.equal(fixture(generated, 'qf3').match.teamB.id, seed('BD', 2).teamId)
    assert.equal(fixture(generated, 'qf4').match.teamA.id, seed('BB', 2).teamId)
    assert.equal(fixture(generated, 'qf4').match.teamB.id, seed('BD', 1).teamId)
    assert.equal(fixture(generated, 'sf1').match.teamAPlaceholder, 'Winner QF1')
    assert.equal(fixture(generated, 'sf1').match.teamBPlaceholder, 'Winner QF4')
    assert.equal(fixture(generated, 'sf2').match.teamAPlaceholder, 'Winner QF2')
    assert.equal(fixture(generated, 'sf2').match.teamBPlaceholder, 'Winner QF3')
    assert.equal(fixture(generated, 'final').match.teamAPlaceholder, 'Winner SF1')
    assert.equal(fixture(generated, 'final').match.teamBPlaceholder, 'Winner SF2')
    assert.equal(fixture(generated, 'qf1').match.matchDate, null)
    assert.equal(fixture(generated, 'qf1').match.durationMinutes, null)
    assert.equal(new Set(generated.fixtures.map((item) => item.match.matchNumber)).size, 7)
    leagueSnapshot = await expectOk(`/tournaments/${tournamentId}/standings`)
  })

  test('does not create duplicate fixtures when generation is repeated', async () => {
    const first = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const second = await expectOk(`/tournaments/${tournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.deepEqual(
      second.fixtures.map((item) => item.match.id),
      first.fixtures.map((item) => item.match.id),
    )
    assert.equal(await models.Match.countDocuments({ tournamentId, bracketKey: 'group-b' }), 7)
  })

  test('progresses quarter-final winners into the semi-finals', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    for (const key of ['qf1', 'qf2', 'qf3', 'qf4']) {
      const match = fixture(bracket, key).match
      await models.Match.updateOne(
        { _id: match.id },
        { status: 'completed', winnerTeamId: match.teamA.id, startedAt: new Date(), completedAt: new Date() },
      )
    }

    const afterQuarters = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(afterQuarters, 'sf1').match.teamA.id, fixture(bracket, 'qf1').match.teamA.id)
    assert.equal(fixture(afterQuarters, 'sf1').match.teamB.id, fixture(bracket, 'qf4').match.teamA.id)
    assert.equal(fixture(afterQuarters, 'sf2').match.teamA.id, fixture(bracket, 'qf2').match.teamA.id)
    assert.equal(fixture(afterQuarters, 'sf2').match.teamB.id, fixture(bracket, 'qf3').match.teamA.id)
    assert.equal(fixture(afterQuarters, 'final').match.teamA, null)
    assert.equal(fixture(afterQuarters, 'final').match.teamB, null)
  })

  test('updates downstream participants when a completed source result is corrected', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const qf1 = fixture(bracket, 'qf1').match
    await models.Match.updateOne({ _id: qf1.id }, { winnerTeamId: qf1.teamB.id })

    const corrected = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(corrected, 'sf1').match.teamA.id, qf1.teamB.id)
  })

  test('progresses semi-final winners into the Group B Final', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    await models.Match.updateOne(
      { _id: fixture(bracket, 'sf1').match.id },
      {
        status: 'completed',
        winnerTeamId: fixture(bracket, 'sf1').match.teamA.id,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    )
    await models.Match.updateOne(
      { _id: fixture(bracket, 'sf2').match.id },
      {
        status: 'completed',
        winnerTeamId: fixture(bracket, 'sf2').match.teamB.id,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    )

    const afterSemis = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(afterSemis, 'final').match.teamA.id, fixture(bracket, 'sf1').match.teamA.id)
    assert.equal(fixture(afterSemis, 'final').match.teamB.id, fixture(bracket, 'sf2').match.teamB.id)
  })

  test('protects a started downstream match and flags the conflict', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const sf1 = fixture(bracket, 'sf1').match
    const finalMatch = fixture(bracket, 'final').match
    await models.Match.updateOne({ _id: finalMatch.id }, { status: 'live', startedAt: new Date() })
    await models.Match.updateOne({ _id: sf1.id }, { winnerTeamId: sf1.teamB.id })

    const conflicted = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const protectedMatch = fixture(conflicted, 'final').match
    assert.equal(protectedMatch.teamA.id, finalMatch.teamA.id)
    assert.equal(protectedMatch.progressionConflict, true)
    assert.match(protectedMatch.progressionConflictMessage, /already started or completed/)
  })

  test('keeps knockout results out of league standings and qualification', async () => {
    const qualificationBefore = await expectOk(`/tournaments/${tournamentId}/qualification`)
    const afterKnockout = await expectOk(`/tournaments/${tournamentId}/standings`)
    const qualificationAfter = await expectOk(`/tournaments/${tournamentId}/qualification`)

    assert.deepEqual(
      afterKnockout.leagueTables.map((table) => table.standings.map((row) => [row.teamId, row.tournamentPoints, row.extra])),
      leagueSnapshot.leagueTables.map((table) => table.standings.map((row) => [row.teamId, row.tournamentPoints, row.extra])),
    )
    assert.deepEqual(
      qualificationAfter.leagueQualification.qualifiedTeams.map((team) => team.teamId).sort(),
      qualificationBefore.leagueQualification.qualifiedTeams.map((team) => team.teamId).sort(),
    )
  })

  test('keeps scorekeepers, viewers, and unassigned admins from generating the bracket', async () => {
    const scorekeeper = await request(`/tournaments/${tournamentId}/knockout/group-b/generate`, {
      method: 'POST',
      as: 'scorekeeper',
    })
    const viewer = await request(`/tournaments/${tournamentId}/knockout/group-b/generate`, {
      method: 'POST',
      as: 'viewer',
    })
    const otherAdmin = await request(`/tournaments/${tournamentId}/knockout/group-b/generate`, {
      method: 'POST',
      as: 'other',
    })
    assert.equal(scorekeeper.status, 403)
    assert.equal(viewer.status, 403)
    assert.equal(otherAdmin.status, 403)
  })

  test('refuses generation when a Group B qualification tie is unresolved', async () => {
    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 53 Tie', tournamentDate: '2027-01-13', venue: 'Main Hall' } },
      201,
    )
    const tieTournamentId = created.tournament.id
    const tieGroup = await configureGroupB(tieTournamentId)
    let matchNumber = 1

    for (const subGroup of tieGroup.subGroups) {
      const registrationTeams = []
      for (const rank of ['One', 'Two', 'Three']) {
        registrationTeams.push({
          ...(await newPair(`Tie-${subGroup.name}-${rank}`)),
          groupId: tieGroup.id,
          subGroupId: subGroup.id,
        })
      }
      const registered = await expectOk(
        '/teams/register',
        { method: 'POST', body: { tournamentId: tieTournamentId, teams: registrationTeams } },
        201,
      )
      const [one, two, three] = registered.teams
      const results =
        subGroup.name === 'A'
          ? [
              [one, two, one],
              [two, three, two],
              [three, one, three],
            ]
          : [
              [one, two, one],
              [one, three, one],
              [two, three, two],
            ]
      for (const [teamA, teamB, winner] of results) {
        await completeLeagueMatch({
          tournament: tieTournamentId,
          groupId: tieGroup.id,
          subGroupId: subGroup.id,
          teamA,
          teamB,
          winner,
          matchNumber,
        })
        matchNumber += 1
      }
    }

    const qualification = await expectOk(`/tournaments/${tieTournamentId}/qualification`)
    const slotA = qualification.leagueQualification.slots.find((slot) => slot.key === 'BA')
    assert.equal(slotA.ready, false)
    assert.ok(slotA.tie)

    const blocked = await request(`/tournaments/${tieTournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.equal(blocked.status, 409)
    const bracket = await expectOk(`/tournaments/${tieTournamentId}/knockout/group-b`)
    assert.equal(bracket.generated, false)
  })
})
