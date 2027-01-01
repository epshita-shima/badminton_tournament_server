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

describe('user-driven Group B standings tables', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  const tokens = {}
  let tournamentId
  let groupB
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
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `GB-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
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
      ['scorekeeper', 'scorekeeper'],
    ]) {
      const email = `groupb-${key}@example.com`
      await models.User.create({ name: `Group B ${key}`, email, passwordHash, role, isActive: true })
      const login = await request('/auth/login', { method: 'POST', body: { email, password: 'password123' } })
      tokens[key] = login.payload.accessToken
    }

    const { tournament } = await expectOk(
      '/tournaments',
      { method: 'POST', body: { name: 'Group B Config Open', tournamentDate: '2027-01-02', venue: 'Main Hall' } },
      201,
    )
    tournamentId = tournament.id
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

  test('returns no fabricated tables when no groups exist', async () => {
    const groups = await expectOk(`/tournaments/${tournamentId}/groups`)
    const standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(groups.groups, [])
    assert.deepEqual(standings.leagueTables, [])
    assert.equal(standings.leagueSetup.groupCount, 0)
    assert.equal(standings.leagueSetup.groupB, null)
  })

  test('does not invent Group B sub-group tables before they are created', async () => {
    const created = await expectOk(
      `/tournaments/${tournamentId}/groups`,
      { method: 'POST', body: { name: 'Group B', hasSubGroups: true } },
      201,
    )
    groupB = created.groups[0]
    assert.deepEqual(groupB.subGroups, [])

    const standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(standings.leagueTables, [])
    assert.equal(standings.leagueSetup.groupB.subGroupCount, 0)
  })

  test('shows only the configured sub-group tables as they are added', async () => {
    let result = await expectOk(
      `/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups`,
      { method: 'POST', body: { name: 'A' } },
      201,
    )
    groupB = result.groups[0]
    let standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(standings.leagueTables.map((table) => table.title), ['Group B - Sub-Group A Points Table'])
    assert.equal(standings.leagueTables[0].standings.length, 0)

    result = await expectOk(
      `/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups`,
      { method: 'POST', body: { name: 'B' } },
      201,
    )
    groupB = result.groups[0]
    standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(standings.leagueTables.map((table) => table.title), [
      'Group B - Sub-Group A Points Table',
      'Group B - Sub-Group B Points Table',
    ])

    for (const name of ['C', 'D']) {
      result = await expectOk(
        `/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups`,
        { method: 'POST', body: { name } },
        201,
      )
    }
    groupB = result.groups[0]
    standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(standings.leagueTables.map((table) => table.title), [
      'Group B - Sub-Group A Points Table',
      'Group B - Sub-Group B Points Table',
      'Group B - Sub-Group C Points Table',
      'Group B - Sub-Group D Points Table',
    ])
  })

  test('shows registered pairs with zero statistics before any match is played', async () => {
    const registered = await expectOk(
      '/teams/register',
      {
        method: 'POST',
        body: {
          tournamentId,
          teams: [
            { ...(await newPair('BA One')), groupId: groupB.id, subGroupId: groupB.subGroups[0].id },
            { ...(await newPair('BA Two')), groupId: groupB.id, subGroupId: groupB.subGroups[0].id },
          ],
        },
      },
      201,
    )
    assert.equal(registered.teams[0].officialTeamId, 'BA-1')

    const standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    const table = standings.leagueTables.find((item) => item.key === 'BA')
    assert.equal(table.standings.length, 2)
    assert.equal(table.standings.every((row) => row.matchesPlayed === 0 && row.tournamentPoints === 0), true)
  })

  test('removes an unused sub-group table and keeps existing team relationships', async () => {
    const before = await models.Team.findOne({ tournamentId, officialTeamId: 'BA-1' }).lean()
    const deleted = await expectOk(
      `/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups/${groupB.subGroups[3].id}`,
      { method: 'DELETE' },
    )
    groupB = deleted.groups[0]
    const standings = await expectOk(`/tournaments/${tournamentId}/standings`)
    assert.deepEqual(standings.leagueTables.map((table) => table.key), ['BA', 'BB', 'BC'])

    const after = await models.Team.findById(before._id).lean()
    assert.equal(String(after.groupId), String(before.groupId))
    assert.equal(String(after.subGroupId), String(before.subGroupId))
    assert.equal(after.officialTeamId, 'BA-1')
  })

  test('rejects unauthorized group and sub-group writes', async () => {
    for (const as of ['viewer', 'scorekeeper']) {
      const createGroup = await request(`/tournaments/${tournamentId}/groups`, {
        method: 'POST',
        body: { name: 'Group A' },
        as,
      })
      const createSubGroup = await request(`/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups`, {
        method: 'POST',
        body: { name: 'D' },
        as,
      })
      const deleteSubGroup = await request(
        `/tournaments/${tournamentId}/groups/${groupB.id}/sub-groups/${groupB.subGroups[2].id}`,
        { method: 'DELETE', as },
      )
      assert.equal(createGroup.status, 403, as)
      assert.equal(createSubGroup.status, 403, as)
      assert.equal(deleteSubGroup.status, 403, as)
    }
  })
})
