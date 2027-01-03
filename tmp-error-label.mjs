import 'dotenv/config'
import mongoose from 'mongoose'
import { Game } from './src/models/Game.js'
import { ScoreEvent } from './src/models/ScoreEvent.js'

await mongoose.connect(process.env.MONGODB_URI)
const session = await mongoose.startSession()
try {
  await session.withTransaction(async () => {
    await Promise.all([
      Game.find({}).limit(1).session(session),
      ScoreEvent.find({}).limit(1).session(session),
    ])
  })
  console.log(JSON.stringify({ ok: true }))
} catch (error) {
  console.log(
    JSON.stringify({
      ok: false,
      name: error.name,
      code: error.code,
      message: error.message,
      labels: error.errorLabels || null,
      hasTransient: typeof error.hasErrorLabel === 'function' ? error.hasErrorLabel('TransientTransactionError') : null,
    }),
  )
} finally {
  await session.endSession()
  await mongoose.disconnect()
}
