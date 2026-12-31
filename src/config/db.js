import mongoose from 'mongoose'
import { env } from './env.js'
import { logger } from '../utils/logger.js'

let listenersAttached = false

function attachConnectionListeners() {
  if (listenersAttached) {
    return
  }

  mongoose.connection.on('connected', () => {
    logger.info('MongoDB connection established.')
  })

  mongoose.connection.on('error', (error) => {
    logger.error('MongoDB connection error.', error)
  })

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected.')
  })

  listenersAttached = true
}

export async function connectDatabase() {
  if (!env.mongoUri) {
    if (env.isProduction) {
      throw new Error('MONGODB_URI is required in production.')
    }

    logger.warn('MONGODB_URI is not set. Skipping MongoDB connection.')
    return false
  }

  mongoose.set('strictQuery', true)
  attachConnectionListeners()

  try {
    await mongoose.connect(env.mongoUri, {
      serverSelectionTimeoutMS: 5000,
    })
    return true
  } catch (error) {
    logger.error('MongoDB connection failed.', error)

    if (env.isProduction) {
      throw new Error('Unable to connect to MongoDB in production.')
    }

    logger.warn('The API will continue without a database in non-production mode.')
    return false
  }
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState === 0) {
    return
  }

  await mongoose.disconnect()
  logger.info('MongoDB connection closed.')
}

export function getDatabaseStatus() {
  const states = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  }

  return states[mongoose.connection.readyState] ?? 'unknown'
}
