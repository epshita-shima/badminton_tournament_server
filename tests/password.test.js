import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashPassword, verifyPassword } from '../src/utils/password.js'

test('stores a hash instead of the plain-text password', async () => {
  const password = 'court-side-pass'
  const passwordHash = await hashPassword(password)

  assert.notEqual(passwordHash, password)
  assert.equal(passwordHash.includes(password), false)
  assert.equal(await verifyPassword(password, passwordHash), true)
  assert.equal(await verifyPassword('wrong-password', passwordHash), false)
})
