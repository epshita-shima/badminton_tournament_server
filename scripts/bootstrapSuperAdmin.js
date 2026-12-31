import { connectDatabase, disconnectDatabase } from '../src/config/db.js'
import { env } from '../src/config/env.js'
import { User } from '../src/models/User.js'
import { USER_ROLES } from '../src/constants/roles.js'
import { hashPassword } from '../src/utils/password.js'
import { logger } from '../src/utils/logger.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function readRequiredEnv(name) {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is required to bootstrap the Super Admin.`)
  }
  return value
}

function readBootstrapInput() {
  const name = readRequiredEnv('SUPER_ADMIN_NAME').trim()
  const email = readRequiredEnv('SUPER_ADMIN_EMAIL').trim().toLowerCase()
  const password = readRequiredEnv('SUPER_ADMIN_PASSWORD')

  if (!name) {
    throw new Error('SUPER_ADMIN_NAME is required to bootstrap the Super Admin.')
  }

  if (!EMAIL_PATTERN.test(email)) {
    throw new Error('SUPER_ADMIN_EMAIL must be a valid email address.')
  }

  if (password.length < 8) {
    throw new Error('SUPER_ADMIN_PASSWORD must be at least 8 characters.')
  }

  return { name, email, password }
}

async function bootstrapSuperAdmin() {
  if (!env.mongoUri) {
    throw new Error('MONGODB_URI is required to bootstrap the Super Admin.')
  }

  const { name, email, password } = readBootstrapInput()
  const connected = await connectDatabase()

  if (!connected) {
    throw new Error('Unable to connect to MongoDB. Super Admin bootstrap aborted.')
  }

  const existingSuperAdmin = await User.findOne({ role: USER_ROLES.SUPER_ADMIN })
  if (existingSuperAdmin) {
    logger.info('A Super Admin already exists. Bootstrap skipped.')
    return
  }

  const existingEmail = await User.findOne({ email })
  if (existingEmail) {
    throw new Error('A user with SUPER_ADMIN_EMAIL already exists.')
  }

  await User.create({
    name,
    email,
    passwordHash: await hashPassword(password),
    role: USER_ROLES.SUPER_ADMIN,
    isActive: true,
  })

  logger.info('Super Admin created.')
}

bootstrapSuperAdmin()
  .catch((error) => {
    logger.error(error.message || 'Super Admin bootstrap failed.')
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDatabase()
  })
