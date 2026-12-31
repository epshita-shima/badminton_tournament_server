import { TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { formatDateOnly } from '../utils/dateOnly.js'

const CLOSED_STATUSES = [
  TOURNAMENT_STATUSES.ONGOING,
  TOURNAMENT_STATUSES.COMPLETED,
  TOURNAMENT_STATUSES.CANCELLED,
]

export function getTodayDateOnly(now = new Date()) {
  return formatDateOnly(now)
}

export function isTournamentRegistrationOpen(tournament, today = getTodayDateOnly()) {
  if (!tournament || CLOSED_STATUSES.includes(tournament.status)) {
    return false
  }

  const start = formatDateOnly(tournament.registrationStartDate)
  const end = formatDateOnly(tournament.registrationEndDate)

  if (start && today < start) {
    return false
  }

  if (end && today > end) {
    return false
  }

  return true
}

export function getRegistrationClosedReason(tournament, today = getTodayDateOnly()) {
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

  const start = formatDateOnly(tournament.registrationStartDate)
  const end = formatDateOnly(tournament.registrationEndDate)

  if (start && today < start) {
    return `Registration opens on ${start}.`
  }

  if (end && today > end) {
    return `Registration closed on ${end}.`
  }

  return ''
}
