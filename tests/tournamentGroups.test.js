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

describe('tournament groups and sub-groups', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let otherTournamentId
  let groupA
  let groupB
  let otherGroup
  let pairs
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

  async function expectError(path, options, status, message) {
    const result = await request(path, options)
    assert.equal(result.status, status, `${path}: ${result.payload.message}`)
    assert.match(result.payload.message, message)
  }

  async function newPair(name) {
    const players = await models.Player.create(
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `GRP-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  function register(teams, tournament = tournamentId) {
    return { method: 'POST', body: { tournamentId: tournament, teams } }
  }

  let nextTestMatchNumber = 1

  function matchBody(teamA, teamB, startTime, extra = {}) {
    const body = {
      tournamentId,
      teamA: teamA.id,
      teamB: teamB.id,
      matchDate: '2027-01-02',
      startTime,
      matchNumber: String(nextTestMatchNumber).padStart(3, '0'),
      ...extra,
    }
    nextTestMatchNumber += 1
    return { method: 'POST', body }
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
      ['outsider', 'tournament_admin'],
      ['viewer', 'viewer'],
      ['scorekeeper', 'scorekeeper'],
    ]) {
      const email = `group-${key}@example.com`
      await models.User.create({ name: `Group ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    for (const name of ['Group Open', 'Other Open']) {
      const { tournament } = await expectOk(
        '/tournaments',
        { method: 'POST', body: { name, tournamentDate: '2027-01-02', venue: 'Main Hall' } },
        201,
      )
      if (name === 'Group Open') tournamentId = tournament.id
      else otherTournamentId = tournament.id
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

  test('creates Group A, Group B and Sub-Groups A to D', async () => {
    const path = `/tournaments/${tournamentId}/groups`
    await expectOk(path, { method: 'POST', body: { name: 'Group A' } }, 201)
    let result = await expectOk(path, { method: 'POST', body: { name: '  Group   B ', hasSubGroups: true } }, 201)
    ;[groupA, groupB] = result.groups
    assert.equal(groupB.name, 'Group B')

    for (const name of ['A', 'B', 'C', 'D']) {
      result = await expectOk(`${path}/${groupB.id}/sub-groups`, { method: 'POST', body: { name } }, 201)
    }
    groupB = result.groups[1]
    assert.deepEqual(groupB.subGroups.map((item) => item.name), ['A', 'B', 'C', 'D'])

    const other = await expectOk(
      `/tournaments/${otherTournamentId}/groups`,
      { method: 'POST', body: { name: 'Group A' } },
      201,
    )
    otherGroup = other.groups[0]
  })

  test('rejects missing and duplicate names, including simultaneous requests', async () => {
    const path = `/tournaments/${tournamentId}/groups`
    await expectError(path, { method: 'POST', body: { name: ' ' } }, 400, /required/)
    await expectError(path, { method: 'POST', body: { name: 'group a' } }, 409, /already exists in this tournament/)
    await expectError(`${path}/${groupB.id}`, { method: 'PATCH', body: { name: 'GROUP A' } }, 409, /already exists/)
    await expectError(`${path}/${groupB.id}/sub-groups`, { method: 'POST', body: { name: 'a' } }, 409, /in this group/)
    await expectError(`${path}/${groupA.id}/sub-groups`, { method: 'POST', body: { name: 'A' } }, 409, /Turn on/)

    const results = await Promise.all(
      [1, 2, 3].map(() => request(path, { method: 'POST', body: { name: 'Race Group' } })),
    )
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409, 409])

    const { groups } = await expectOk(path)
    const race = groups.find((group) => group.name === 'Race Group')
    await expectOk(`${path}/${race.id}`, { method: 'PATCH', body: { name: 'Renamed Group' } })
    const remaining = await expectOk(`${path}/${race.id}`, { method: 'DELETE' })
    assert.deepEqual(remaining.groups.map((group) => group.name), ['Group A', 'Group B'])
  })

  test('assigns pairs and requires a sub-group only when the group uses them', async () => {
    const first = await newPair('Entry One')
    const second = await newPair('Entry Two')

    const missing = register([{ ...first, groupId: groupB.id }, second])
    await expectError('/teams/register', missing, 400, /Select a sub-group for Group B/)
    const unexpected = register([{ ...first, groupId: groupA.id, subGroupId: groupB.subGroups[0].id }, second])
    await expectError('/teams/register', unexpected, 400, /does not use sub-groups/)
    assert.equal(await models.Team.countDocuments({ tournamentId }), 0)

    const grouped = await expectOk(
      '/teams/register',
      register([
        { ...first, groupId: groupA.id },
        { ...second, groupId: groupA.id },
      ]),
      201,
    )
    const others = await expectOk(
      '/teams/register',
      register([{ ...(await newPair('Entry Three')), groupId: groupB.id, subGroupId: groupB.subGroups[0].id }, await newPair('Entry Four')]),
      201,
    )
    pairs = [...grouped.teams, ...others.teams]

    assert.equal(pairs[0].groupName, 'Group A')
    assert.equal(pairs[0].subGroupId, null)
    assert.equal(pairs[2].subGroupName, 'A')
    assert.equal(pairs[3].groupId, null)

    const summary = await expectOk(`/tournaments/${tournamentId}/groups`)
    assert.deepEqual(summary.groups.map((group) => group.teamCount), [2, 1])
    assert.equal(summary.groups[1].subGroups[0].teamCount, 1)
    assert.equal(summary.ungroupedTeamCount, 1)
  })

  test('keeps a pair in one group of the tournament', async () => {
    const stored = await models.Team.findById(pairs[0].id)
    const samePlayers = stored.players.map((player) => ({ playerId: String(player) }))
    const again = { name: 'Entry Again', players: samePlayers, leaderIndex: 0, groupId: groupB.id, subGroupId: groupB.subGroups[1].id }
    const result = await request('/teams/register', register([again, await newPair('Entry Five')]))
    assert.ok([400, 409].includes(result.status), result.payload.message)
    assert.equal(await models.Team.countDocuments({ tournamentId, players: { $all: stored.players } }), 1)

    const target = { groupId: groupB.id, subGroupId: groupB.subGroups[1].id }
    const moved = await expectOk(`/teams/${pairs[3].id}`, { method: 'PATCH', body: target })
    assert.equal(moved.team.groupName, 'Group B')
    assert.equal(moved.team.subGroupName, 'B')
    const cleared = await expectOk(`/teams/${pairs[3].id}`, { method: 'PATCH', body: { groupId: null } })
    assert.equal(cleared.team.groupId, null)
  })

  test('rejects groups of another tournament', async () => {
    const wrong = /does not belong to this tournament/
    await expectError(`/teams/${pairs[3].id}`, { method: 'PATCH', body: { groupId: otherGroup.id } }, 400, wrong)
    await expectError('/matches', matchBody(pairs[0], pairs[1], '09:00', { groupId: otherGroup.id }), 400, wrong)
    await expectError(
      `/tournaments/${otherTournamentId}/groups/${groupA.id}`,
      { method: 'PATCH', body: { name: 'Stolen' } },
      404,
      /not found in this tournament/,
    )
  })

  test('links matches to a group and keeps matches without one working', async () => {
    const linked = await expectOk('/matches', matchBody(pairs[0], pairs[1], '10:00', { groupId: groupA.id }), 201)
    assert.equal(linked.match.groupName, 'Group A')
    assert.equal(linked.match.subGroupId, null)

    const outside = matchBody(pairs[0], pairs[2], '11:00', { groupId: groupA.id })
    await expectError('/matches', outside, 400, /Both teams must be assigned/)

    const plain = await expectOk('/matches', matchBody(pairs[2], pairs[3], '12:00'), 201)
    assert.equal(plain.match.groupId, null)
    const edited = await expectOk(`/matches/${plain.match.id}`, { method: 'PATCH', body: { notes: 'Court side' } })
    assert.equal(edited.match.notes, 'Court side')

    await expectError(
      `/matches/${linked.match.id}`,
      { method: 'PATCH', body: { teamB: pairs[2].id } },
      400,
      /Both teams must be assigned/,
    )
    await expectError(
      `/teams/${pairs[0].id}`,
      { method: 'PATCH', body: { groupId: null } },
      409,
      /matches linked to its current group/,
    )
  })

  test('blocks deleting groups in use and unsafe sub-group changes', async () => {
    const path = `/tournaments/${tournamentId}/groups`
    await expectError(`${path}/${groupA.id}`, { method: 'DELETE' }, 409, /teams are assigned/)
    await expectError(`${path}/${groupB.id}/sub-groups/${groupB.subGroups[0].id}`, { method: 'DELETE' }, 409, /teams are assigned/)
    await expectError(`${path}/${groupA.id}`, { method: 'PATCH', body: { hasSubGroups: true } }, 400, /does not use sub-groups/)
    await expectError(`${path}/${groupB.id}`, { method: 'PATCH', body: { hasSubGroups: false } }, 409, /Remove the sub-groups/)

    const removed = await expectOk(`${path}/${groupB.id}/sub-groups/${groupB.subGroups[3].id}`, { method: 'DELETE' })
    assert.deepEqual(removed.groups[1].subGroups.map((item) => item.name), ['A', 'B', 'C'])

    // A match alone also protects its group.
    await models.Team.updateMany({ groupId: groupA.id }, { $unset: { groupId: 1 } })
    await expectError(`${path}/${groupA.id}`, { method: 'DELETE' }, 409, /matches are linked/)
  })

  test('enforces roles, tournament ownership and read-only tournaments', async () => {
    const path = `/tournaments/${tournamentId}/groups`
    for (const as of ['outsider', 'viewer', 'scorekeeper']) {
      const result = await request(path, { method: 'POST', body: { name: `By ${as}` }, as })
      assert.equal(result.status, 403, as)
    }
    assert.equal((await request(path, { as: 'outsider' })).status, 403)
    assert.equal((await expectOk(path, { as: 'viewer' })).permissions.canManage, false)
    assert.equal((await expectOk(path)).permissions.canManage, true)

    await models.Tournament.updateOne({ _id: otherTournamentId }, { status: 'completed' })
    await expectError(
      `/tournaments/${otherTournamentId}/groups`,
      { method: 'POST', body: { name: 'Late Group' } },
      409,
      /read-only/,
    )
  })

  test('reads tournaments, teams and matches stored before groups existed', async () => {
    await models.Tournament.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(otherTournamentId) },
      { $unset: { groups: 1, groupRevision: 1 } },
    )
    assert.deepEqual((await expectOk(`/tournaments/${otherTournamentId}/groups`)).groups, [])
    await expectOk(`/tournaments/${otherTournamentId}`)

    const { team } = await expectOk(`/teams/${pairs[3].id}`)
    assert.equal(team.groupId, null)
    assert.equal(team.groupName, '')
  })
})
