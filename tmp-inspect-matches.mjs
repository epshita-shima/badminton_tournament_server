import 'dotenv/config'
import mongoose from 'mongoose'

await mongoose.connect(process.env.MONGODB_URI)
const Match = mongoose.connection.collection('matches')
const Game = mongoose.connection.collection('games')
const ScoreEvent = mongoose.connection.collection('scoreevents')
const matches = await Match.find(
  {},
  { projection: { matchNumber: 1, status: 1, stage: 1, bracketKey: 1, fixtureKey: 1, winnerTeamId: 1, startedAt: 1, completedAt: 1, updatedAt: 1 } },
)
  .sort({ updatedAt: -1 })
  .limit(25)
  .toArray()

const ids = matches.map((match) => match._id)
const games = await Game.find({ matchId: { $in: ids } })
  .project({ matchId: 1, gameNumber: 1, status: 1, teamAScore: 1, teamBScore: 1, autoAwarded: 1 })
  .toArray()
const eventCounts = await ScoreEvent.aggregate([
  { $match: { matchId: { $in: ids } } },
  { $group: { _id: '$matchId', count: { $sum: 1 } } },
]).toArray()

const gamesByMatch = new Map()
for (const game of games) {
  const key = String(game.matchId)
  if (!gamesByMatch.has(key)) gamesByMatch.set(key, [])
  gamesByMatch.get(key).push({
    n: game.gameNumber,
    status: game.status,
    score: `${game.teamAScore}-${game.teamBScore}`,
    auto: Boolean(game.autoAwarded),
  })
}
const eventsByMatch = new Map(eventCounts.map((row) => [String(row._id), row.count]))

console.log(
  JSON.stringify(
    matches.map((match) => ({
      id: String(match._id),
      num: match.matchNumber,
      status: match.status,
      stage: match.stage || null,
      bracket: match.bracketKey || null,
      fixture: match.fixtureKey || null,
      winner: Boolean(match.winnerTeamId),
      events: eventsByMatch.get(String(match._id)) || 0,
      games: (gamesByMatch.get(String(match._id)) || []).sort((a, b) => a.n - b.n),
    })),
    null,
    2,
  ),
)

await mongoose.disconnect()
