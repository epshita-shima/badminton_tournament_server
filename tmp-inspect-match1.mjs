import 'dotenv/config'
import mongoose from 'mongoose'

await mongoose.connect(process.env.MONGODB_URI)
const ids = ['6b36e8add7c0f9e5bf6d3e07', '6b3695f7ffd6e37f86bcdf92']
const Game = mongoose.connection.collection('games')
const ScoreEvent = mongoose.connection.collection('scoreevents')
const Match = mongoose.connection.collection('matches')

for (const id of ids) {
  const matchId = new mongoose.Types.ObjectId(id)
  const match = await Match.findOne({ _id: matchId }, { projection: { matchNumber: 1, status: 1, teamA: 1, teamB: 1, completedAt: 1 } })
  const games = await Game.find({ matchId }).sort({ gameNumber: 1 }).toArray()
  const events = await ScoreEvent.find({ matchId }).sort({ recordedAt: 1, _id: 1 }).toArray()
  const gamesOut = games.map((game) => {
    const gameEvents = events.filter((event) => String(event.gameId) === String(game._id))
    const last = gameEvents.at(-1)
    return {
      n: game.gameNumber,
      stored: `${game.teamAScore}-${game.teamBScore}`,
      status: game.status,
      events: gameEvents.length,
      lastAt: last?.recordedAt || null,
      lastType: last?.eventType || null,
    }
  })
  console.log(JSON.stringify({ id, num: match.matchNumber, status: match.status, completedAt: match.completedAt, games: gamesOut, events: events.length }))
}

await mongoose.disconnect()
