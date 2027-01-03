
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

describe('phase 3 official team ids and league tables', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groups
  let playerCount = 0

  async function request(path, { method = 'GET', body, as = 'admin' } = {}) {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(tokens[as] ? { Authorization: `Bearer ${tokens[as]}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })

    return {
      status: response.status,
      payload: await response.json(),
    }
  }

  async function expectOk(path, options, status = 200) {
    const result = await request(path, options)
    assert.equal(result.status, status, `${path}: ${result.payload.message}`)
    return result.payload
  }

  async function newPair(name) {
    const players = await models.Player.create(
      [1, 2].map((number) => ({
        name: `${name} Player ${number}`,
        employeeId: `P3-${(playerCount += 1)}`,
      })),
    )

    return {
      name,
      players: players.map((player) => ({
        playerId: String(player._id),
      })),
      leaderIndex: 0,
    }
  }

  function register(teams) {
    return {
      method: 'POST',
      body: { tournamentId, teams },
    }
  }

  async function registerIn(slot, names) {
    const teams = []

    for (const name of names) {
      teams.push({
        ...(await newPair(name)),
        ...slot,
      })
    }

    return expectOk('/teams/register', register(teams), 201)
  }

  async function scoreStraightSets(matchId, team) {
    await expectOk(`/matches/${matchId}/scoring/start`, {
      method: 'POST',
    })

    for (let setNumber = 1; setNumber <= 2; setNumber += 1) {
      if (setNumber === 2) {
        await expectOk(`/matches/${matchId}/scoring/next-game`, {
          method: 'POST',
        })
      }

      for (let point = 0; point < 15; point += 1) {
        await expectOk(`/matches/${matchId}/scoring/points`, {
          method: 'POST',
          body: {
            teamId: team.id,
            playerId: team.players[0].id,
          },
        })
      }
    }
  }

  before(async () => {
    mongoServer = await MongoMemoryReplSet.create({
      replSet: {
        count: 1,
        storageEngine: 'wiredTiger',
      },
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
      ['scorekeeper', 'scorekeeper'],
    ]) {
      const email = `phase3-${key}@example.com`

      await models.User.create({
        name: `Phase 3 ${key}`,
        email,
        passwordHash,
        role,
        isActive: true,
      })

      const login = await request('/auth/login', {
        method: 'POST',
        body: {
          email,
          password: 'password123',
        },
      })

      tokens[key] = login.payload.accessToken
    }

    const { tournament } = await expectOk(
      '/tournaments',
      {
        method: 'POST',
        body: {
          name: 'Phase 3 Open',
          tournamentDate: '2027-01-02',
          venue: 'Main Hall',
        },
      },
      201,
    )

    tournamentId = tournament.id

    await expectOk(
      `/tournaments/${tournamentId}/groups`,
      {
        method: 'POST',
        body: { name: 'Group A' },
      },
      201,
    )

    const created = await expectOk(
      `/tournaments/${tournamentId}/groups`,
      {
        method: 'POST',
        body: {
          name: 'Group B',
          hasSubGroups: true,
        },
      },
      201,
    )

    groups = created.groups

    for (const name of ['A', 'B', 'C', 'D']) {
      const updated = await expectOk(
        `/tournaments/${tournamentId}/groups/${groups[1].id}/sub-groups`,
        {
          method: 'POST',
          body: { name },
        },
        201,
      )

      groups = updated.groups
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

  test('generates official Team IDs for all five league groups', async () => {
    const groupA = groups[0]
    const groupB = groups[1]

    const registered = await registerIn(
      { groupId: groupA.id },
      ['A One', 'A Two'],
    )

    assert.deepEqual(
      registered.teams.map((team) => team.officialTeamId),
      ['A-1', 'A-2'],
    )

    for (const [index, prefix] of [
      [0, 'BA'],
      [1, 'BB'],
      [2, 'BC'],
      [3, 'BD'],
    ]) {
      const result = await registerIn(
        {
          groupId: groupB.id,
          subGroupId: groupB.subGroups[index].id,
        },
        [`${prefix} One`, `${prefix} Two`],
      )

      assert.deepEqual(
        result.teams.map((team) => team.officialTeamId),
        [`${prefix}-1`, `${prefix}-2`],
      )
    }
  })

  test('allows more than six pairs and validates group combinations', async () => {
    const groupA = groups[0]
    const groupB = groups[1]

    await registerIn(
      { groupId: groupA.id },
      ['A Three', 'A Four'],
    )

    await registerIn(
      { groupId: groupA.id },
      ['A Five', 'A Six'],
    )

    // Seventh and eighth pairs must register successfully.
    const seventh = await newPair('A Seven')
    const eighth = await newPair('A Eight')

    const unlimited = await expectOk(
      '/teams/register',
      register([
        { ...seventh, groupId: groupA.id },
        { ...eighth, groupId: groupA.id },
      ]),
      201,
    )

    assert.equal(unlimited.teams.length, 2)

    assert.deepEqual(
      unlimited.teams.map((team) => team.officialTeamId),
      ['A-7', 'A-8'],
    )

    // Group B requires a sub-group.
    const missingSubGroup = await request(
      '/teams/register',
      register([
        {
          ...(await newPair('No Sub')),
          groupId: groupB.id,
        },
        await newPair('Other'),
      ]),
    )

    assert.equal(missingSubGroup.status, 400)
    assert.match(
      missingSubGroup.payload.message,
      /Select a sub-group for Group B/,
    )

    // Group A cannot use sub-groups.
    const wrongSubGroup = await request(
      '/teams/register',
      register([
        {
          ...(await newPair('Wrong Sub')),
          groupId: groupA.id,
          subGroupId: groupB.subGroups[0].id,
        },
        await newPair('Wrong Other'),
      ]),
    )

    assert.equal(wrongSubGroup.status, 400)
    assert.match(
      wrongSubGroup.payload.message,
      /does not use sub-groups/,
    )

    // Group B only allows sub-groups A, B, C and D.
    const invalidSubGroup = await request(
      `/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups`,
      {
        method: 'POST',
        body: { name: 'E' },
      },
    )

    assert.equal(invalidSubGroup.status, 400)

    // Group A cannot enable sub-groups.
    const groupASubs = await request(
      `/tournaments/${tournamentId}/groups/${groupA.id}`,
      {
        method: 'PATCH',
        body: { hasSubGroups: true },
      },
    )

    assert.equal(groupASubs.status, 400)
  })

  test('moves a pair without reusing its previous Team ID or changing match references', async () => {
    const groupA = groups[0]
    const groupB = groups[1]

    const teams = await models.Team.find({
      tournamentId,
      officialTeamId: { $in: ['A-1', 'BA-1'] },
    })

    const teamA = teams.find(
      (team) => team.officialTeamId === 'A-1',
    )

    const teamB = teams.find(
      (team) => team.officialTeamId === 'BA-1',
    )

    const created = await expectOk(
      '/matches',
      {
        method: 'POST',
        body: {
          tournamentId,
          teamA: String(teamA._id),
          teamB: String(
            (await models.Team.findOne({ officialTeamId: 'A-2' }))._id,
          ),
          matchDate: '2027-01-03',
          startTime: '09:00',
          matchNumber: '001',
        },
      },
      201,
    )

    assert.equal(created.match.groupId, groupA.id)

    const blockedMove = await request(`/teams/${teamA._id}`, {
      method: 'PATCH',
      body: {
        groupId: groupB.id,
        subGroupId: groupB.subGroups[1].id,
      },
    })

    assert.equal(blockedMove.status, 409)

    const storedMatch = await models.Match.findById(
      created.match.id,
    ).lean()

    assert.equal(String(storedMatch.teamA), String(teamA._id))
    assert.equal(String(storedMatch.teamB), created.match.teamB.id)
    assert.equal(String(teamA._id), created.match.teamA.id)

    const spare = await models.Team.findOne({
      officialTeamId: 'BD-2',
    })

    const moved = await expectOk(`/teams/${spare._id}`, {
      method: 'PATCH',
      body: {
        groupId: groupB.id,
        subGroupId: groupB.subGroups[2].id,
      },
    })

    assert.equal(moved.team.id, String(spare._id))
    assert.equal(moved.team.officialTeamId, 'BC-3')

    const retired = await models.Tournament.findById(
      tournamentId,
    ).lean()

    assert.equal(
      retired.retiredOfficialTeamIds.includes('BD-2'),
      true,
    )

    const replacement = await registerIn(
      {
        groupId: groupB.id,
        subGroupId: groupB.subGroups[3].id,
      },
      ['BD Three', 'BD Four'],
    )

    assert.equal(replacement.teams[0].officialTeamId, 'BD-3')
    assert.equal(teamB.officialTeamId, 'BA-1')
  })

  test('returns five separate tables, zero-match pairs, and ignores knockout results', async () => {
    const before = await expectOk(
      `/tournaments/${tournamentId}/standings`,
    )

    assert.equal(before.leagueTables.length, 5)

    assert.deepEqual(
      before.leagueTables.map((table) => table.title),
      [
        'Group A Points Table',
        'Group B - Sub-Group A Points Table',
        'Group B - Sub-Group B Points Table',
        'Group B - Sub-Group C Points Table',
        'Group B - Sub-Group D Points Table',
      ],
    )

    const groupATable = before.leagueTables[0]

    // Group A now has eight registered pairs.
    assert.equal(groupATable.standings.length, 8)

    assert.equal(
      groupATable.standings.every(
        (row) => row.matchesPlayed === 0,
      ),
      true,
    )

    assert.equal(
      groupATable.standings.every(
        (row) => row.position === 1 && row.requiresAdminReview,
      ),
      true,
    )

    assert.equal(
      before.leagueTables.some((table) =>
        table.standings.some(
          (row) =>
            row.officialTeamId?.startsWith('BA-') &&
            table.key !== 'BA',
        ),
      ),
      false,
    )

    const teamA = await models.Team.findOne({
      officialTeamId: 'A-1',
    }).populate('players')

    const teamA2 = await models.Team.findOne({
      officialTeamId: 'A-2',
    })

    const leagueMatch = await models.Match.findOne({
      tournamentId,
      teamA: teamA._id,
      teamB: teamA2._id,
    })

    await scoreStraightSets(String(leagueMatch._id), {
      id: String(teamA._id),
      players: teamA.players.map((player) => ({
        id: String(player._id),
      })),
    })

    const ba = await models.Team.findOne({
      officialTeamId: 'BA-1',
    })

    const bb = await models.Team.findOne({
      officialTeamId: 'BB-1',
    })

    const knockout = await expectOk(
      '/matches',
      {
        method: 'POST',
        body: {
          tournamentId,
          teamA: String(ba._id),
          teamB: String(bb._id),
          matchDate: '2027-01-04',
          startTime: '11:00',
          matchNumber: '002',
        },
      },
      201,
    )

    assert.equal(knockout.match.groupId, null)

    const baTeam = await models.Team.findById(
      ba._id,
    ).populate('players')

    await scoreStraightSets(knockout.match.id, {
      id: String(baTeam._id),
      players: baTeam.players.map((player) => ({
        id: String(player._id),
      })),
    })

    const after = await expectOk(
      `/tournaments/${tournamentId}/standings`,
    )

    const winner = after.leagueTables[0].standings.find(
      (row) => row.officialTeamId === 'A-1',
    )

    const loser = after.leagueTables[0].standings.find(
      (row) => row.officialTeamId === 'A-2',
    )

    assert.equal(winner.tournamentPoints, 3)
    assert.equal(winner.setsWon, 3)
    assert.equal(winner.extra, 45)

    assert.equal(loser.tournamentPoints, 0)
    assert.equal(loser.extra, -45)

    const baRow = after.leagueTables[1].standings.find(
      (row) => row.officialTeamId === 'BA-1',
    )

    const bbRow = after.leagueTables[2].standings.find(
      (row) => row.officialTeamId === 'BB-1',
    )

    assert.equal(baRow.matchesPlayed, 0)
    assert.equal(bbRow.matchesPlayed, 0)

    assert.equal(
      after.standings.find(
        (row) => row.teamId === String(ba._id),
      ).matchesPlayed,
      1,
    )
  })

  test('reports legacy pairs without assigning them a guessed Team ID', async () => {
    const players = await models.Player.create([
      {
        name: 'Legacy One',
        employeeId: 'P3-LEG-1',
      },
      {
        name: 'Legacy Two',
        employeeId: 'P3-LEG-2',
      },
    ])

    const admin = await models.User.findOne({
      email: 'phase3-admin@example.com',
    })

    const legacy = await models.Team.create({
      tournamentId,
      name: 'Legacy Pair',
      players: players.map((player) => player._id),
      leaderPlayerId: players[0]._id,
      groupId: groups[0].id,
      createdBy: admin._id,
    })

    const standings = await expectOk(
      `/tournaments/${tournamentId}/standings`,
    )

    const row = standings.leagueTables[0].standings.find(
      (item) => item.teamId === String(legacy._id),
    )

    assert.equal(row.officialTeamId, null)

    assert.equal(
      standings.leagueReview.teamsMissingOfficialId.some(
        (item) => item.teamId === String(legacy._id),
      ),
      true,
    )

    const stored = await models.Team.findById(
      legacy._id,
    ).lean()

    assert.equal(stored.officialTeamId, undefined)
    assert.equal(String(stored._id), String(legacy._id))
  })

  test('keeps Phase 2 authorization on standings and registration', async () => {
    const viewerStandings = await request(
      `/tournaments/${tournamentId}/standings`,
      { as: 'viewer' },
    )

    assert.equal(viewerStandings.status, 200)

    const viewerRegister = await request('/teams/register', {
      ...register([
        await newPair('Viewer One'),
        await newPair('Viewer Two'),
      ]),
      as: 'viewer',
    })

    assert.equal(viewerRegister.status, 403)

    const scorekeeperRegister = await request('/teams/register', {
      ...register([
        await newPair('Score One'),
        await newPair('Score Two'),
      ]),
      as: 'scorekeeper',
    })

    assert.equal(scorekeeperRegister.status, 403)
  })
})
