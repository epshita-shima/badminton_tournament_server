import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Tournament } from '../models/Tournament.js'
import { DEFAULT_SCORING_CONFIG } from '../constants/scoring.js'
import { AppError } from '../utils/AppError.js'
import { assertValidObjectId } from '../validators/objectId.js'

export async function assertGameIntegrity({ matchId, gameNumber, excludeGameId }) {
  assertValidObjectId(matchId, 'matchId')

  if (!Number.isInteger(gameNumber) || gameNumber < 1) {
    throw new AppError('gameNumber must be a positive integer.', 400)
  }

  const match = await Match.findById(matchId).lean()
  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  const tournament = await Tournament.findById(match.tournamentId).lean()
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  const bestOf = tournament.scoringConfig?.bestOf || DEFAULT_SCORING_CONFIG.bestOf
  if (gameNumber > bestOf) {
    throw new AppError(`A match cannot contain more than ${bestOf} games.`, 400)
  }

  const duplicateQuery = { matchId, gameNumber }
  if (excludeGameId) {
    duplicateQuery._id = { $ne: excludeGameId }
  }

  const duplicateGame = await Game.findOne(duplicateQuery).lean()
  if (duplicateGame) {
    throw new AppError('A game number cannot be duplicated for the same match.', 409)
  }

  return { match, tournament, bestOf }
}
