import { createHash, randomBytes } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { env, assertAuthSecrets } from '../config/env.js'
import { durationToMs } from './duration.js'

export function hashToken(token) {
  return createHash('sha256').update(`${token}.${env.jwtRefreshSecret}`).digest('hex')
}

export function createRefreshTokenValue() {
  return randomBytes(48).toString('hex')
}

export function createTokenFamilyId() {
  return randomBytes(16).toString('hex')
}

export function signAccessToken(user) {
  assertAuthSecrets()

  return jwt.sign(
    {
      sub: String(user._id),
      role: user.role,
      tokenVersion: user.tokenVersion || 0,
    },
    env.jwtAccessSecret,
    { expiresIn: env.jwtAccessExpiresIn },
  )
}

export function verifyAccessToken(token) {
  assertAuthSecrets()
  return jwt.verify(token, env.jwtAccessSecret)
}

export function getRefreshTokenExpiryDate() {
  return new Date(Date.now() + durationToMs(env.jwtRefreshExpiresIn, 7 * 24 * 60 * 60 * 1000))
}

export function getRefreshCookieMaxAge() {
  return durationToMs(env.jwtRefreshExpiresIn, 7 * 24 * 60 * 60 * 1000)
}
