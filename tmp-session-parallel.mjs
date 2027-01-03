import 'dotenv/config'
import mongoose from 'mongoose'
import { Game } from './src/models/Game.js'
import { ScoreEvent } from './src/models/ScoreEvent.js'

await mongoose.connect(process.env.MONGODB_URI)
const session = await mongoose.startSession()

async function runParallel(times) {
  const errors = []
  for (let i = 0; i < times; i += 1) {
    try {
      await session.withTransaction(async () => {
        await Promise.all([
          Game.find({}).limit(1).session(session),
          ScoreEvent.find({}).limit(1).session(session),
        ])
      })
    } catch (error) {
      errors.push({ name: error.name, message: error.message, code: error.code })
    }
  }
  return errors
}

const parallelErrors = await runParallel(20)

let sequentialError = null
try {
  await session.withTransaction(async () => {
    await Game.find({}).limit(1).session(session)
    await ScoreEvent.find({}).limit(1).session(session)
  })
} catch (error) {
  sequentialError = { name: error.name, message: error.message, code: error.code }
}

console.log(JSON.stringify({ parallelErrorCount: parallelErrors.length, firstParallelError: parallelErrors[0] || null, sequentialError }, null, 2))
await session.endSession()
await mongoose.disconnect()
