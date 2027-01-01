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

describe('phase 5.4 automatic knockout progression', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groupA
  let groupB
  let createdBy
  let courtId
  let playerCount = 0
  let nextLeagueNumber = 1
  let leagueSnapshot
  let groupATeams = []
  let teamsBySlot = {}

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
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `P54-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  async function completeLeagueMatch({ groupId, subGroupId, teamA, teamB, winner, matchNumber }) {
    const match = await models.Match.create({
      tournamentId,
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
    for (const gameNumber of [1, 2]) {
      await models.Game.create({
        matchId: match._id,
        gameNumber,
        status: 'completed',
        teamAScore: String(winner.id) === String(teamA.id) ? 15 : 8,
        teamBScore: String(winner.id) === String(teamA.id) ? 8 : 15,
        winnerTeamId: winner.id,
      })
    }
    return match
  }

  function fixture(payload, fixtureKey) {
    return payload.fixtures.find((item) => item.fixtureKey === fixtureKey)
  }

  async function teamPlayers(teamId) {
    const team = await models.Team.findById(teamId)
    return { id: String(team._id), players: team.players.map((player) => String(player)) }
  }

  async function scheduleMatch(match, startTime, durationMinutes = 40) {
    return expectOk(`/matches/${match.id}`, {
      method: 'PATCH',
      body: {
        matchDate: '2027-01-14',
        startTime,
        durationMinutes,
        courtId,
      },
    })
  }

  async function scoreStraightWin(match, winnerTeamId, as = 'admin') {
    const winner = await teamPlayers(winnerTeamId)
    await expectOk(`/matches/${match.id}/scoring/start`, { method: 'POST', as })
    for (let setNumber = 1; setNumber <= 2; setNumber += 1) {
      if (setNumber === 2) {
        await expectOk(`/matches/${match.id}/scoring/next-game`, { method: 'POST', as })
      }
      for (let point = 0; point < 15; point += 1) {
        await expectOk(`/matches/${match.id}/scoring/points`, {
          method: 'POST',
          as,
          body: { teamId: winner.id, playerId: winner.players[0] },
        })
      }
    }
  }

  async function configureGroupB() {
    const created = await expectOk(
      `/tournaments/${tournamentId}/groups`,
      { method: 'POST', body: { name: 'Group B', hasSubGroups: true } },
      201,
    )
    const group = created.groups.find((item) => item.name === 'Group B')
    let latest = created
    for (const name of ['A', 'B', 'C', 'D']) {
      latest = await expectOk(
        `/tournaments/${tournamentId}/groups/${group.id}/sub-groups`,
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
      const email = `phase54-${key}@example.com`
      await models.User.create({ name: `Phase 54 ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 54 Open', tournamentDate: '2027-01-14', venue: 'Main Hall' } },
      201,
    )
    tournamentId = created.tournament.id
    createdBy = (await models.User.findOne({ email: 'phase54-admin@example.com' }))._id

    const groups = await expectOk(`/tournaments/${tournamentId}/groups`, { method: 'POST', body: { name: 'Group A' } }, 201)
    groupA = groups.groups[0]
    const registrationA = []
    for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) {
      registrationA.push({ ...(await newPair(name)), groupId: groupA.id })
    }
    groupATeams = (
      await expectOk('/teams/register', { method: 'POST', body: { tournamentId, teams: registrationA } }, 201)
    ).teams

    groupB = await configureGroupB()
    for (const subGroup of groupB.subGroups) {
      const registrationB = []
      for (const rank of ['One', 'Two', 'Three']) {
        registrationB.push({
          ...(await newPair(`${subGroup.name}-${rank}`)),
          groupId: groupB.id,
          subGroupId: subGroup.id,
        })
      }
      teamsBySlot[subGroup.name] = (
        await expectOk('/teams/register', { method: 'POST', body: { tournamentId, teams: registrationB } }, 201)
      ).teams
    }

    const court = await expectOk('/courts', { method: 'POST', body: { name: 'Court 54', code: 'C54' } }, 201)
    courtId = court.court.id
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

  test('generates both brackets after league qualification', async () => {
    const [alpha, bravo, charlie, delta] = groupATeams
    for (const [teamA, teamB, winner] of [
      [alpha, bravo, alpha],
      [alpha, charlie, alpha],
      [alpha, delta, alpha],
      [bravo, charlie, bravo],
      [bravo, delta, bravo],
      [charlie, delta, charlie],
    ]) {
      await completeLeagueMatch({ groupId: groupA.id, teamA, teamB, winner, matchNumber: nextLeagueNumber })
      nextLeagueNumber += 1
    }

    for (const subGroup of groupB.subGroups) {
      const [one, two, three] = teamsBySlot[subGroup.name]
      for (const [teamA, teamB, winner] of [
        [one, two, one],
        [one, three, one],
        [two, three, two],
      ]) {
        await completeLeagueMatch({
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

    const groupABracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST' })
    const groupBBracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.equal(groupABracket.generated, true)
    assert.equal(groupBBracket.generated, true)
    assert.equal(fixture(groupABracket, 'qualifier-2').match.teamAPlaceholder, 'Loser Qualifier 1')
    assert.equal(fixture(groupABracket, 'final').match.teamAPlaceholder, 'Winner Qualifier 1')
    assert.equal(fixture(groupBBracket, 'sf1').match.teamAPlaceholder, 'Winner QF1')
    assert.equal(fixture(groupBBracket, 'final').match.teamBPlaceholder, 'Winner SF2')
    leagueSnapshot = await expectOk(`/tournaments/${tournamentId}/standings`)
  })

  test('keeps unresolved placeholders and rejects manual knockout participant entry', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier2 = fixture(bracket, 'qualifier-2').match
    assert.equal(qualifier2.teamA, null)
    assert.equal(qualifier2.teamB, null)

    const blocked = await request(`/matches/${qualifier2.id}`, {
      method: 'PATCH',
      body: { teamA: groupATeams[0].id, teamAPlaceholder: '' },
    })
    assert.equal(blocked.status, 409)
    assert.match(blocked.payload.message, /resolved automatically/)
  })

  test('flags stored invalid feeder relationships without overwriting participants', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const sf1 = fixture(bracket, 'sf1').match
    await models.Match.updateOne({ _id: sf1.id }, { 'teamASource.fixtureKey': 'missing' })

    const conflicted = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(conflicted, 'sf1').match.progressionConflict, true)
    assert.match(fixture(conflicted, 'sf1').match.progressionConflictMessage, /Invalid feeder/)
    assert.equal(fixture(conflicted, 'sf1').match.teamA, null)

    await models.Match.updateOne({ _id: sf1.id }, { 'teamASource.fixtureKey': 'qf1', progressionConflict: false, progressionConflictMessage: '' })
  })

  test('progresses every Group A winner and loser relationship and stays idempotent', async () => {
    const generated = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier1 = fixture(generated, 'qualifier-1').match
    const eliminator = fixture(generated, 'eliminator').match
    const qualifier2 = fixture(generated, 'qualifier-2').match

    await scheduleMatch(qualifier2, '11:00', 50)
    await scheduleMatch(qualifier1, '09:00', 45)
    await scheduleMatch(eliminator, '10:00', 45)

    await scoreStraightWin(qualifier1, qualifier1.teamA.id)
    await scoreStraightWin(eliminator, eliminator.teamB.id)

    const afterOpeners = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const progressedQualifier2 = fixture(afterOpeners, 'qualifier-2').match
    const progressedFinal = fixture(afterOpeners, 'final').match
    assert.equal(progressedQualifier2.teamA.id, qualifier1.teamB.id)
    assert.equal(progressedQualifier2.teamB.id, eliminator.teamB.id)
    assert.equal(progressedFinal.teamA.id, qualifier1.teamA.id)
    assert.equal(progressedFinal.teamB, null)
    assert.equal(progressedFinal.teamBPlaceholder, 'Winner Qualifier 2')
    assert.equal(progressedQualifier2.matchDate, '2027-01-14')
    assert.equal(progressedQualifier2.startTime, '11:00')
    assert.equal(progressedQualifier2.durationMinutes, 50)
    assert.equal(progressedQualifier2.courtId, courtId)
    assert.equal(progressedQualifier2.matchNumber, qualifier2.matchNumber)

    await scheduleMatch(progressedQualifier2, '11:00', 50)
    await scoreStraightWin(progressedQualifier2, progressedQualifier2.teamB.id)

    const afterQualifier2 = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(afterQualifier2, 'final').match.teamA.id, qualifier1.teamA.id)
    assert.equal(fixture(afterQualifier2, 'final').match.teamB.id, progressedQualifier2.teamB.id)

    const first = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const second = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.deepEqual(
      second.fixtures.map((item) => [item.match.id, item.match.teamA?.id || null, item.match.teamB?.id || null]),
      first.fixtures.map((item) => [item.match.id, item.match.teamA?.id || null, item.match.teamB?.id || null]),
    )
    assert.equal(await models.Match.countDocuments({ tournamentId, bracketKey: 'group-a' }), 4)

    const scheduled = await expectOk(`/matches?tournamentId=${tournamentId}&stage=knockout&limit=50`)
    const scheduledQualifier2 = scheduled.items.find((item) => item.fixtureKey === 'qualifier-2')
    assert.equal(scheduledQualifier2.teamA.id, qualifier1.teamB.id)
    assert.equal(scheduledQualifier2.matchDate, '2027-01-14')
    assert.equal(scheduledQualifier2.startTime, '11:00')
    assert.equal(scheduledQualifier2.durationMinutes, 50)

    const schedule = await expectOk(`/matches/schedule?tournamentId=${tournamentId}`)
    const scheduleFinal = schedule.items.find((item) => item.fixtureKey === 'final')
    assert.equal(scheduleFinal.teamA.id, qualifier1.teamA.id)
    assert.equal(scheduleFinal.teamB.id, progressedQualifier2.teamB.id)
  })

  test('recalculates Group A participants after result undo and correction', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier2 = fixture(bracket, 'qualifier-2').match
    const finalMatch = fixture(bracket, 'final').match

    const undone = await expectOk(`/matches/${qualifier2.id}/scoring/undo`, { method: 'POST' })
    assert.equal(undone.scoreboard.match.status, 'live')

    const afterUndo = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(afterUndo, 'qualifier-2').match.status, 'live')
    assert.equal(fixture(afterUndo, 'final').match.teamB, null)
    assert.equal(fixture(afterUndo, 'final').match.teamBPlaceholder, 'Winner Qualifier 2')
    assert.equal(fixture(afterUndo, 'final').match.id, finalMatch.id)

    const history = await models.ScoreEvent.countDocuments({ matchId: qualifier2.id })
    assert.ok(history > 0)

    const winner = await teamPlayers(qualifier2.teamB.id)
    await expectOk(`/matches/${qualifier2.id}/scoring/points`, {
      method: 'POST',
      body: { teamId: winner.id, playerId: winner.players[0] },
    })
    const restored = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(restored, 'final').match.teamB.id, qualifier2.teamB.id)

    const scorekeeperUndo = await request(`/matches/${qualifier2.id}/scoring/undo`, { method: 'POST', as: 'scorekeeper' })
    assert.equal(scorekeeperUndo.status, 403)
    const viewerCorrect = await request(`/matches/${qualifier2.id}/scoring/correct`, {
      method: 'POST',
      as: 'viewer',
      body: { correctionReason: 'Unauthorized correction', teamId: qualifier2.teamA.id, playerId: (await teamPlayers(qualifier2.teamA.id)).players[0] },
    })
    assert.equal(viewerCorrect.status, 403)

    const lastEvent = await models.ScoreEvent.findOne({ matchId: qualifier2.id, eventType: 'point' }).sort({ recordedAt: -1, _id: -1 })
    const opponent = await teamPlayers(qualifier2.teamA.id)
    const corrected = await expectOk(`/matches/${qualifier2.id}/scoring/correct`, {
      method: 'POST',
      body: {
        eventId: String(lastEvent._id),
        teamId: opponent.id,
        playerId: opponent.players[0],
        correctionReason: 'Last point awarded to the wrong pair',
      },
    })
    assert.equal(corrected.scoreboard.match.status, 'live')
    const afterCorrection = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(afterCorrection, 'final').match.teamB, null)
    assert.equal(fixture(afterCorrection, 'final').match.teamBPlaceholder, 'Winner Qualifier 2')
    assert.ok(await models.ScoreEvent.findOne({ matchId: qualifier2.id, eventType: 'correction' }))

    await expectOk(`/matches/${qualifier2.id}/scoring/points`, {
      method: 'POST',
      body: { teamId: winner.id, playerId: winner.players[0] },
    })
  })

  test('updates a scheduled downstream Group A match and blocks live or completed overwrites', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier1 = fixture(bracket, 'qualifier-1').match
    const finalMatch = fixture(bracket, 'final').match

    await models.Match.updateOne({ _id: qualifier1.id }, { winnerTeamId: qualifier1.teamB.id })
    const scheduledSafe = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(scheduledSafe, 'final').match.teamA.id, qualifier1.teamB.id)
    assert.equal(fixture(scheduledSafe, 'qualifier-2').match.teamA.id, qualifier1.teamB.id)
    assert.equal(fixture(scheduledSafe, 'qualifier-2').match.progressionConflict, true)

    await models.Match.updateOne({ _id: finalMatch.id }, { status: 'live', startedAt: new Date() })
    await models.Match.updateOne({ _id: qualifier1.id }, { winnerTeamId: qualifier1.teamA.id })
    const liveBlocked = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(liveBlocked, 'final').match.teamA.id, qualifier1.teamB.id)
    assert.equal(fixture(liveBlocked, 'final').match.progressionConflict, true)

    const liveResolve = await request(
      `/tournaments/${tournamentId}/knockout/group-a/matches/${finalMatch.id}/resolve-conflict`,
      { method: 'POST' },
    )
    assert.equal(liveResolve.status, 409)

    await models.Match.updateOne(
      { _id: finalMatch.id },
      { status: 'completed', startedAt: new Date(), completedAt: new Date(), winnerTeamId: qualifier1.teamB.id },
    )
    const completedBlocked = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(completedBlocked, 'final').match.teamA.id, qualifier1.teamB.id)
    assert.equal(fixture(completedBlocked, 'final').match.progressionConflict, true)
    assert.equal(fixture(completedBlocked, 'final').match.status, 'completed')

    const completedResolve = await request(
      `/tournaments/${tournamentId}/knockout/group-a/matches/${finalMatch.id}/resolve-conflict`,
      { method: 'POST' },
    )
    assert.equal(completedResolve.status, 409)

    const scorekeeperResolve = await request(
      `/tournaments/${tournamentId}/knockout/group-a/matches/${finalMatch.id}/resolve-conflict`,
      { method: 'POST', as: 'scorekeeper' },
    )
    const otherAdminResolve = await request(
      `/tournaments/${tournamentId}/knockout/group-a/matches/${finalMatch.id}/resolve-conflict`,
      { method: 'POST', as: 'other' },
    )
    assert.equal(scorekeeperResolve.status, 403)
    assert.equal(otherAdminResolve.status, 403)
  })

  test('progresses every Group B relationship from quarter-finals through the final', async () => {
    const generated = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const qfWinners = {}
    for (const [index, key] of ['qf1', 'qf2', 'qf3', 'qf4'].entries()) {
      const match = fixture(generated, key).match
      await scheduleMatch(match, `${12 + index}:00`, 40)
      await scoreStraightWin(match, match.teamA.id)
      qfWinners[key] = match.teamA.id
    }

    const afterQuarters = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(afterQuarters, 'sf1').match.teamA.id, qfWinners.qf1)
    assert.equal(fixture(afterQuarters, 'sf1').match.teamB.id, qfWinners.qf4)
    assert.equal(fixture(afterQuarters, 'sf2').match.teamA.id, qfWinners.qf2)
    assert.equal(fixture(afterQuarters, 'sf2').match.teamB.id, qfWinners.qf3)
    assert.equal(fixture(afterQuarters, 'final').match.teamA, null)
    assert.equal(fixture(afterQuarters, 'final').match.teamB, null)

    const sf1 = fixture(afterQuarters, 'sf1').match
    const sf2 = fixture(afterQuarters, 'sf2').match
    await scheduleMatch(sf1, '16:00', 45)
    await scheduleMatch(sf2, '17:00', 45)
    await scoreStraightWin(sf1, sf1.teamA.id)
    await scoreStraightWin(sf2, sf2.teamB.id)

    const afterSemis = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(afterSemis, 'final').match.teamA.id, sf1.teamA.id)
    assert.equal(fixture(afterSemis, 'final').match.teamB.id, sf2.teamB.id)

    const first = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const second = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.deepEqual(
      second.fixtures.map((item) => [item.match.id, item.match.teamA?.id || null, item.match.teamB?.id || null]),
      first.fixtures.map((item) => [item.match.id, item.match.teamA?.id || null, item.match.teamB?.id || null]),
    )
    assert.equal(await models.Match.countDocuments({ tournamentId, bracketKey: 'group-b' }), 7)
  })

  test('protects a live Group B downstream match and keeps knockout results out of league standings', async () => {
    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const sf1 = fixture(bracket, 'sf1').match
    const finalMatch = fixture(bracket, 'final').match
    await models.Match.updateOne({ _id: finalMatch.id }, { status: 'live', startedAt: new Date() })
    await models.Match.updateOne({ _id: sf1.id }, { winnerTeamId: sf1.teamB.id })

    const conflicted = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(conflicted, 'final').match.teamA.id, finalMatch.teamA.id)
    assert.equal(fixture(conflicted, 'final').match.progressionConflict, true)

    const afterKnockout = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(
      afterKnockout.leagueTables.map((table) => table.standings.map((row) => [row.teamId, row.tournamentPoints, row.extra])),
      leagueSnapshot.leagueTables.map((table) => table.standings.map((row) => [row.teamId, row.tournamentPoints, row.extra])),
    )
  })
})
