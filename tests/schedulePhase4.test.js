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

describe('phase 4 flexible match schedule', { concurrency: 1 }, () => {
  let mongoServer
  let server
  let baseUrl
  let models
  let token
  let scorekeeperToken
  let tournamentId
  let groupA
  let groupB
  let teams
  let courtOne
  let courtTwo
  let playerCount = 0

  async function request(path, { method = 'GET', body, asToken = token } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(asToken ? { Authorization: `Bearer ${asToken}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const contentType = response.headers.get('content-type') || ''
    const payload = contentType.includes('application/json') ? await response.json() : null
    return { response, payload }
  }

  async function newPair(name) {
    const players = await models.Player.create(
      [1, 2].map((number) => ({ name: `${name} Player ${number}`, employeeId: `P4-${(playerCount += 1)}` })),
    )
    return { name, players: players.map((player) => ({ playerId: String(player._id) })), leaderIndex: 0 }
  }

  async function registerIn(slot, names) {
    const registered = []
    for (const name of names) {
      registered.push({ ...(await newPair(name)), ...slot })
    }
    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      body: { tournamentId, teams: registered },
    })
    assert.equal(response.status, 201, payload.message)
    return payload.teams
  }

  let nextTestMatchNumber = 1

  function matchBody(overrides = {}) {
    const body = {
      tournamentId,
      matchDate: '2026-12-30',
      startTime: '09:00',
      durationMinutes: 45,
      matchNumber: String(nextTestMatchNumber).padStart(3, '0'),
      ...overrides,
    }
    nextTestMatchNumber += 1
    return body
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
    await models.User.create({ name: 'Phase 4 Admin', email: 'phase4-admin@example.com', passwordHash, role: 'super_admin', isActive: true })
    await models.User.create({ name: 'Phase 4 Keeper', email: 'phase4-keeper@example.com', passwordHash, role: 'scorekeeper', isActive: true })
    token = (await request('/api/v1/auth/login', { method: 'POST', body: { email: 'phase4-admin@example.com', password: 'password123' }, asToken: '' })).payload.accessToken
    scorekeeperToken = (await request('/api/v1/auth/login', { method: 'POST', body: { email: 'phase4-keeper@example.com', password: 'password123' }, asToken: '' })).payload.accessToken

    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      body: { name: 'Phase 4 Open', tournamentDate: '2026-12-30', venue: 'Main Hall' },
    })
    tournamentId = created.payload.tournament.id
    const firstGroup = await request(`/api/v1/tournaments/${tournamentId}/groups`, { method: 'POST', body: { name: 'Group A' } })
    const secondGroup = await request(`/api/v1/tournaments/${tournamentId}/groups`, { method: 'POST', body: { name: 'Group B', hasSubGroups: true } })
    groupA = firstGroup.payload.groups.find((group) => group.name === 'Group A')
    const withSub = await request(`/api/v1/tournaments/${tournamentId}/groups/${secondGroup.payload.groups.find((group) => group.name === 'Group B').id}/sub-groups`, {
      method: 'POST',
      body: { name: 'A' },
    })
    groupB = withSub.payload.groups.find((group) => group.name === 'Group B')

    const groupATeams = await registerIn({ groupId: groupA.id }, ['A One', 'A Two', 'A Three', 'A Four'])
    const groupBTeams = await registerIn({ groupId: groupB.id, subGroupId: groupB.subGroups[0].id }, ['B One', 'B Two'])
    teams = Object.fromEntries([...groupATeams, ...groupBTeams].map((team) => [team.name, team]))

    courtOne = (await request('/api/v1/courts', { method: 'POST', body: { name: 'Court 01', code: 'P4C1' } })).payload.court
    courtTwo = (await request('/api/v1/courts', { method: 'POST', body: { name: 'Court 02', code: 'P4C2' } })).payload.court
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

  test('stores user-entered match numbers, including leading zeros', async () => {
    const { formatScheduleNumber, formatMatchCode } = await import('../src/utils/sanitizeMatch.js')
    assert.equal(formatScheduleNumber('001'), '001')
    assert.equal(formatScheduleNumber('002'), '002')
    assert.equal(formatMatchCode('001'), '001')

    const first = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        roundName: 'League',
        teamA: teams['A One'].id,
        teamB: teams['A Two'].id,
        startTime: '09:00',
        matchNumber: '001',
      }),
    })
    const second = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        roundName: 'League',
        teamA: teams['A Three'].id,
        teamB: teams['A Four'].id,
        startTime: '10:00',
        matchNumber: '002',
      }),
    })

    assert.equal(first.response.status, 201, first.payload.message)
    assert.equal(second.response.status, 201, second.payload.message)
    assert.equal(first.payload.match.matchNumber, '001')
    assert.equal(second.payload.match.matchNumber, '002')
    assert.equal(first.payload.match.scheduleNumber, '001')
    assert.equal(second.payload.match.scheduleNumber, '002')
    assert.equal(first.payload.match.matchCode, '001')
    assert.notEqual(first.payload.match.id, second.payload.match.id)
  })

  test('rejects a duplicate match number within the tournament', async () => {
    const duplicate = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'knockout',
        roundName: 'Quarter-Final',
        teamA: teams['A One'].id,
        teamB: teams['B One'].id,
        matchNumber: '001',
        startTime: '16:00',
      }),
    })
    assert.equal(duplicate.response.status, 409)
    assert.match(duplicate.payload.message, /already exists/)
  })

  test('stores a manually entered match number even when a starting number is configured', async () => {
    const updated = await request(`/api/v1/tournaments/${tournamentId}`, {
      method: 'PATCH',
      body: { matchNumberStart: 10, defaultMatchDurationMinutes: 45 },
    })
    assert.equal(updated.response.status, 200, updated.payload.message)

    const created = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'knockout',
        roundName: 'Semi-Final',
        teamAPlaceholder: 'Winner of QF1',
        teamBPlaceholder: 'Winner of QF2',
        startTime: '17:00',
        matchNumber: '010',
      }),
    })
    assert.equal(created.response.status, 201, created.payload.message)
    assert.equal(created.payload.match.matchNumber, '010')
    assert.equal(created.payload.match.scheduleNumber, '010')
    assert.equal(created.payload.match.teamA, null)
    assert.equal(created.payload.match.teamAPlaceholder, 'Winner of QF1')
  })

  test('supports league and knockout stages with group and sub-group validation', async () => {
    const missingGroup = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        teamA: teams['A One'].id,
        teamB: teams['A Three'].id,
        startTime: '11:00',
      }),
    })
    assert.equal(missingGroup.response.status, 400)
    assert.match(missingGroup.payload.message, /group/)

    const missingSubGroup = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupB.id,
        teamA: teams['B One'].id,
        teamB: teams['B Two'].id,
        startTime: '11:00',
      }),
    })
    assert.equal(missingSubGroup.response.status, 400)
    assert.match(missingSubGroup.payload.message, /sub-group/)

    const wrongGroup = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        teamA: teams['A One'].id,
        teamB: teams['B One'].id,
        startTime: '11:00',
      }),
    })
    assert.equal(wrongGroup.response.status, 400)
    assert.match(wrongGroup.payload.message, /selected league group/)

    const knockout = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'knockout',
        roundName: 'Final',
        teamA: teams['A One'].id,
        teamB: teams['B Two'].id,
        startTime: '18:00',
      }),
    })
    assert.equal(knockout.response.status, 201, knockout.payload.message)
    assert.equal(knockout.payload.match.stage, 'knockout')
    assert.equal(knockout.payload.match.roundName, 'Final')
  })

  test('rejects the same pair on both sides and accepts valid team selection', async () => {
    const samePair = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        teamA: teams['A One'].id,
        teamB: teams['A One'].id,
        startTime: '12:00',
      }),
    })
    assert.equal(samePair.response.status, 400)
    assert.match(samePair.payload.message, /cannot play against itself/)
  })

  test('rejects overlapping court times and accepts non-overlapping or different-court matches', async () => {
    const first = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        roundName: 'Court Block',
        teamA: teams['A One'].id,
        teamB: teams['A Three'].id,
        startTime: '13:00',
        durationMinutes: 45,
        courtId: courtOne.id,
      }),
    })
    assert.equal(first.response.status, 201, first.payload.message)

    const overlap = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        roundName: 'Court Block',
        teamA: teams['A Two'].id,
        teamB: teams['A Four'].id,
        startTime: '13:30',
        durationMinutes: 45,
        courtId: courtOne.id,
      }),
    })
    assert.equal(overlap.response.status, 409)
    assert.match(overlap.payload.message, /overlaps this time/)

    const later = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        roundName: 'Court Block Later',
        teamA: teams['A Two'].id,
        teamB: teams['A Four'].id,
        startTime: '13:45',
        durationMinutes: 45,
        courtId: courtOne.id,
      }),
    })
    assert.equal(later.response.status, 201, later.payload.message)

    const otherCourt = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'knockout',
        roundName: 'Court Parallel',
        teamA: teams['B One'].id,
        teamB: teams['B Two'].id,
        startTime: '13:00',
        durationMinutes: 45,
        courtId: courtTwo.id,
      }),
    })
    assert.equal(otherCourt.response.status, 201, otherCourt.payload.message)
  })

  test('rejects the same pair in overlapping matches on different courts', async () => {
    const conflict = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'knockout',
        roundName: 'Pair Clash',
        teamA: teams['A One'].id,
        teamB: teams['B One'].id,
        startTime: '13:15',
        durationMinutes: 45,
      }),
    })
    assert.equal(conflict.response.status, 409)
    assert.match(conflict.payload.message, /overlapping match/)
  })

  test('rejects duplicate league fixtures and allows a knockout rematch', async () => {
    const duplicate = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        roundName: 'League',
        teamA: teams['A Two'].id,
        teamB: teams['A One'].id,
        startTime: '19:00',
      }),
    })
    assert.equal(duplicate.response.status, 409)
    assert.match(duplicate.payload.message, /already scheduled/)

    const rematch = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'knockout',
        roundName: 'Final Rematch',
        teamA: teams['A One'].id,
        teamB: teams['A Two'].id,
        startTime: '19:00',
      }),
    })
    assert.equal(rematch.response.status, 201, rematch.payload.message)
    assert.equal(rematch.payload.match.stage, 'knockout')
  })

  test('excludes the current match when validating an update', async () => {
    const existing = await models.Match.findOne({ tournamentId, matchNumber: '001' })
    const updated = await request(`/api/v1/matches/${existing._id}`, {
      method: 'PATCH',
      body: { notes: 'Updated without changing the schedule identity', startTime: '09:00', matchNumber: '001' },
    })
    assert.equal(updated.response.status, 200, updated.payload.message)
    assert.equal(updated.payload.match.id, String(existing._id))
    assert.equal(updated.payload.match.matchNumber, '001')
    assert.equal(updated.payload.match.teamATotalPoints, existing.teamATotalPoints || 0)
  })

  test('derives the weekday in Asia/Dhaka without shifting the stored date', async () => {
    const { weekdayInDhaka, formatDateOnly, parseDateOnly } = await import('../src/utils/dateOnly.js')
    const stored = parseDateOnly('2026-12-30')
    assert.equal(formatDateOnly(stored), '2026-12-30')
    assert.equal(weekdayInDhaka(stored), 'Wednesday')

    const schedule = await request(`/api/v1/matches/schedule?tournamentId=${tournamentId}`)
    assert.equal(schedule.response.status, 200, schedule.payload.message)
    const first = schedule.payload.items.find((match) => match.matchNumber === '001')
    assert.equal(first.matchDate, '2026-12-30')
    assert.equal(first.day, 'Wednesday')
    assert.equal(schedule.payload.summary.totalMatches, schedule.payload.items.length)
    assert.equal(schedule.payload.summary.knockoutMatches > 0, true)
  })

  test('preserves historical identifiers, scores, and earlier phase rules', async () => {
    const existing = await models.Match.findOne({ tournamentId, matchNumber: '001' })
    const beforeEvents = await models.ScoreEvent.countDocuments({ matchId: existing._id })
    const details = await request(`/api/v1/matches/${existing._id}`)
    assert.equal(details.payload.match.id, String(existing._id))
    assert.equal(details.payload.match.matchCode, '001')
    assert.equal(details.payload.match.teamA.officialTeamId, teams['A One'].officialTeamId)
    assert.equal(await models.ScoreEvent.countDocuments({ matchId: existing._id }), beforeEvents)

    const scorekeeperWrite = await request('/api/v1/matches', {
      method: 'POST',
      asToken: scorekeeperToken,
      body: matchBody({
        stage: 'league',
        groupId: groupA.id,
        teamA: teams['A Three'].id,
        teamB: teams['A Four'].id,
        startTime: '20:00',
      }),
    })
    assert.equal(scorekeeperWrite.response.status, 403)

    const unresolved = await models.Match.findOne({ tournamentId, teamAPlaceholder: 'Winner of QF1' })
    unresolved.courtId = courtOne.id
    await unresolved.save()
    const scoring = await request(`/api/v1/matches/${unresolved._id}/scoring/start`, { method: 'POST' })
    assert.equal(scoring.response.status, 409)
    assert.match(scoring.payload.message, /confirmed/)
  })

  test('rejects unconfigured groups and does not fabricate group records', async () => {
    const before = await models.Tournament.findById(tournamentId).lean()
    const missingGroup = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: String(new mongoose.Types.ObjectId()),
        teamA: teams['A One'].id,
        teamB: teams['A Two'].id,
        startTime: '21:00',
      }),
    })
    assert.equal(missingGroup.response.status, 400)
    assert.match(missingGroup.payload.message, /does not belong to this tournament|group/)

    const missingSubGroup = await request('/api/v1/matches', {
      method: 'POST',
      body: matchBody({
        stage: 'league',
        groupId: groupB.id,
        subGroupId: String(new mongoose.Types.ObjectId()),
        teamA: teams['B One'].id,
        teamB: teams['B Two'].id,
        startTime: '21:15',
      }),
    })
    assert.equal(missingSubGroup.response.status, 400)
    assert.match(missingSubGroup.payload.message, /sub-group/)

    const after = await models.Tournament.findById(tournamentId).lean()
    assert.equal(after.groups.length, before.groups.length)
    assert.deepEqual(
      after.groups.map((group) => group.subGroups.map((subGroup) => String(subGroup._id))),
      before.groups.map((group) => group.subGroups.map((subGroup) => String(subGroup._id))),
    )

    const standings = await request(`/api/v1/tournaments/${tournamentId}/standings`)
    assert.equal(standings.response.status, 200, standings.payload.message)
    assert.equal(standings.payload.leagueTables.some((table) => table.title.includes('Sub-Group C')), false)
    assert.equal(standings.payload.leagueTables.some((table) => table.title.includes('Sub-Group D')), false)
  })
})
