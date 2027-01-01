import { TOURNAMENT_STATUSES } from '../constants/statuses.js'

const CLOSED_STATUSES = [
  TOURNAMENT_STATUSES.ONGOING,
  TOURNAMENT_STATUSES.COMPLETED,
  TOURNAMENT_STATUSES.CANCELLED,
]

/** Registration is open until the tournament starts, is completed, or is cancelled. */
export function isTournamentRegistrationOpen(tournament) {
  return Boolean(tournament) && !CLOSED_STATUSES.includes(tournament.status)
}

export function getRegistrationClosedReason(tournament) {
  if (!tournament) {
    return 'Tournament not found.'
  }

  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED) {
    return 'Registration is closed because this tournament is cancelled.'
  }

  if (tournament.status === TOURNAMENT_STATUSES.COMPLETED) {
    return 'Registration is closed because this tournament is completed.'
  }

  if (tournament.status === TOURNAMENT_STATUSES.ONGOING) {
    return 'Registration is closed because this tournament is already ongoing.'
  }

  return ''
}
