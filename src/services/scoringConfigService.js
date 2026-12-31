import { DEFAULT_SCORING_CONFIG, SCORING_SYSTEMS } from '../constants/scoring.js'
import { AppError } from '../utils/AppError.js'

export function normalizeScoringConfig() {
  return { ...DEFAULT_SCORING_CONFIG }
}

export function validateScoringConfig(config = {}) {
  const normalized = {
    ...DEFAULT_SCORING_CONFIG,
    ...config,
    bestOf: DEFAULT_SCORING_CONFIG.bestOf,
    pointsPerGame: DEFAULT_SCORING_CONFIG.pointsPerGame,
    winBy: DEFAULT_SCORING_CONFIG.winBy,
    winByTwo: DEFAULT_SCORING_CONFIG.winByTwo,
    maximumPoints: DEFAULT_SCORING_CONFIG.maximumPoints,
    scoringSystem: SCORING_SYSTEMS.RALLY_POINT,
  }

  if (normalized.scoringSystem !== SCORING_SYSTEMS.RALLY_POINT) {
    throw new AppError('scoringSystem must be rally_point.', 400)
  }

  return normalized
}

export function mergeScoringConfig() {
  return validateScoringConfig(DEFAULT_SCORING_CONFIG)
}
