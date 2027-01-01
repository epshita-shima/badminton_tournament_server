import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'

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
let Match
let hashPassword
let signAccessToken
let app

function parseCookies(response) {
  const raw =
    typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  return raw.map((entry) => entry.split(';')[0]).join('; ')
}

async function request(path, { method = 'GET', body, token, cookie } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

  const payload = await response.json()
  return { response, payload, cookie: parseCookies(response) }
}

async function createUser({ email, role, password = 'password123', isActive = true }) {
  return User.create({
    name: email.split('@')[0],
    email,
    passwordHash: await hashPassword(password),
    role,
    isActive,
  })
}

async function login(email, password = 'password123') {
  return request('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
  })
}

before(async () => {
  mongoServer = await MongoMemoryServer.create({
    instance: {
      launchTimeout: 60000,
    },
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  ;({ app } = await import('../src/app.js'))
  ;({ User, Match } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))
  ;({ signAccessToken } = await import('../src/utils/tokens.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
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

describe('authentication', { concurrency: 1 }, () => {
  test('logs in with valid credentials', async () => {
    await createUser({ email: 'admin@example.com', role: 'super_admin' })
    const { response, payload, cookie } = await login('admin@example.com')

    assert.equal(response.status, 200)
    assert.equal(payload.success, true)
    assert.equal(payload.user.email, 'admin@example.com')
    assert.equal(payload.user.passwordHash, undefined)
    assert.ok(payload.accessToken)
    assert.match(cookie, /btm_refresh_token=/)
  })

  test('rejects invalid email or password', async () => {
    const { response, payload } = await login('admin@example.com', 'wrong-password')
    assert.equal(response.status, 401)
    assert.equal(payload.message, 'Invalid email or password.')
  })

  test('rejects missing credentials', async () => {
    const { response, payload } = await request('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'admin@example.com' },
    })
    assert.equal(response.status, 400)
    assert.equal(payload.message, 'Email and password are required.')
  })

  test('rejects inactive account login', async () => {
    await createUser({ email: 'inactive@example.com', role: 'viewer', isActive: false })
    const { response, payload } = await login('inactive@example.com')
    assert.equal(response.status, 403)
    assert.equal(payload.message, 'This account is inactive.')
  })

  test('accepts a valid access token', async () => {
    const session = await login('admin@example.com')
    const { response, payload } = await request('/api/v1/auth/me', {
      token: session.payload.accessToken,
    })
    assert.equal(response.status, 200)
    assert.equal(payload.user.email, 'admin@example.com')
  })

  test('rejects an invalid access token', async () => {
    const { response } = await request('/api/v1/auth/me', { token: 'not-a-token' })
    assert.equal(response.status, 401)
  })

  test('rejects an expired access token', async () => {
    const user = await User.findOne({ email: 'admin@example.com' })
    const expiredToken = signAccessToken(user)
    const jwt = await import('jsonwebtoken')
    const expired = jwt.default.sign(
      { sub: String(user._id), role: user.role, tokenVersion: 0, exp: Math.floor(Date.now() / 1000) - 10 },
      process.env.JWT_ACCESS_SECRET,
    )

    assert.ok(expiredToken)
    const { response, payload } = await request('/api/v1/auth/me', { token: expired })
    assert.equal(response.status, 401)
    assert.equal(payload.message, 'Access token has expired.')
  })

  test('rotates refresh tokens and detects reuse', async () => {
    const session = await login('admin@example.com')
    const firstCookie = session.cookie

    const refreshed = await request('/api/v1/auth/refresh', {
      method: 'POST',
      cookie: firstCookie,
    })
    assert.equal(refreshed.response.status, 200)
    assert.ok(refreshed.payload.accessToken)
    assert.notEqual(refreshed.cookie, firstCookie)

    const reused = await request('/api/v1/auth/refresh', {
      method: 'POST',
      cookie: firstCookie,
    })
    assert.equal(reused.response.status, 401)
    assert.equal(reused.payload.message, 'Refresh token reuse detected.')
  })

  test('revokes the refresh token on logout', async () => {
    const session = await login('admin@example.com')
    const logout = await request('/api/v1/auth/logout', {
      method: 'POST',
      cookie: session.cookie,
    })
    assert.equal(logout.response.status, 200)

    const refreshed = await request('/api/v1/auth/refresh', {
      method: 'POST',
      cookie: session.cookie,
    })
    assert.equal(refreshed.response.status, 401)
  })

  test('rejects unauthenticated API access', async () => {
    const { response } = await request('/api/v1/users')
    assert.equal(response.status, 401)
  })
})

describe('authorization', { concurrency: 1 }, () => {
  test('rejects viewer write operations', async () => {
    await createUser({ email: 'viewer@example.com', role: 'viewer' })
    const session = await login('viewer@example.com')
    const { response } = await request('/api/v1/users', {
      method: 'POST',
      token: session.payload.accessToken,
      body: {
        name: 'New User',
        email: 'new@example.com',
        password: 'password123',
        role: 'viewer',
      },
    })
    assert.equal(response.status, 403)
  })

  test('allows scorekeepers to read matches but not score unassigned matches', async () => {
    const scorekeeper = await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
    const other = await createUser({ email: 'other-scorekeeper@example.com', role: 'scorekeeper' })
    const assigned = await Match.create({
      tournamentId: new mongoose.Types.ObjectId(),
      matchNumber: 1,
      teamA: new mongoose.Types.ObjectId(),
      teamB: new mongoose.Types.ObjectId(),
      assignedScorekeeperId: scorekeeper._id,
      createdBy: scorekeeper._id,
    })
    const unassigned = await Match.create({
      tournamentId: new mongoose.Types.ObjectId(),
      matchNumber: 2,
      teamA: new mongoose.Types.ObjectId(),
      teamB: new mongoose.Types.ObjectId(),
      assignedScorekeeperId: other._id,
      createdBy: other._id,
    })

    const session = await login('scorekeeper@example.com')
    const allowed = await request(`/api/v1/matches/${assigned._id}/access`, {
      token: session.payload.accessToken,
    })
    const deniedRead = await request(`/api/v1/matches/${unassigned._id}/access`, {
      token: session.payload.accessToken,
    })
    const denied = await request(`/api/v1/matches/${unassigned._id}/score-authorization`, {
      method: 'POST',
      token: session.payload.accessToken,
    })

    assert.equal(allowed.response.status, 200)
    assert.equal(deniedRead.response.status, 200)
    assert.equal(denied.response.status, 403)
  })

  test('prevents tournament admins from creating a super admin', async () => {
    await createUser({ email: 'tournament-admin@example.com', role: 'tournament_admin' })
    const session = await login('tournament-admin@example.com')
    const { response, payload } = await request('/api/v1/users', {
      method: 'POST',
      token: session.payload.accessToken,
      body: {
        name: 'Root',
        email: 'root@example.com',
        password: 'password123',
        role: 'super_admin',
      },
    })
    assert.equal(response.status, 403)
    assert.equal(payload.message, 'You cannot assign that role.')
  })

  test('prevents tournament admins from promoting a user to super admin', async () => {
    const target = await createUser({
      email: 'promote-target@example.com',
      role: 'viewer',
    })
    const session = await login('tournament-admin@example.com')
    const { response, payload } = await request(`/api/v1/users/${target._id}/role`, {
      method: 'PATCH',
      token: session.payload.accessToken,
      body: { role: 'super_admin' },
    })

    assert.equal(response.status, 403)
    assert.equal(payload.message, 'You cannot assign that role.')
  })

  test('allows super admin user management operations', async () => {
    const session = await login('admin@example.com')
    const created = await request('/api/v1/users', {
      method: 'POST',
      token: session.payload.accessToken,
      body: {
        name: 'Managed User',
        email: 'managed@example.com',
        password: 'password123',
        role: 'viewer',
      },
    })
    assert.equal(created.response.status, 201)

    const list = await request('/api/v1/users?search=managed', {
      token: session.payload.accessToken,
    })
    assert.equal(list.response.status, 200)
    assert.equal(list.payload.items.length, 1)
  })
})
