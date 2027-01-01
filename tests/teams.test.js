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

let mongoServer
let server
let baseUrl
let User
let Player
let Team
let Tournament
let hashPassword

async function request(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

  return { response, payload: await response.json() }
}

async function createUser({ email, role }) {
  return User.create({
    name: email.split('@')[0],
    email,
    passwordHash: await hashPassword('password123'),
    role,
    isActive: true,
  })
}

async function login(email) {
  const result = await request('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password: 'password123' },
  })
  return result.payload.accessToken
}

function tournamentPayload(overrides = {}) {
  return {
    name: 'Registration Open',
    tournamentDate: '2027-01-15',
    venue: 'Main Hall',
    ...overrides,
  }
}

function numberedTeams(count, prefix) {
  return Array.from({ length: count }, (_, index) => ({
    name: `${prefix} ${index + 1}`,
    players: [
      { name: `${prefix} ${index + 1} P1`, employeeId: `${prefix}-${index + 1}-1` },
      { name: `${prefix} ${index + 1} P2`, employeeId: `${prefix}-${index + 1}-2` },
    ],
    leaderIndex: 0,
  }))
}

function pairPayload(tournamentId, overrides = {}) {
  return {
    tournamentId,
    teamA: {
      name: 'Team A',
      players: [
        { name: 'Player A1', employeeId: 'E-A1', phone: '111' },
        { name: 'Player A2', employeeId: 'E-A2' },
      ],
      leaderIndex: 0,
    },
    teamB: {
      name: 'Team B',
      players: [{ name: 'Player B1', phone: '222' }, { name: 'Player B2' }],
      leaderIndex: 1,
    },
    ...overrides,
  }
}

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60000 }],
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  const { app } = await import('../src/app.js')
  ;({ User, Player, Team, Tournament } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
  await createUser({ email: 'tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'viewer@example.com', role: 'viewer' })
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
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

describe('team registration', { concurrency: 1 }, () => {
  let tournamentId
  let token

  test('creates both teams and new players in one submission', async () => {
    token = await login('super@example.com')
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload(),
    })
    tournamentId = created.payload.tournament.id

    const { response, payload } = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: pairPayload(tournamentId),
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teamA.name, 'Team A')
    assert.equal(payload.teamB.name, 'Team B')
    assert.equal(payload.teamA.players.length, 2)
    assert.equal(payload.teamB.players.length, 2)
    assert.equal(payload.teamA.leaderPlayerId, payload.teamA.players[0].id)
    assert.equal(payload.teamB.leaderPlayerId, payload.teamB.players[1].id)
    assert.equal(await Player.countDocuments(), 4)
    assert.equal(await Team.countDocuments(), 2)
  })

  test('reuses existing players and does not duplicate them on retry', async () => {
    const existing = await Player.findOne({ employeeId: 'E-A1' })
    const retry = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: pairPayload(tournamentId),
    })
    assert.equal(String(existing._id), retry.payload.teamA.players[0].id)

    assert.equal(retry.response.status, 201)
    assert.equal(await Player.countDocuments(), 4)
    assert.equal(await Team.countDocuments(), 2)
  })

  test('reuses an existing player selected by id', async () => {
    const extraTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Reuse Cup' }),
    })
    const players = await Player.find().sort({ name: 1 })
    const { response, payload } = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: {
        tournamentId: extraTournament.payload.tournament.id,
        teamA: {
          name: 'Reuse A',
          players: [{ playerId: String(players[0]._id) }, { playerId: String(players[1]._id) }],
          leaderIndex: 0,
        },
        teamB: {
          name: 'Reuse B',
          players: [{ playerId: String(players[2]._id) }, { playerId: String(players[3]._id) }],
          leaderIndex: 1,
        },
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teamA.players[0].id, String(players[0]._id))
    assert.equal(await Player.countDocuments(), 4)
  })

  test('rejects duplicate players within one team', async () => {
    const extraTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Duplicate Slot Cup' }),
    })
    const player = await Player.findOne({ employeeId: 'E-A1' })
    const { response, payload } = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: {
        tournamentId: extraTournament.payload.tournament.id,
        teamA: {
          name: 'Same A',
          players: [{ playerId: String(player._id) }, { playerId: String(player._id) }],
          leaderIndex: 0,
        },
        teamB: {
          name: 'Same B',
          players: [{ name: 'X1' }, { name: 'X2' }],
          leaderIndex: 0,
        },
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /different players|share players/)
  })

  test('rejects the same player across Team A and Team B', async () => {
    const extraTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Cross Team Cup' }),
    })
    const player = await Player.findOne({ employeeId: 'E-A1' })
    const other = await Player.findOne({ employeeId: 'E-A2' })
    const { response, payload } = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: {
        tournamentId: extraTournament.payload.tournament.id,
        teamA: {
          name: 'Cross A',
          players: [{ playerId: String(player._id) }, { playerId: String(other._id) }],
          leaderIndex: 0,
        },
        teamB: {
          name: 'Cross B',
          players: [{ playerId: String(player._id) }, { name: 'Cross B2' }],
          leaderIndex: 0,
        },
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /share players|different players/)
  })

  test('rejects a player already assigned to another active team in the same tournament', async () => {
    const player = await Player.findOne({ employeeId: 'E-A1' })
    const { response, payload } = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: {
          name: 'Second A',
          players: [{ playerId: String(player._id) }, { name: 'New Partner' }],
          leaderIndex: 0,
        },
        teamB: {
          name: 'Second B',
          players: [{ name: 'New B1' }, { name: 'New B2' }],
          leaderIndex: 0,
        },
      },
    })

    assert.equal(response.status, 409)
    assert.match(payload.message, /multiple teams/)
  })

  test('rejects invalid team registration', async () => {
    const { response, payload } = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teamA: { name: '', players: [{ name: 'A1' }, { name: 'A2' }] },
        teamB: { name: 'Team B', players: [{ name: 'B1' }] },
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /required|exactly two/)
  })

  test('prevents partial registration when team creation fails', async () => {
    const extraTournament = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Rollback Cup' }),
    })
    const beforePlayers = await Player.countDocuments()
    const beforeTeams = await Team.countDocuments()
    const originalCreate = Team.create.bind(Team)
    let calls = 0

    Team.create = async (...args) => {
      calls += 1
      if (calls === 1 && Array.isArray(args[0]) && args[0].length >= 2) {
        throw new Error('forced team create failure')
      }
      return originalCreate(...args)
    }

    try {
      const { response } = await request('/api/v1/teams/register-pair', {
        method: 'POST',
        token,
        body: pairPayload(extraTournament.payload.tournament.id, {
          teamA: {
            name: 'Rollback A',
            players: [{ name: 'Rollback A1', employeeId: 'RB-A1' }, { name: 'Rollback A2', employeeId: 'RB-A2' }],
            leaderIndex: 0,
          },
          teamB: {
            name: 'Rollback B',
            players: [{ name: 'Rollback B1', employeeId: 'RB-B1' }, { name: 'Rollback B2', employeeId: 'RB-B2' }],
            leaderIndex: 0,
          },
        }),
      })
      assert.equal(response.status, 500)
    } finally {
      Team.create = originalCreate
    }

    assert.equal(await Player.countDocuments(), beforePlayers)
    assert.equal(await Team.countDocuments(), beforeTeams)
  })

  test('prevents viewers and scorekeepers from registering teams', async () => {
    const viewerToken = await login('viewer@example.com')
    const scorekeeperToken = await login('scorekeeper@example.com')

    const viewer = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token: viewerToken,
      body: pairPayload(tournamentId),
    })
    const scorekeeper = await request('/api/v1/teams/register-pair', {
      method: 'POST',
      token: scorekeeperToken,
      body: pairPayload(tournamentId),
    })

    assert.equal(viewer.response.status, 403)
    assert.equal(scorekeeper.response.status, 403)
  })

  test('registers 2 teams from a teams array', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Two Team Cup' }),
    })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: numberedTeams(2, 'Two'),
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teams.length, 2)
    assert.equal(payload.teams[0].players.length, 2)
    assert.equal(payload.teams[1].players.length, 2)
  })

  test('opens and closes registration by tournament status, not by stored registration dates', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Status Window Cup' }),
    })
    const id = created.payload.tournament.id
    await Tournament.updateOne(
      { _id: id },
      { registrationStartDate: new Date('2020-01-01'), registrationEndDate: new Date('2020-01-31') },
    )

    const open = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: { tournamentId: id, teams: numberedTeams(2, 'WindowOpen') },
    })
    assert.equal(open.response.status, 201, open.payload.message)

    await Tournament.updateOne({ _id: id }, { status: 'ongoing' })
    const closed = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: { tournamentId: id, teams: numberedTeams(2, 'WindowClosed') },
    })
    assert.equal(closed.response.status, 409)
    assert.match(closed.payload.message, /already ongoing/)
  })

  test('registers 4 teams in one submission', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Four Team Cup' }),
    })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: numberedTeams(4, 'Four'),
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teams.length, 4)
    assert.equal(await Team.countDocuments({ tournamentId: created.payload.tournament.id }), 4)
  })

  test('registers 8 teams in one submission', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Eight Team Cup' }),
    })

    const beforePlayers = await Player.countDocuments()
    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: numberedTeams(8, 'Eight'),
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teams.length, 8)
    assert.equal(await Player.countDocuments(), beforePlayers + 16)
    assert.equal(await Team.countDocuments({ tournamentId: created.payload.tournament.id }), 8)
  })

  test('reuses existing players and creates new players together', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Mixed Player Cup' }),
    })
    const existingOne = await Player.create({ name: 'Existing Mixed 1', employeeId: 'MX-E1' })
    const existingTwo = await Player.create({ name: 'Existing Mixed 2', employeeId: 'MX-E2' })
    const beforePlayers = await Player.countDocuments()

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: [
          {
            name: 'Mixed A',
            players: [{ playerId: String(existingOne._id) }, { playerId: String(existingTwo._id) }],
            leaderIndex: 1,
          },
          {
            name: 'Mixed B',
            players: [{ name: 'Mixed B1', employeeId: 'MX-B1' }, { name: 'Mixed B2', employeeId: 'MX-B2' }],
            leaderIndex: 0,
          },
        ],
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teams[0].players[0].id, String(existingOne._id))
    assert.equal(await Player.countDocuments(), beforePlayers + 2)
  })

  test('rejects a duplicate player across different teams', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Cross Four Cup' }),
    })
    const player = await Player.create({ name: 'Dup Shared', employeeId: 'DUP-1' })
    const other = await Player.create({ name: 'Dup Partner', employeeId: 'DUP-2' })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: [
          { name: 'Dup A', players: [{ playerId: String(player._id) }, { playerId: String(other._id) }], leaderIndex: 0 },
          { name: 'Dup B', players: [{ name: 'Dup B1' }, { name: 'Dup B2' }], leaderIndex: 0 },
          { name: 'Dup C', players: [{ playerId: String(player._id) }, { name: 'Dup C2' }], leaderIndex: 0 },
          { name: 'Dup D', players: [{ name: 'Dup D1' }, { name: 'Dup D2' }], leaderIndex: 0 },
        ],
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /more than one team|different players|share players/)
    assert.equal(await Team.countDocuments({ tournamentId: created.payload.tournament.id }), 0)
  })

  test('allows duplicate team names in the same tournament', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Duplicate Name Cup' }),
    })
    const tournamentId = created.payload.tournament.id
    const groupA = (await request(`/api/v1/tournaments/${tournamentId}/groups`, { method: 'POST', token, body: { name: 'Group A' } })).payload.groups.find((group) => group.name === 'Group A')
    const groupB = (await request(`/api/v1/tournaments/${tournamentId}/groups`, { method: 'POST', token, body: { name: 'Group B' } })).payload.groups.find((group) => group.name === 'Group B')

    const first = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teams: [
          { name: 'Team-1', groupId: groupA.id, players: [{ name: 'GA1' }, { name: 'GA2' }], leaderIndex: 0 },
          { name: 'Team-2', groupId: groupA.id, players: [{ name: 'GA3' }, { name: 'GA4' }], leaderIndex: 0 },
        ],
      },
    })
    const second = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teams: [
          { name: 'Team-1', groupId: groupB.id, players: [{ name: 'GB1' }, { name: 'GB2' }], leaderIndex: 0 },
          { name: 'Team-2', groupId: groupB.id, players: [{ name: 'GB3' }, { name: 'GB4' }], leaderIndex: 0 },
        ],
      },
    })
    const third = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId,
        teams: [
          { name: 'Team-1', groupId: groupA.id, players: [{ name: 'GA5' }, { name: 'GA6' }], leaderIndex: 0 },
          { name: 'Team-2', groupId: groupA.id, players: [{ name: 'GA7' }, { name: 'GA8' }], leaderIndex: 0 },
        ],
      },
    })

    assert.equal(first.response.status, 201, first.payload.message)
    assert.equal(second.response.status, 201, second.payload.message)
    assert.equal(third.response.status, 201, third.payload.message)

    const teamOnes = await Team.find({ tournamentId, name: 'Team-1' })
    assert.equal(teamOnes.length, 3)
    assert.equal(new Set(teamOnes.map((team) => String(team._id))).size, 3)
  })

  test('rejects an incomplete team submission', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Incomplete Cup' }),
    })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: [
          { name: 'Complete A', players: [{ name: 'IA1' }, { name: 'IA2' }], leaderIndex: 0 },
          { name: '', players: [{ name: 'IB1' }] },
        ],
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /required|exactly two/)
  })

  test('rolls back a multi-team submission when creation fails', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Four Rollback Cup' }),
    })
    const beforePlayers = await Player.countDocuments()
    const beforeTeams = await Team.countDocuments()
    const originalCreate = Team.create.bind(Team)
    let calls = 0

    Team.create = async (...args) => {
      calls += 1
      if (calls === 1 && Array.isArray(args[0]) && args[0].length === 4) {
        throw new Error('forced multi-team create failure')
      }
      return originalCreate(...args)
    }

    try {
      const { response } = await request('/api/v1/teams/register', {
        method: 'POST',
        token,
        body: {
          tournamentId: created.payload.tournament.id,
          teams: numberedTeams(4, 'RollbackFour'),
        },
      })
      assert.equal(response.status, 500)
    } finally {
      Team.create = originalCreate
    }

    assert.equal(await Player.countDocuments(), beforePlayers)
    assert.equal(await Team.countDocuments(), beforeTeams)
  })

  test('stores the selected team leader for existing and new players', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Leader Cup' }),
    })
    const existing = await Player.create({ name: 'Leader Existing', employeeId: 'LD-E1' })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: [
          {
            name: 'Leader A',
            players: [{ playerId: String(existing._id) }, { name: 'Leader A2', employeeId: 'LD-A2' }],
            leaderIndex: 1,
          },
          {
            name: 'Leader B',
            players: [{ name: 'Leader B1', employeeId: 'LD-B1' }, { name: 'Leader B2', employeeId: 'LD-B2' }],
            leaderPlayerId: undefined,
            leaderIndex: 0,
          },
        ],
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.teams[0].leaderPlayerId, payload.teams[0].players[1].id)
    assert.equal(payload.teams[1].leaderPlayerId, payload.teams[1].players[0].id)

    const stored = await request(`/api/v1/teams/${payload.teams[0].id}`, { token })
    assert.equal(stored.response.status, 200)
    assert.equal(stored.payload.team.leaderPlayerId, payload.teams[0].players[1].id)
  })

  test('rejects a team without a leader', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Missing Leader Cup' }),
    })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: [
          { name: 'No Leader A', players: [{ name: 'NL-A1' }, { name: 'NL-A2' }] },
          { name: 'No Leader B', players: [{ name: 'NL-B1' }, { name: 'NL-B2' }], leaderIndex: 0 },
        ],
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /team leader/)
  })

  test('rejects a leader who is not on the team', async () => {
    const created = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'Invalid Leader Cup' }),
    })
    const outsider = await Player.create({ name: 'Outsider Leader', employeeId: 'LD-OUT' })
    const playerA = await Player.create({ name: 'Leader Valid A', employeeId: 'LD-VA' })
    const playerB = await Player.create({ name: 'Leader Valid B', employeeId: 'LD-VB' })

    const { response, payload } = await request('/api/v1/teams/register', {
      method: 'POST',
      token,
      body: {
        tournamentId: created.payload.tournament.id,
        teams: [
          {
            name: 'Invalid Leader A',
            players: [{ playerId: String(playerA._id) }, { playerId: String(playerB._id) }],
            leaderPlayerId: String(outsider._id),
          },
          {
            name: 'Invalid Leader B',
            players: [{ name: 'IL-B1' }, { name: 'IL-B2' }],
            leaderIndex: 0,
          },
        ],
      },
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /team leader/)
  })
})
