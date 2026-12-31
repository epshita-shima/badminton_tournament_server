import mongoose from 'mongoose'
import { AppError } from '../utils/AppError.js'
import { logger } from '../utils/logger.js'

/**
 * MongoDB multi-document transactions require a replica set or another
 * transaction-capable deployment, such as MongoDB Atlas.
 * A standalone local mongod instance cannot run these transactions.
 */
export function isTransactionUnsupported(error) {
  return /Transaction numbers are only allowed|replica set|mongos|Transactions are not supported/i.test(
    error?.message || '',
  )
}

export async function withTransaction(work) {
  if (mongoose.connection.readyState !== 1) {
    throw new AppError('Database connection is required to start a transaction.', 503)
  }

  const session = await mongoose.startSession()

  try {
    let result

    await session.withTransaction(async () => {
      result = await work(session)
    })

    return result
  } catch (error) {
    logger.error('MongoDB transaction failed.', error)
    throw error
  } finally {
    await session.endSession()
  }
}

export async function withSafeTransaction(work) {
  try {
    return await withTransaction(work)
  } catch (error) {
    if (isTransactionUnsupported(error)) {
      logger.error('MongoDB transactions are unavailable; using compensating rollback.', error)
      return work(null)
    }
    throw error
  }
}
