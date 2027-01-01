import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { io as createClient } from 'socket.io-client'

process.env.NODE_ENV = 'test'
process.env.JWT_ACCESS_SECRET = 'test-access-secret-value-32chars-min'
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-value-32chars-min'
process.env.JWT_ACCESS_EXPIRES_IN = '15m'
process.env.JWT_REFRESH_EXPIRES_IN = '7d'
process.env.CLIENT_ORIGIN = 'http://localhost:5174'
process.env.COOKIE_SECURE = 'false'
process.env.COOKIE_SAME_SITE = 'lax'

describe('phase 5.5 tournament operations integration', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  let closeSocketServer
  const tokens = {}
  let tournamentId
  let groupA
  let groupB
  let createdBy
  let courtId
  let playerCount = 0
  let nextLeagueNumber = 1
  let groupATeams = []
  let teamsBySlot = {}
  let leagueSnapshot
  let liveLeagueMatch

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
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `P55-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  function connect(token) {
    return createClient(baseUrl, {
      transports: ['websocket'],
      auth: token ? { token } : {},
    })
  }

  function subscribe(socket, matchId) {
    return new Promise((resolve, reject) => {
      socket.emit('match:subscribe', { matchId }, (ack) => {
        if (ack?.success) resolve(ack)
        else reject(new Error(ack?.message || 'Unable to subscribe'))
      })
    })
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
      matchDate: new Date('2027-01-10'),
      startTime: '09:00',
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
    const socketModule = await import('../src/config/socket.js')
    closeSocketServer = socketModule.closeSocketServer
    await mongoose.connect(process.env.MONGODB_URI)

    server = http.createServer(app)
    socketModule.initializeSocket(server)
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
      const email = `phase55-${key}@example.com`
      await models.User.create({ name: `Phase 55 ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const created = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Phase 55 Open', tournamentDate: '2027-01-14', venue: 'Main Hall' } },
      201,
    )
    tournamentId = created.tournament.id
    createdBy = (await models.User.findOne({ email: 'phase55-admin@example.com' }))._id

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

    const court = await expectOk('/courts', { method: 'POST', body: { name: 'Court 55', code: 'C55' } }, 201)
    courtId = court.court.id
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

  test('runs registration, official Team IDs, league results, standings, and qualification', async () => {
    assert.ok(groupATeams.every((team) => team.officialTeamId))
    assert.ok(Object.values(teamsBySlot).flat().every((team) => team.officialTeamId))

    const [alpha, bravo, charlie, delta] = groupATeams
    for (const [teamA, teamB, winner] of [
      [alpha, bravo, alpha],
      [alpha, charlie, alpha],
      [alpha, delta, alpha],
      [bravo, charlie, bravo],
      [bravo, delta, bravo],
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

    const incomplete = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.equal(incomplete.leagueQualification.ready, false)
  })

  test('creates, schedules, and live-scores a league match through the existing scoring path', async () => {
    const created = await expectOk(
      '/matches',
      {
        method: 'POST',
        body: {
          tournamentId,
          teamA: groupATeams[2].id,
          teamB: groupATeams[3].id,
          stage: 'league',
          groupId: groupA.id,
          matchDate: '2027-01-11',
          startTime: '10:00',
          matchNumber: '900',
          courtId,
          durationMinutes: 45,
        },
      },
      201,
    )
    liveLeagueMatch = created.match
    assert.equal(liveLeagueMatch.competitionLabel, 'League')

    const socket = connect(tokens.viewer)
    await new Promise((resolve, reject) => {
      socket.on('connect', resolve)
      socket.on('connect_error', reject)
    })
    await subscribe(socket, liveLeagueMatch.id)
    const scoreEvent = new Promise((resolve) => {
      socket.once('match:scoreUpdated', resolve)
    })

    await scoreStraightWin(liveLeagueMatch, groupATeams[2].id)
    await scoreEvent
    socket.close()

    const completed = await expectOk(`/matches/${liveLeagueMatch.id}`)
    assert.equal(completed.match.status, 'completed')
    assert.equal(completed.match.winnerTeamId, groupATeams[2].id)

    const standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.ok((standings.leagueTables || []).length >= 5)
    leagueSnapshot = standings

    const qualification = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.equal(qualification.leagueQualification.ready, true)
    assert.ok(qualification.leagueQualification.qualifiedTeams.length >= 12)
    assert.ok(qualification.leagueQualification.qualifiedTeams.every((team) => team.officialTeamId && team.pairName))
  })

  test('keeps generated knockout matches unscheduled until an admin assigns date, time, and court', async () => {
    const groupABracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST' })
    const groupBBracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.equal(groupABracket.generated, true)
    assert.equal(groupBBracket.generated, true)

    const duplicateA = await expectOk(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST' })
    const duplicateB = await expectOk(`/tournaments/${tournamentId}/knockout/group-b/generate`, { method: 'POST' })
    assert.equal(duplicateA.generated, true)
    assert.equal(duplicateB.generated, true)
    assert.equal(await models.Match.countDocuments({ tournamentId, bracketKey: 'group-a' }), 4)
    assert.equal(await models.Match.countDocuments({ tournamentId, bracketKey: 'group-b' }), 7)

    const schedule = await expectOk(`/matches/schedule?tournamentId=${tournamentId}`)
    const knockout = schedule.items.filter((item) => item.stage === 'knockout')
    assert.equal(knockout.length, 11)
    assert.ok(knockout.every((item) => !item.matchDate && !item.startTime && !item.courtId))
    assert.ok(schedule.items.some((item) => item.competitionLabel === 'League'))
    assert.ok(schedule.items.some((item) => item.competitionLabel === 'Group A Knockout'))
    assert.ok(schedule.items.some((item) => item.competitionLabel === 'Group B Knockout'))

    const leagueOnly = await expectOk(`/matches/schedule?tournamentId=${tournamentId}&competition=league`)
    const groupAOnly = await expectOk(`/matches/schedule?tournamentId=${tournamentId}&competition=group-a`)
    assert.ok(leagueOnly.items.every((item) => item.competition === 'league'))
    assert.ok(groupAOnly.items.every((item) => item.competition === 'group-a'))
  })

  test('returns selected-tournament dashboard counts from stored records', async () => {
    const dashboard = await expectOk(`/dashboard/summary?tournamentId=${tournamentId}`)
    const storedTeams = await models.Team.countDocuments({ tournamentId, registrationStatus: 'registered' })
    const storedMatches = await models.Match.countDocuments({
      tournamentId,
      status: { $in: ['scheduled', 'ready', 'live', 'completed'] },
    })
    assert.equal(dashboard.operations.kpis.totalTeams, storedTeams)
    assert.equal(dashboard.operations.kpis.totalMatches, storedMatches)
    assert.equal(dashboard.operations.kpis.leagueMatches + dashboard.operations.kpis.knockoutMatches, storedMatches)
    assert.ok(dashboard.operations.kpis.qualifiedTeams >= 12)
    assert.equal(dashboard.operations.knockoutSummary.groupA.generated, true)
    assert.equal(dashboard.operations.knockoutSummary.groupB.generated, true)
    assert.ok(Array.isArray(dashboard.operations.standingsOverview))
    assert.ok(Array.isArray(dashboard.operations.qualificationOverview.slots))
  })

  test('scores Group A and Group B knockout matches and keeps league standings unchanged', async () => {
    const generatedA = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const qualifier1 = fixture(generatedA, 'qualifier-1').match
    const eliminator = fixture(generatedA, 'eliminator').match
    const qualifier2 = fixture(generatedA, 'qualifier-2').match
    await scheduleMatch(qualifier1, '09:00', 45)
    await scheduleMatch(eliminator, '10:00', 45)
    await scheduleMatch(qualifier2, '11:00', 50)

    const socket = connect(tokens.viewer)
    await new Promise((resolve, reject) => {
      socket.on('connect', resolve)
      socket.on('connect_error', reject)
    })
    await subscribe(socket, qualifier1.id)
    const scoreEvent = new Promise((resolve) => {
      socket.once('match:scoreUpdated', resolve)
    })
    await expectOk(`/matches/${qualifier1.id}/scoring/start`, { method: 'POST' })
    const winner = await teamPlayers(qualifier1.teamA.id)
    await expectOk(`/matches/${qualifier1.id}/scoring/points`, {
      method: 'POST',
      body: { teamId: winner.id, playerId: winner.players[0] },
    })
    await scoreEvent
    socket.close()
    await expectOk(`/matches/${qualifier1.id}/scoring/undo`, { method: 'POST' })

    await scoreStraightWin(qualifier1, qualifier1.teamA.id)
    await scoreStraightWin(eliminator, eliminator.teamB.id)

    const afterOpeners = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const progressedQualifier2 = fixture(afterOpeners, 'qualifier-2').match
    await scheduleMatch(progressedQualifier2, '11:00', 50)
    await scoreStraightWin(progressedQualifier2, progressedQualifier2.teamB.id)
    const afterQualifier2 = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const finalA = fixture(afterQualifier2, 'final').match
    await scheduleMatch(finalA, '18:00', 45)
    await scoreStraightWin(finalA, finalA.teamA.id)

    const generatedB = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    for (const [index, key] of ['qf1', 'qf2', 'qf3', 'qf4'].entries()) {
      const match = fixture(generatedB, key).match
      await scheduleMatch(match, `${12 + index}:00`, 40)
      await scoreStraightWin(match, match.teamA.id)
    }
    const afterQuarters = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const sf1 = fixture(afterQuarters, 'sf1').match
    const sf2 = fixture(afterQuarters, 'sf2').match
    await scheduleMatch(sf1, '16:00', 45)
    await scheduleMatch(sf2, '17:00', 45)
    await scoreStraightWin(sf1, sf1.teamA.id)
    await scoreStraightWin(sf2, sf2.teamB.id)
    const afterSemis = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    const finalB = fixture(afterSemis, 'final').match
    await scheduleMatch(finalB, '19:00', 45)
    await scoreStraightWin(finalB, finalB.teamA.id)

    const completedA = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    const completedB = await expectOk(`/tournaments/${tournamentId}/knockout/group-b`)
    assert.equal(fixture(completedA, 'final').match.status, 'completed')
    assert.equal(fixture(completedB, 'final').match.status, 'completed')

    const afterKnockout = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(
      afterKnockout.leagueTables.map((table) => table.standings.map((row) => [row.teamId, row.tournamentPoints, row.extra])),
      leagueSnapshot.leagueTables.map((table) => table.standings.map((row) => [row.teamId, row.tournamentPoints, row.extra])),
    )

    const dashboard = await expectOk(`/dashboard/summary?tournamentId=${tournamentId}`)
    assert.equal(dashboard.operations.kpis.groupAFinalStatus, 'completed')
    assert.equal(dashboard.operations.kpis.groupBFinalStatus, 'completed')
  })

  test('lists completed league and knockout results with filters and excludes viewers from writes', async () => {
    const results = await expectOk(`/matches/results?tournamentId=${tournamentId}`)
    assert.ok(results.items.some((item) => item.competition === 'league'))
    assert.ok(results.items.some((item) => item.competition === 'group-a'))
    assert.ok(results.items.some((item) => item.competition === 'group-b'))
    assert.ok(results.items.every((item) => item.status === 'completed'))
    assert.ok(results.items.every((item) => item.teamA?.officialTeamId || item.teamAPlaceholder))

    const groupAResults = await expectOk(`/matches/results?tournamentId=${tournamentId}&competition=group-a`)
    assert.ok(groupAResults.items.every((item) => item.competition === 'group-a'))

    const viewerResults = await request(`/matches/results?tournamentId=${tournamentId}`, { as: 'viewer' })
    const scorekeeperQualification = await request(`/tournaments/${tournamentId}/qualification`, { as: 'scorekeeper' })
    const viewerBracket = await request(`/tournaments/${tournamentId}/knockout/group-b`, { as: 'viewer' })
    assert.equal(viewerResults.status, 200)
    assert.equal(scorekeeperQualification.status, 200)
    assert.equal(viewerBracket.status, 200)

    const viewerGenerate = await request(`/tournaments/${tournamentId}/knockout/group-a/generate`, { method: 'POST', as: 'viewer' })
    const scorekeeperRules = await request(`/tournaments/${tournamentId}/qualification/rules`, {
      method: 'PUT',
      as: 'scorekeeper',
      body: { rules: [] },
    })
    const otherDashboard = await request(`/dashboard/summary?tournamentId=${tournamentId}`, { as: 'other' })
    assert.equal(viewerGenerate.status, 403)
    assert.equal(scorekeeperRules.status, 403)
    assert.equal(otherDashboard.status, 403)
  })

  test('recalculates qualification after a league result correction and keeps report sections accurate', async () => {
    const lastEvent = await models.ScoreEvent.findOne({ matchId: liveLeagueMatch.id, eventType: 'point' }).sort({
      recordedAt: -1,
      _id: -1,
    })
    assert.ok(lastEvent)
    const opponent = await teamPlayers(groupATeams[3].id)
    const corrected = await request(`/matches/${liveLeagueMatch.id}/scoring/correct`, {
      method: 'POST',
      body: {
        eventId: String(lastEvent._id),
        teamId: opponent.id,
        playerId: opponent.players[0],
        correctionReason: 'Phase 5.5 result correction',
      },
    })
    assert.equal(corrected.status, 200)
    assert.equal(corrected.payload.scoreboard.match.status, 'live')

    const viewerCorrect = await request(`/matches/${liveLeagueMatch.id}/scoring/correct`, {
      method: 'POST',
      as: 'viewer',
      body: {
        eventId: String(lastEvent._id),
        teamId: opponent.id,
        playerId: opponent.players[0],
        correctionReason: 'Unauthorized',
      },
    })
    assert.equal(viewerCorrect.status, 403)

    const qualification = await expectOk(`/tournaments/${tournamentId}/qualification`)
    assert.equal(qualification.leagueQualification.ready, false)

    const bracket = await expectOk(`/tournaments/${tournamentId}/knockout/group-a`)
    assert.equal(fixture(bracket, 'final').match.status, 'completed')

    const report = await expectOk(`/reports/operations?tournamentId=${tournamentId}`)
    assert.ok(report.report.standings.length >= 1)
    assert.ok(report.report.qualification)
    assert.ok(Array.isArray(report.report.groupAKnockout))
    assert.ok(Array.isArray(report.report.groupBKnockout))
    assert.ok(Array.isArray(report.report.finals))
    assert.ok(report.report.schedule.length >= 1)
  })
})
