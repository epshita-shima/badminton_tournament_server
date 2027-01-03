import 'dotenv/config'
import mongoose from 'mongoose'

await mongoose.connect(process.env.MONGODB_URI)
const matchId = new mongoose.Types.ObjectId('6b367bf61f711d82e5fc63a2')
const Game = mongoose.connection.collection('games')
const ScoreEvent = mongoose.connection.collection('scoreevents')
const Match = mongoose.connection.collection('matches')

const match = await Match.findOne(
  { _id: matchId },
  { projection: { status: 1, winnerTeamId: 1, completedAt: 1, startedAt: 1, teamA: 1, teamB: 1, teamATotalPoints: 1, teamBTotalPoints: 1 } },
)
const games = await Game.find({ matchId }).sort({ gameNumber: 1 }).toArray()
const events = await ScoreEvent.find({ matchId }).sort({ recordedAt: 1, _id: 1 }).toArray()

const gameById = new Map(games.map((game) => [String(game._id), game.gameNumber]))
const summary = events.map((event, index) => ({
  i: index + 1,
  type: event.eventType,
  game: gameById.get(String(event.gameId)),
  team: String(event.teamId) === String(match.teamA) ? 'A' : String(event.teamId) === String(match.teamB) ? 'B' : '?',
  pointNumber: event.pointNumber,
  clientEventId: event.clientEventId ? 'yes' : 'no',
  related: event.relatedEventId ? String(event.relatedEventId) : null,
  at: event.recordedAt,
}))

const lastByGame = {}
for (const game of games) {
  const gameEvents = events.filter((event) => String(event.gameId) === String(game._id))
  lastByGame[game.gameNumber] = gameEvents.slice(-6).map((event) => ({
    type: event.eventType,
    pointNumber: event.pointNumber,
    team: String(event.teamId) === String(match.teamA) ? 'A' : 'B',
    at: event.recordedAt,
  }))
}

console.log(
  JSON.stringify(
    {
      status: match.status,
      totals: [match.teamATotalPoints, match.teamBTotalPoints],
      completedAt: match.completedAt,
      eventCount: events.length,
      types: events.reduce((acc, event) => {
        acc[event.eventType] = (acc[event.eventType] || 0) + 1
        return acc
      }, {}),
      lastByGame,
      lastEvents: summary.slice(-12),
    },
    null,
    2,
  ),
)

await mongoose.disconnect()
