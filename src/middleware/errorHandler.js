import { env } from '../config/env.js'
import { logger } from '../utils/logger.js'

function formatValidationErrors(error) {
  return Object.values(error.errors || {}).map((item) => item.message)
}

export function errorHandler(error, _req, res, _next) {
  logger.error(error.message || 'Unhandled server error', env.isProduction ? undefined : error)

  if (error.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      message: 'Validation failed.',
      details: formatValidationErrors(error),
    })
  }

  if (error.name === 'CastError') {
    return res.status(400).json({
      success: false,
      message: 'Invalid identifier.',
    })
  }

  if (error.code === 11000) {
    const duplicatedFields = Object.keys(error.keyPattern || error.keyValue || {})
    return res.status(409).json({
      success: false,
      message: 'Duplicate value violates a unique constraint.',
      details: duplicatedFields,
    })
  }

  const statusCode = error.statusCode || 500
  const isOperational = Boolean(error.isOperational)
  const message =
    env.isProduction && !isOperational ? 'Internal server error' : error.message || 'Internal server error'

  const payload = {
    success: false,
    message,
  }

  if (!env.isProduction && error.details !== undefined) {
    payload.details = error.details
  }

  return res.status(statusCode).json(payload)
}
