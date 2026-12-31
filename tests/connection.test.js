import assert from 'node:assert/strict'
import { test } from 'node:test'

test('database connection behavior', { timeout: 15000 }, async () => {
  process.env.NODE_ENV = 'production'
  process.env.MONGODB_URI = ''
  process.env.CLIENT_ORIGIN = 'http://localhost:5174'

  const { assertProductionEnv } = await import(`../src/config/env.js?production=${Date.now()}`)
  assert.throws(() => assertProductionEnv(), /MONGODB_URI/)

  process.env.NODE_ENV = 'development'
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/badminton_tournament_dev'

  const { connectDatabase, disconnectDatabase } = await import(`../src/config/db.js?local=${Date.now()}`)
  const connected = await connectDatabase()

  assert.equal(connected, false)
  await disconnectDatabase()
})
