import 'dotenv/config'
import mongoose from 'mongoose'

await mongoose.connect(process.env.MONGODB_URI)
const matchId = new mongoose.Types.ObjectId('6b367bf61f711d82e5fc63a2')
const Game = mongoose.connection.collection('games')
const ScoreEvent = mongoose.connection.collection('scoreevents')
const Match = mongoose.connection.collection('matches')

const match = await Match.findOne({ _id: matchId }, { projection: { teamA: 1, teamB: 1 } })
const games = await Game.find({ matchId }).sort({ gameNumber: 1 }).toArray()
const events = await ScoreEvent.find({ matchId }).sort({ recordedAt: 1, _id: 1 }).toArray()

function activeScore(gameEvents) {
  const active = []
  const byId = new Map()
  for (const event of gameEvents) {
    if (event.eventType === 'point') {
      byId.set(String(event._id), event)
    } else if (event.eventType === 'undo' || event.eventType === 'correction') {
      byId.delete(String(event.relatedEventId))
      if (event.eventType === 'correction') byId.set(String(event._id), event)
    }
  }
  const activeEvents = [...byId.values()]
  return {
    a: activeEvents.filter((event) => String(event.teamId) === String(match.teamA)).length,
    b: activeEvents.filter((event) => String(event.teamId) === String(match.teamB)).length,
    n: activeEvents.length,
  }
}

const report = games.map((game) => {
  const gameEvents = events.filter((event) => String(event.gameId) === String(game._id))
  let running = []
  const timeline = gameEvents.map((event) => {
    running.push(event)
    return {
      type: event.eventType,
      pointNumber: event.pointNumber,
      team: String(event.teamId) === String(match.teamA) ? 'A' : 'B',
      score: activeScore(running),
      at: event.recordedAt,
    }
  })
  return {
    game: game.gameNumber,
    stored: `${game.teamAScore}-${game.teamBScore}`,
    status: game.status,
    events: gameEvents.length,
    timeline,
  }
})

console.log(JSON.stringify(report, null, 2))
await mongoose.disconnect()
