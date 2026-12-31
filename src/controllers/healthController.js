import { env } from '../config/env.js'
import { getDatabaseStatus } from '../config/db.js'
import { sendSuccess } from '../utils/apiResponse.js'

export function getHealth(_req, res) {
  return sendSuccess(res, {
    status: 'ok',
    service: 'badminton-tournament-backend',
    environment: env.nodeEnv,
    database: getDatabaseStatus(),
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  })
}
