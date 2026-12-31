import { MATCH_STATUS_VALUES, MATCH_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { parseDateOnly } from '../utils/dateOnly.js'
import { isValidObjectId } from '../utils/objectId.js'

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

function requiredObjectId(value, fieldName) {
  if (!isValidObjectId(value)) {
    throw new AppError(`A valid ${fieldName} is required.`, 400)
  }
  return String(value)
}

export function validateStartTime(value) {
  const startTime = String(value || '').trim()
  if (!TIME_PATTERN.test(startTime)) {
    throw new AppError('Start time must use HH:mm format.', 400)
  }
  return startTime
}

export function validateMatchNotes(value) {
  if (value === undefined || value === null) {
    return ''
  }

  const notes = String(value).trim()
  if (notes.length > 500) {
    throw new AppError('Match notes cannot exceed 500 characters.', 400)
  }
  return notes
}

export function validateCreateMatchInput(payload = {}) {
  const tournamentId = requiredObjectId(payload.tournamentId, 'tournament')
  const teamA = requiredObjectId(payload.teamA, 'Team A')
  const teamB = requiredObjectId(payload.teamB, 'Team B')

  if (teamA === teamB) {
    throw new AppError('A team cannot play against itself.', 400)
  }

  const matchDate = parseDateOnly(payload.matchDate, 'Match date')
  const startTime = validateStartTime(payload.startTime)
  const notes = validateMatchNotes(payload.notes)

  let matchNumber
  if (payload.matchNumber !== undefined && payload.matchNumber !== null && payload.matchNumber !== '') {
    matchNumber = Number(payload.matchNumber)
    if (!Number.isInteger(matchNumber) || matchNumber < 1) {
      throw new AppError('Match number must be a positive integer.', 400)
    }
  }

  return {
    tournamentId,
    teamA,
    teamB,
    matchDate,
    startTime,
    notes,
    ...(matchNumber ? { matchNumber } : {}),
  }
}

export function validateUpdateMatchInput(payload = {}) {
  const updates = {}

  if (payload.teamA !== undefined) {
    updates.teamA = requiredObjectId(payload.teamA, 'Team A')
  }

  if (payload.teamB !== undefined) {
    updates.teamB = requiredObjectId(payload.teamB, 'Team B')
  }

  if (payload.matchDate !== undefined) {
    updates.matchDate = parseDateOnly(payload.matchDate, 'Match date')
  }

  if (payload.startTime !== undefined) {
    updates.startTime = validateStartTime(payload.startTime)
  }

  if (payload.notes !== undefined) {
    updates.notes = validateMatchNotes(payload.notes)
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid match fields were provided.', 400)
  }

  return updates
}

export function validateMatchAssignmentInput(payload = {}, { requireCourt = false } = {}) {
  const assignment = {}

  if (payload.courtId !== undefined && payload.courtId !== null && payload.courtId !== '') {
    assignment.courtId = requiredObjectId(payload.courtId, 'court')
  } else if (requireCourt) {
    throw new AppError('A valid court is required.', 400)
  }

  if (payload.assignedScorekeeperId !== undefined) {
    if (payload.assignedScorekeeperId === null || payload.assignedScorekeeperId === '') {
      assignment.assignedScorekeeperId = null
    } else {
      assignment.assignedScorekeeperId = requiredObjectId(payload.assignedScorekeeperId, 'scorekeeper')
    }
  }

  if (payload.courtId === undefined && payload.assignedScorekeeperId === undefined) {
    throw new AppError('Court or scorekeeper assignment is required.', 400)
  }

  return assignment
}

export function validateMatchStatusInput(payload = {}) {
  const status = String(payload.status || '').trim()
  if (!MATCH_STATUS_VALUES.includes(status)) {
    throw new AppError('Invalid match status.', 400)
  }

  if (status === MATCH_STATUSES.LIVE || status === MATCH_STATUSES.COMPLETED) {
    throw new AppError('Live and completed statuses are controlled by live scoring.', 400)
  }

  return { status }
}
