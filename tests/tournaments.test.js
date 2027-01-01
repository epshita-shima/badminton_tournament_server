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
let Tournament
let hashPassword
let app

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

async function requestForm(path, { method = 'POST', form, token } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: form,
  })

  return { response, payload: await response.json() }
}

function tournamentFormData(overrides = {}, file) {
  const form = new FormData()
  const payload = tournamentPayload(overrides)

  Object.entries(payload).forEach(([key, value]) => {
    if (value === undefined) {
      return
    }
    form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
  })

  if (file) {
    form.append('banner', new Blob([file.buffer], { type: file.type }), file.name)
  }

  return form
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

async function createUser({ email, role, isActive = true }) {
  return User.create({
    name: email.split('@')[0],
    email,
    passwordHash: await hashPassword('password123'),
    role,
    isActive,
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
    name: 'City Open',
    tournamentDate: '2026-04-20',
    venue: 'Main Hall',
    description: 'Annual club championship',
    organizer: 'MNR',
    ...overrides,
  }
}

before(async () => {
  mongoServer = await MongoMemoryServer.create({
    instance: { launchTimeout: 60000 },
  })
  process.env.MONGODB_URI = mongoServer.getUri()

  ;({ app } = await import('../src/app.js'))
  ;({ Tournament, User } = await import('../src/models/index.js'))
  ;({ hashPassword } = await import('../src/utils/password.js'))

  await mongoose.connect(process.env.MONGODB_URI)

  server = http.createServer(app)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`

  await createUser({ email: 'super@example.com', role: 'super_admin' })
  await createUser({ email: 'tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'other-tadmin@example.com', role: 'tournament_admin' })
  await createUser({ email: 'scorekeeper@example.com', role: 'scorekeeper' })
  await createUser({ email: 'viewer@example.com', role: 'viewer' })
  await createUser({ email: 'inactive-tadmin@example.com', role: 'tournament_admin', isActive: false })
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

describe('tournament management', { concurrency: 1 }, () => {
  let createdId
  let assignedAdminId
  let otherAdminId

  test('creates a tournament with default scoring and draft status', async () => {
    const token = await login('super@example.com')
    const admin = await User.findOne({ email: 'tadmin@example.com' })
    assignedAdminId = String(admin._id)
    otherAdminId = String((await User.findOne({ email: 'other-tadmin@example.com' }))._id)

    const { response, payload } = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ assignedAdminIds: [assignedAdminId] }),
    })

    assert.equal(response.status, 201)
    assert.equal(payload.tournament.status, 'draft')
    assert.equal(payload.tournament.scoringConfig.bestOf, 3)
    assert.equal(payload.tournament.scoringConfig.pointsPerGame, 15)
    assert.equal(payload.tournament.scoringConfig.winBy, 1)
    assert.equal(payload.tournament.scoringConfig.maximumPoints, 15)
    assert.equal(payload.tournament.scoringConfig.scoringSystem, 'rally_point')
    createdId = payload.tournament.id
  })

  test('rejects missing required fields', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: { name: 'Incomplete' },
    })
    assert.equal(response.status, 400)
    assert.match(payload.message, /required|must be a valid date/)
  })

  test('ignores registration dates sent by an older client', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({
        name: 'Older Client Cup',
        registrationStartDate: 'not-a-date',
        registrationEndDate: '2026-04-10',
      }),
    })
    assert.equal(response.status, 201, payload.message)

    const stored = await Tournament.findById(payload.tournament.id).lean()
    assert.equal(stored.registrationStartDate, undefined)
    assert.equal(stored.registrationEndDate, undefined)
  })

  test('keeps stored registration dates when a tournament is edited or moved earlier', async () => {
    const token = await login('super@example.com')
    const historical = await Tournament.create({
      name: 'Historical Cup',
      venue: 'Main Hall',
      startDate: new Date('2026-04-20'),
      registrationStartDate: new Date('2026-03-01'),
      registrationEndDate: new Date('2026-04-10'),
      createdBy: (await User.findOne({ email: 'super@example.com' }))._id,
    })

    const { response, payload } = await request(`/api/v1/tournaments/${historical._id}`, {
      method: 'PATCH',
      token,
      body: { tournamentDate: '2026-04-05', registrationEndDate: '2026-04-01' },
    })
    assert.equal(response.status, 200, payload.message)
    assert.equal(payload.tournament.tournamentDate, '2026-04-05')

    const stored = await Tournament.findById(historical._id).lean()
    assert.equal(stored.registrationStartDate.toISOString().slice(0, 10), '2026-03-01')
    assert.equal(stored.registrationEndDate.toISOString().slice(0, 10), '2026-04-10')
  })

  test('keeps the official scoring configuration when an update is requested', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await request(`/api/v1/tournaments/${createdId}/scoring-config`, {
      method: 'PATCH',
      token,
      body: {
        bestOf: 5,
        pointsPerGame: 21,
        winBy: 2,
        maximumPoints: 30,
        scoringSystem: 'rally_point',
      },
    })
    assert.equal(response.status, 200)
    assert.equal(payload.tournament.scoringConfig.bestOf, 3)
    assert.equal(payload.tournament.scoringConfig.pointsPerGame, 15)
    assert.equal(payload.tournament.scoringConfig.maximumPoints, 15)
  })

  test('updates status through valid transitions and rejects invalid ones', async () => {
    const token = await login('super@example.com')
    const invalid = await request(`/api/v1/tournaments/${createdId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'completed' },
    })
    assert.equal(invalid.response.status, 409)

    const upcoming = await request(`/api/v1/tournaments/${createdId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'upcoming' },
    })
    assert.equal(upcoming.response.status, 200)
    assert.equal(upcoming.payload.tournament.status, 'upcoming')
  })

  test('rejects invalid status values', async () => {
    const token = await login('super@example.com')
    const { response } = await request(`/api/v1/tournaments/${createdId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'registration' },
    })
    assert.equal(response.status, 400)
  })

  test('allows super admin to list and read tournaments', async () => {
    const token = await login('super@example.com')
    const list = await request('/api/v1/tournaments?search=City', { token })
    const details = await request(`/api/v1/tournaments/${createdId}`, { token })
    assert.equal(list.response.status, 200)
    assert.equal(list.payload.items.length, 1)
    assert.equal(details.response.status, 200)
  })

  test('limits tournament admins to assigned tournaments', async () => {
    const assignedToken = await login('tadmin@example.com')
    const otherToken = await login('other-tadmin@example.com')

    const allowed = await request(`/api/v1/tournaments/${createdId}`, { token: assignedToken })
    const denied = await request(`/api/v1/tournaments/${createdId}`, { token: otherToken })
    const deniedWrite = await request(`/api/v1/tournaments/${createdId}`, {
      method: 'PATCH',
      token: otherToken,
      body: { venue: 'Other Hall' },
    })

    assert.equal(allowed.response.status, 200)
    assert.equal(denied.response.status, 403)
    assert.equal(deniedWrite.response.status, 403)
  })

  test('rejects scorekeeper and viewer write operations', async () => {
    const scorekeeperToken = await login('scorekeeper@example.com')
    const viewerToken = await login('viewer@example.com')

    const scorekeeperWrite = await request('/api/v1/tournaments', {
      method: 'POST',
      token: scorekeeperToken,
      body: tournamentPayload({ name: 'Scorekeeper Cup' }),
    })
    const viewerWrite = await request(`/api/v1/tournaments/${createdId}`, {
      method: 'PATCH',
      token: viewerToken,
      body: { venue: 'Viewer Hall' },
    })

    assert.equal(scorekeeperWrite.response.status, 403)
    assert.equal(viewerWrite.response.status, 403)
  })

  test('rejects assigning a non tournament-admin user', async () => {
    const token = await login('super@example.com')
    const viewer = await User.findOne({ email: 'viewer@example.com' })
    const { response, payload } = await request(`/api/v1/tournaments/${createdId}/admins`, {
      method: 'PATCH',
      token,
      body: { assignedAdminIds: [String(viewer._id)] },
    })
    assert.equal(response.status, 400)
    assert.match(payload.message, /Only tournament admins/)
  })

  test('rejects duplicate administrator assignments', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await request(`/api/v1/tournaments/${createdId}/admins`, {
      method: 'PATCH',
      token,
      body: { assignedAdminIds: [assignedAdminId, assignedAdminId] },
    })
    assert.equal(response.status, 400)
    assert.match(payload.message, /Duplicate/)
  })

  test('does not reset scoring configuration when updating unrelated fields', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await request(`/api/v1/tournaments/${createdId}`, {
      method: 'PATCH',
      token,
      body: { venue: 'Court Hall' },
    })
    assert.equal(response.status, 200)
    assert.equal(payload.tournament.venue, 'Court Hall')
    assert.equal(payload.tournament.scoringConfig.bestOf, 3)
    assert.equal(payload.tournament.scoringConfig.maximumPoints, 15)
  })

  test('creates a tournament with an uploaded PNG banner and serves the file', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await requestForm('/api/v1/tournaments', {
      token,
      form: tournamentFormData(
        { name: 'Banner Cup' },
        { buffer: PNG_1X1, type: 'image/png', name: 'cover.png' },
      ),
    })

    assert.equal(response.status, 201)
    assert.match(payload.tournament.bannerUrl, /^\/uploads\/tournaments\/.+\.png$/)

    const imageResponse = await fetch(`${baseUrl}${payload.tournament.bannerUrl}`)
    assert.equal(imageResponse.status, 200)
    assert.equal(imageResponse.headers.get('content-type'), 'image/png')
  })

  test('creates a tournament without an image', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await request('/api/v1/tournaments', {
      method: 'POST',
      token,
      body: tournamentPayload({ name: 'No Banner Open' }),
    })

    assert.equal(response.status, 201)
    assert.equal(payload.tournament.bannerUrl, '')
  })

  test('rejects an unsupported tournament image type', async () => {
    const token = await login('super@example.com')
    const { response, payload } = await requestForm('/api/v1/tournaments', {
      token,
      form: tournamentFormData(
        { name: 'Bad Banner Cup' },
        { buffer: Buffer.from('not-an-image'), type: 'text/plain', name: 'notes.txt' },
      ),
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /JPG, JPEG, PNG, or WEBP/)
  })

  test('rejects a tournament image larger than 5 MB', async () => {
    const token = await login('super@example.com')
    const oversized = Buffer.concat([PNG_1X1, Buffer.alloc(5 * 1024 * 1024)])
    const { response, payload } = await requestForm('/api/v1/tournaments', {
      token,
      form: tournamentFormData(
        { name: 'Huge Banner Cup' },
        { buffer: oversized, type: 'image/png', name: 'huge.png' },
      ),
    })

    assert.equal(response.status, 400)
    assert.match(payload.message, /5 MB/)
  })
})
