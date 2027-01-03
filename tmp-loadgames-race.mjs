import 'dotenv/config'
import mongoose from 'mongoose'
import { Game } from './src/models/Game.js'
import { ScoreEvent } from './src/models/ScoreEvent.js'
import { Match } from './src/models/Match.js'

await mongoose.connect(process.env.MONGODB_URI)
const match = await Match.findOne({ status: 'completed' }).select('_id')

function queryWithSession(query, session) {
  return session ? query.session(session) : query
}

async function loadGamesAndEvents(matchId, session) {
  const [games, events] = await Promise.all([
    queryWithSession(Game.find({ matchId }).sort({ gameNumber: 1 }), session),
    queryWithSession(ScoreEvent.find({ matchId }).sort({ recordedAt: 1, _id: 1 }), session),
  ])
  return { games: games.length, events: events.length }
}

const results = []
for (let i = 0; i < 8; i += 1) {
  const session = await mongoose.startSession()
  try {
    const value = await session.withTransaction(async () => loadGamesAndEvents(match._id, session))
    results.push({ ok: true, value })
  } catch (error) {
    results.push({ ok: false, message: error.message, code: error.code })
  } finally {
    await session.endSession()
  }
}

console.log(JSON.stringify({ matchId: String(match._id), fail: results.filter((row) => !row.ok).length, results }, null, 2))
await mongoose.disconnect()
