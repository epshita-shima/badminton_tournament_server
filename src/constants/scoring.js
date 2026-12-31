export const SCORING_SYSTEMS = Object.freeze({
  RALLY_POINT: 'rally_point',
})

export const DEFAULT_SCORING_CONFIG = Object.freeze({
  bestOf: 3,
  pointsPerGame: 15,
  winByTwo: false,
  winBy: 1,
  maximumPoints: 15,
  scoringSystem: SCORING_SYSTEMS.RALLY_POINT,
})

export const SCORE_EVENT_TYPES = Object.freeze({
  POINT: 'point',
  UNDO: 'undo',
  CORRECTION: 'correction',
})

export const SCORE_EVENT_ACTIONS = Object.freeze({
  POINT_AWARDED: 'point_awarded',
  POINT_UNDONE: 'point_undone',
  POINT_CORRECTED: 'point_corrected',
})

export const SCORE_EVENT_TYPE_VALUES = Object.freeze(Object.values(SCORE_EVENT_TYPES))
export const SCORE_EVENT_ACTION_VALUES = Object.freeze(Object.values(SCORE_EVENT_ACTIONS))
