export const TOURNAMENT_STATUSES = Object.freeze({
  DRAFT: 'draft',
  UPCOMING: 'upcoming',
  REGISTRATION: 'registration',
  ONGOING: 'ongoing',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
})

export const TOURNAMENT_MANAGED_STATUS_VALUES = Object.freeze([
  TOURNAMENT_STATUSES.DRAFT,
  TOURNAMENT_STATUSES.UPCOMING,
  TOURNAMENT_STATUSES.ONGOING,
  TOURNAMENT_STATUSES.COMPLETED,
  TOURNAMENT_STATUSES.CANCELLED,
])

export const TOURNAMENT_READ_ONLY_STATUSES = Object.freeze([
  TOURNAMENT_STATUSES.COMPLETED,
  TOURNAMENT_STATUSES.CANCELLED,
])

export const TEAM_REGISTRATION_STATUSES = Object.freeze({
  REGISTERED: 'registered',
  WITHDRAWN: 'withdrawn',
  DISQUALIFIED: 'disqualified',
})

export const TEAM_QUALIFICATION_STATUSES = Object.freeze({
  PENDING: 'pending',
  QUALIFIED: 'qualified',
  ELIMINATED: 'eliminated',
  WITHDRAWN: 'withdrawn',
})

export const TEAM_QUALIFICATION_ACTION_STATUSES = Object.freeze([
  TEAM_QUALIFICATION_STATUSES.QUALIFIED,
  TEAM_QUALIFICATION_STATUSES.ELIMINATED,
  TEAM_QUALIFICATION_STATUSES.WITHDRAWN,
])

export const MATCH_STATUSES = Object.freeze({
  SCHEDULED: 'scheduled',
  READY: 'ready',
  LIVE: 'live',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
})

export const COURT_STATUSES = Object.freeze({
  ACTIVE: 'active',
  INACTIVE: 'inactive',
})

export const GAME_STATUSES = Object.freeze({
  PENDING: 'pending',
  READY: 'ready',
  LIVE: 'live',
  COMPLETED: 'completed',
  NOT_REQUIRED: 'not_required',
})

export const SERIES_STATUSES = Object.freeze({
  SCHEDULED: 'scheduled',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
})

export const SERIES_MATCH_COUNT = 3
export const SERIES_WIN_POINTS = 3
export const MATCH_WIN_POINTS = 3

export const TOURNAMENT_STATUS_VALUES = Object.freeze(Object.values(TOURNAMENT_STATUSES))
export const TEAM_REGISTRATION_STATUS_VALUES = Object.freeze(Object.values(TEAM_REGISTRATION_STATUSES))
export const TEAM_QUALIFICATION_STATUS_VALUES = Object.freeze(Object.values(TEAM_QUALIFICATION_STATUSES))
export const MATCH_STATUS_VALUES = Object.freeze(Object.values(MATCH_STATUSES))
export const GAME_STATUS_VALUES = Object.freeze(Object.values(GAME_STATUSES))
export const COURT_STATUS_VALUES = Object.freeze(Object.values(COURT_STATUSES))
export const SERIES_STATUS_VALUES = Object.freeze(Object.values(SERIES_STATUSES))
