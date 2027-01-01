import { MATCH_STATUS_VALUES, MATCH_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { parseDateOnly } from '../utils/dateOnly.js'
import { isValidObjectId } from '../utils/objectId.js'
import { validateGroupAssignment } from './groupValidators.js'
import { validateRequiredMatchNumber } from '../utils/matchNumber.js'

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

function requiredObjectId(value, fieldName) {
  if (!isValidObjectId(value)) {
    throw new AppError(`A valid ${fieldName} is required.`, 400)
  }
  return String(value)
}

function optionalObjectId(value, fieldName) {
  if (value === undefined || value === null || value === '') {
    return null
  }
  return requiredObjectId(value, fieldName)
}

function validateStage(value, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) {
      throw new AppError('Match stage must be league or knockout.', 400)
    }
    return undefined
  }
  const stage = String(value).trim()
  if (!['league', 'knockout'].includes(stage)) {
    throw new AppError('Match stage must be league or knockout.', 400)
  }
  return stage
}

function validateDuration(value) {
  if (value === undefined || value === null || value === '') {
    return undefined
  }
  const duration = Number(value)
  if (!Number.isInteger(duration) || duration < 1 || duration > 240) {
    throw new AppError('Match duration must be a whole number of minutes from 1 to 240.', 400)
  }
  return duration
}

function validateRoundName(value) {
  if (value === undefined || value === null) {
    return undefined
  }
  const roundName = String(value).trim()
  if (roundName.length > 60) {
    throw new AppError('Round name cannot exceed 60 characters.', 400)
  }
  return roundName
}

function validatePlaceholder(value, label) {
  if (value === undefined || value === null) {
    return ''
  }
  const placeholder = String(value).trim()
  if (placeholder.length > 80) {
    throw new AppError(`${label} cannot exceed 80 characters.`, 400)
  }
  return placeholder
}

function validateMatchNumber(value, { required = false } = {}) {
  if (!required && (value === undefined || value === null || value === '')) {
    return undefined
  }
  return validateRequiredMatchNumber(value)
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
  const stage = validateStage(payload.stage)
  const teamA = optionalObjectId(payload.teamA, 'Team-1')
  const teamB = optionalObjectId(payload.teamB, 'Team-2')
  const teamAPlaceholder = validatePlaceholder(payload.teamAPlaceholder, 'Team-1 placeholder')
  const teamBPlaceholder = validatePlaceholder(payload.teamBPlaceholder, 'Team-2 placeholder')

  if (stage !== 'knockout' && (!teamA || !teamB)) {
    throw new AppError('A valid Team-1 and Team-2 are required.', 400)
  }
  if (stage === 'knockout' && !teamA && !teamAPlaceholder) {
    throw new AppError('Select Team-1 or enter an unresolved Team-1 placeholder.', 400)
  }
  if (stage === 'knockout' && !teamB && !teamBPlaceholder) {
    throw new AppError('Select Team-2 or enter an unresolved Team-2 placeholder.', 400)
  }
  if (teamA && teamB && teamA === teamB) {
    throw new AppError('A team cannot play against itself.', 400)
  }

  const matchDate = parseDateOnly(payload.matchDate, 'Match date')
  const startTime = validateStartTime(payload.startTime)
  const notes = validateMatchNotes(payload.notes)
  const matchNumber = validateMatchNumber(payload.matchNumber, { required: true })

  return {
    tournamentId,
    teamA,
    teamB,
    teamAPlaceholder,
    teamBPlaceholder,
    matchDate,
    startTime,
    notes,
    stage,
    roundName: validateRoundName(payload.roundName) || '',
    durationMinutes: validateDuration(payload.durationMinutes),
    courtId: optionalObjectId(payload.courtId, 'court'),
    groupAssignment: validateGroupAssignment(payload),
    matchNumber,
  }
}

export function validateUpdateMatchInput(payload = {}) {
  const updates = {}

  if (payload.teamA !== undefined) {
    updates.teamA = optionalObjectId(payload.teamA, 'Team-1')
  }

  if (payload.teamB !== undefined) {
    updates.teamB = optionalObjectId(payload.teamB, 'Team-2')
  }

  if (payload.teamAPlaceholder !== undefined) {
    updates.teamAPlaceholder = validatePlaceholder(payload.teamAPlaceholder, 'Team-1 placeholder')
  }

  if (payload.teamBPlaceholder !== undefined) {
    updates.teamBPlaceholder = validatePlaceholder(payload.teamBPlaceholder, 'Team-2 placeholder')
  }

  if (payload.stage !== undefined) {
    updates.stage = validateStage(payload.stage, { required: true })
  }

  if (payload.roundName !== undefined) {
    updates.roundName = validateRoundName(payload.roundName) || ''
  }

  if (payload.durationMinutes !== undefined) {
    updates.durationMinutes = validateDuration(payload.durationMinutes)
  }

  if (payload.courtId !== undefined) {
    updates.courtId = optionalObjectId(payload.courtId, 'court')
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

  if (payload.matchNumber !== undefined) {
    updates.matchNumber = validateMatchNumber(payload.matchNumber, { required: true })
  }

  const groupAssignment = validateGroupAssignment(payload)
  if (groupAssignment) {
    updates.groupAssignment = groupAssignment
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
