import { env } from '../config/env.js'
import { getRefreshCookieMaxAge } from './tokens.js'

export function getRefreshCookieOptions() {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: env.cookieSameSite,
    path: '/api/v1/auth',
    maxAge: getRefreshCookieMaxAge(),
  }
}

export function setRefreshTokenCookie(res, refreshToken) {
  res.cookie(env.cookieName, refreshToken, getRefreshCookieOptions())
}

export function clearRefreshTokenCookie(res) {
  res.clearCookie(env.cookieName, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: env.cookieSameSite,
    path: '/api/v1/auth',
  })
}
