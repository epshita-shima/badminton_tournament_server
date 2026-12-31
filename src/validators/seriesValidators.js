import { AppError } from '../utils/AppError.js'
import { parseDateOnly } from '../utils/dateOnly.js'
import { isValidObjectId } from '../utils/objectId.js'
import { validateStartTime } from './matchValidators.js'

function requiredObjectId(value, fieldName) {
  if (!isValidObjectId(value)) {
    throw new AppError(`A valid ${fieldName} is required.`, 400)
  }
  return String(value)
}

export function validateCreateSeriesInput(payload = {}) {
  const tournamentId = requiredObjectId(payload.tournamentId, 'tournament')
  const courtId = requiredObjectId(payload.courtId, 'court')
  const teamA = requiredObjectId(payload.teamA, 'Team A')
  const teamB = requiredObjectId(payload.teamB, 'Team B')

  if (teamA === teamB) {
    throw new AppError('A team cannot play against itself.', 400)
  }

  const matchDate = parseDateOnly(payload.matchDate, 'Series date')
  const startTime = validateStartTime(payload.startTime)
  const assignedScorekeeperId = payload.assignedScorekeeperId
    ? requiredObjectId(payload.assignedScorekeeperId, 'scorekeeper')
    : null

  return {
    tournamentId,
    courtId,
    teamA,
    teamB,
    matchDate,
    startTime,
    assignedScorekeeperId,
  }
}

export function validateSeriesAssignmentInput(payload = {}) {
  const updates = {}

  if (payload.courtId !== undefined) {
    updates.courtId = requiredObjectId(payload.courtId, 'court')
  }

  if (payload.assignedScorekeeperId !== undefined || payload.scorekeeperId !== undefined) {
    const scorekeeperId = payload.assignedScorekeeperId ?? payload.scorekeeperId
    updates.assignedScorekeeperId = scorekeeperId ? requiredObjectId(scorekeeperId, 'scorekeeper') : null
  }

  if (!updates.courtId && updates.assignedScorekeeperId === undefined) {
    throw new AppError('Provide a court or scorekeeper assignment.', 400)
  }

  return updates
}
