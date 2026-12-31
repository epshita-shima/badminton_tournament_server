import { DEFAULT_SCORING_CONFIG } from '../constants/scoring.js'
import { AppError } from '../utils/AppError.js'

export function resolveScoringConfig() {
  return { ...DEFAULT_SCORING_CONFIG }
}

export function gamesNeededToWin(bestOf = DEFAULT_SCORING_CONFIG.bestOf) {
  return Math.ceil(Number(bestOf) / 2)
}

export function isGameComplete(teamAScore, teamBScore, config = DEFAULT_SCORING_CONFIG) {
  const high = Math.max(teamAScore, teamBScore)
  return high >= config.pointsPerGame && teamAScore !== teamBScore
}

export function getGameWinnerSide(teamAScore, teamBScore, config = DEFAULT_SCORING_CONFIG) {
  if (!isGameComplete(teamAScore, teamBScore, config)) {
    return null
  }

  return teamAScore > teamBScore ? 'A' : 'B'
}

export function assertPointAllowed(teamAScore, teamBScore, config = DEFAULT_SCORING_CONFIG) {
  if (isGameComplete(teamAScore, teamBScore, config)) {
    throw new AppError('This set is already complete.', 409)
  }

  if (teamAScore >= config.maximumPoints || teamBScore >= config.maximumPoints) {
    throw new AppError(`A set cannot exceed ${config.maximumPoints} points.`, 409)
  }
}
