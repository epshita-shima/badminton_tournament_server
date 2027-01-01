import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { env } from './config/env.js'
import { connectDatabase } from './config/db.js'
import { UPLOADS_ROOT, ensureUploadDirectories } from './config/uploads.js'
import routes from './routes/index.js'
import { notFound } from './middleware/notFound.js'
import { errorHandler } from './middleware/errorHandler.js'

ensureUploadDirectories()

export const app = express()

app.disable('x-powered-by')
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
)
app.use(
  cors({
    origin: env.clientOrigin,
    credentials: true,
  }),
)
app.use(cookieParser())
app.use(express.json())
app.use(express.urlencoded({ extended: true }))
app.use('/uploads', express.static(UPLOADS_ROOT))

app.get('/', (_req, res) => {
  res.status(200).json({
    success: true,
    message: 'Badminton Tournament Management API',
    health: '/api/health',
    versionedHealth: '/api/v1/health',
  })
})

app.use('/api', async (_req, _res, next) => {
  try {
    await connectDatabase()
    next()
  } catch (error) {
    next(error)
  }
})
app.use('/api', routes)
app.use(notFound)
app.use(errorHandler)

export default app
