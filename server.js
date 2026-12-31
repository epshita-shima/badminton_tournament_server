import http from 'node:http'
import { app } from './src/app.js'
import { assertAuthSecrets, assertProductionEnv, env } from './src/config/env.js'
import { connectDatabase, disconnectDatabase } from './src/config/db.js'
import { closeSocketServer, initializeSocket } from './src/config/socket.js'
import { registerModels } from './src/models/index.js'
import { logger } from './src/utils/logger.js'

assertProductionEnv()
assertAuthSecrets()
registerModels()

const server = http.createServer(app)
initializeSocket(server)

async function startServer() {
  await connectDatabase()

  server.on('error', (error) => {
    logger.error('Backend server failed to start.', error)
    process.exit(1)
  })

  server.listen(env.port, () => {
    logger.info(`Backend listening on http://localhost:${env.port}`)
    logger.info(`Health check: http://localhost:${env.port}/api/health`)
    logger.info(`Versioned health check: http://localhost:${env.port}/api/v1/health`)
  })
}

async function shutdown(signal) {
  logger.info(`${signal} received. Shutting down gracefully.`)

  server.close(async () => {
    await closeSocketServer()
    await disconnectDatabase()
    process.exit(0)
  })
}

process.on('SIGINT', () => {
  shutdown('SIGINT')
})

process.on('SIGTERM', () => {
  shutdown('SIGTERM')
})

process.on('unhandledRejection', (error) => {
  logger.error('Unhandled promise rejection.', error)
})

startServer().catch((error) => {
  logger.error('Failed to start backend server.', error)
  process.exit(1)
})
