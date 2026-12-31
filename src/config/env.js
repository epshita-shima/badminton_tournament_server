import dotenv from 'dotenv'

dotenv.config()

const requiredInProduction = [
  'MONGODB_URI',
  'CLIENT_ORIGIN',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
]

function readEnv(name, fallback = '') {
  const value = process.env[name]
  return value === undefined || value === '' ? fallback : value
}

function readBoolean(name, fallback = false) {
  const value = readEnv(name)
  if (value === '') {
    return fallback
  }

  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase())
}

export const env = {
  nodeEnv: readEnv('NODE_ENV', 'development'),
  port: Number(readEnv('PORT', '5001')),
  clientOrigin: readEnv('CLIENT_URL', readEnv('CLIENT_ORIGIN', 'http://localhost:5174')),
  mongoUri: readEnv('MONGODB_URI'),
  jwtAccessSecret: readEnv('JWT_ACCESS_SECRET'),
  jwtRefreshSecret: readEnv('JWT_REFRESH_SECRET'),
  jwtAccessExpiresIn: readEnv('JWT_ACCESS_EXPIRES_IN', '15m'),
  jwtRefreshExpiresIn: readEnv('JWT_REFRESH_EXPIRES_IN', '7d'),
  cookieSecure: readBoolean('COOKIE_SECURE', readEnv('NODE_ENV', 'development') === 'production'),
  cookieSameSite: readEnv('COOKIE_SAME_SITE', 'lax'),
  cookieName: readEnv('REFRESH_COOKIE_NAME', 'btm_refresh_token'),
  loginRateLimitWindowMs: Number(readEnv('LOGIN_RATE_LIMIT_WINDOW_MS', '900000')),
  loginRateLimitMax: Number(readEnv('LOGIN_RATE_LIMIT_MAX', '10')),
  isProduction: readEnv('NODE_ENV', 'development') === 'production',
  isTest: readEnv('NODE_ENV', 'development') === 'test',
}

export function assertProductionEnv() {
  if (!env.isProduction) {
    return
  }

  const missing = requiredInProduction.filter((name) => !readEnv(name))

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  }
}

export function assertAuthSecrets() {
  if (!env.jwtAccessSecret || !env.jwtRefreshSecret) {
    throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET are required for authentication.')
  }
}
