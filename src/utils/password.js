import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const KEY_LENGTH = 64

export async function hashPassword(plainTextPassword) {
  if (typeof plainTextPassword !== 'string' || plainTextPassword.length < 8) {
    throw new Error('Password must be a string with at least 8 characters.')
  }

  const salt = randomBytes(16).toString('hex')
  const derivedKey = await scrypt(plainTextPassword, salt, KEY_LENGTH)

  return `${salt}:${derivedKey.toString('hex')}`
}

export async function verifyPassword(plainTextPassword, passwordHash) {
  if (!plainTextPassword || !passwordHash || !passwordHash.includes(':')) {
    return false
  }

  const [salt, storedKey] = passwordHash.split(':')
  const derivedKey = await scrypt(plainTextPassword, salt, KEY_LENGTH)
  const storedBuffer = Buffer.from(storedKey, 'hex')

  if (storedBuffer.length !== derivedKey.length) {
    return false
  }

  return timingSafeEqual(storedBuffer, derivedKey)
}
