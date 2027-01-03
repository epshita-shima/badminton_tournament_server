import 'dotenv/config'
import mongoose from 'mongoose'
import { Game } from './src/models/Game.js'
import { ScoreEvent } from './src/models/ScoreEvent.js'

await mongoose.connect(process.env.MONGODB_URI)

async function once(parallel) {
  const session = await mongoose.startSession()
  try {
    await session.withTransaction(async () => {
      if (parallel) {
        await Promise.all([
          Game.find({}).limit(1).session(session),
          ScoreEvent.find({}).limit(1).session(session),
        ])
      } else {
        await Game.find({}).limit(1).session(session)
        await ScoreEvent.find({}).limit(1).session(session)
      }
    })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      message: error.message,
      code: error.code,
      labels: error.errorLabels || [...(error.errorLabelSet || [])],
    }
  } finally {
    await session.endSession()
  }
}

const parallel = []
for (let i = 0; i < 10; i += 1) parallel.push(await once(true))
const sequential = []
for (let i = 0; i < 3; i += 1) sequential.push(await once(false))

console.log(
  JSON.stringify(
    {
      parallelFail: parallel.filter((row) => !row.ok).length,
      parallelSample: parallel[0],
      sequentialFail: sequential.filter((row) => !row.ok).length,
    },
    null,
    2,
  ),
)

await mongoose.disconnect()
