import { Game } from '../models/Game.js'
import { GAME_STATUSES } from '../constants/statuses.js'

function sessionOption(session) {
  return session ? { session } : {}
}

export async function ensureMatchSetSlots(matchId, bestOf = 3, session = null) {
  const limit = Math.max(1, Number(bestOf) || 3)
  const existing = await Game.find({ matchId }).select('gameNumber').session(session || null).lean()
  const present = new Set(existing.map((game) => game.gameNumber))

  for (let gameNumber = 1; gameNumber <= limit; gameNumber += 1) {
    if (present.has(gameNumber)) {
      continue
    }

    try {
      await Game.create(
        [
          {
            matchId,
            gameNumber,
            status: GAME_STATUSES.PENDING,
            teamAScore: 0,
            teamBScore: 0,
          },
        ],
        sessionOption(session),
      )
    } catch (error) {
      if (error?.code !== 11000) {
        throw error
      }
    }
  }
}
