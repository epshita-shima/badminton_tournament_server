import { Court } from '../models/Court.js'
import { Match } from '../models/Match.js'
import { User } from '../models/User.js'
import { COURT_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { validateMatchAssignmentInput } from '../validators/matchValidators.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { Tournament } from '../models/Tournament.js'
import { matchHasStarted } from './matchService.js'
import { assertCourtScheduleAvailable } from './matchValidationService.js'
import { Game } from '../models/Game.js'
import { toPublicMatch } from '../utils/sanitizeMatch.js'

const ASSIGNABLE_STATUSES = [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY]

async function loadManagedMatch(actor, matchId) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to assign matches.', 403)
  }

  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId)
  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  const tournament = await Tournament.findById(match.tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  if (!canAccessTournament(actor, tournament, { write: true })) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  return match
}

async function assertAssignableMatch(match) {
  if (!ASSIGNABLE_STATUSES.includes(match.status) || (await matchHasStarted(match))) {
    throw new AppError('Court and scorekeeper assignments can only be changed before the match starts.', 409)
  }

  if (!match.matchDate || !match.startTime) {
    throw new AppError('The match must have a date and start time before it can be assigned.', 400)
  }
}

async function loadActiveCourt(courtId) {
  assertValidObjectId(courtId, 'courtId')
  const court = await Court.findById(courtId)
  if (!court) {
    throw new AppError('Court not found.', 404)
  }
  if (court.status !== COURT_STATUSES.ACTIVE) {
    throw new AppError('Inactive courts cannot receive a new match assignment.', 409)
  }
  return court
}

async function loadScorekeeper(scorekeeperId) {
  if (!scorekeeperId) {
    return null
  }

  assertValidObjectId(scorekeeperId, 'assignedScorekeeperId')
  const user = await User.findById(scorekeeperId)
  if (!user || !user.isActive) {
    throw new AppError('Scorekeeper not found.', 404)
  }
  if (user.role !== USER_ROLES.SCOREKEEPER) {
    throw new AppError('Assigned user must have the scorekeeper role.', 400)
  }
  return user
}

async function serializeAssignedMatch(matchId) {
  const populated = await Match.findById(matchId)
    .populate('tournamentId', 'name status assignedAdminIds groups')
    .populate({ path: 'teamA', populate: { path: 'players' } })
    .populate({ path: 'teamB', populate: { path: 'players' } })
    .populate('courtId', 'name code status description')
    .populate('assignedScorekeeperId', 'name email role employeeId')
    .populate('assignmentHistory.courtId', 'name code status')
    .populate('assignmentHistory.assignedScorekeeperId', 'name email role employeeId')
    .populate('createdBy', 'name')

  const games = await Game.find({ matchId }).select('status winnerTeamId').lean()
  return toPublicMatch(populated, games)
}

async function saveAssignment(actor, match, { courtId, assignedScorekeeperId }, action) {
  if (courtId) {
    await loadActiveCourt(courtId)
    await assertCourtScheduleAvailable({
      courtId,
      matchDate: match.matchDate,
      startTime: match.startTime,
      excludeMatchId: match._id,
      excludeSeriesId: match.seriesId,
    })
    match.courtId = courtId
  }

  if (assignedScorekeeperId !== undefined) {
    if (assignedScorekeeperId) {
      await loadScorekeeper(assignedScorekeeperId)
    }
    match.assignedScorekeeperId = assignedScorekeeperId
  }

  match.assignmentHistory.push({
    courtId: match.courtId || null,
    assignedScorekeeperId: match.assignedScorekeeperId || null,
    assignedBy: actor._id,
    assignedAt: new Date(),
    action,
  })

  await match.save()

  return serializeAssignedMatch(match._id)
}

export async function assignMatch(actor, matchId, payload) {
  const match = await loadManagedMatch(actor, matchId)
  await assertAssignableMatch(match)

  if (match.courtId) {
    throw new AppError('This match already has an active court assignment.', 409)
  }

  const assignment = validateMatchAssignmentInput(payload, { requireCourt: true })
  return saveAssignment(actor, match, assignment, 'assigned')
}

export async function updateMatchAssignment(actor, matchId, payload) {
  const match = await loadManagedMatch(actor, matchId)
  await assertAssignableMatch(match)

  const assignment = validateMatchAssignmentInput(payload)
  if (assignment.courtId && match.courtId && idsAreEqual(assignment.courtId, match.courtId) && assignment.assignedScorekeeperId === undefined) {
    throw new AppError('This match is already assigned to the selected court.', 409)
  }

  return saveAssignment(actor, match, assignment, match.courtId ? 'changed' : 'assigned')
}

export async function assignMatchScorekeeper(actor, matchId, payload) {
  return updateMatchAssignment(actor, matchId, {
    assignedScorekeeperId: payload.assignedScorekeeperId ?? payload.scorekeeperId,
  })
}

export async function listAssignableScorekeepers(actor) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to assign scorekeepers.', 403)
  }

  const users = await User.find({ role: USER_ROLES.SCOREKEEPER, isActive: true })
    .select('name email role employeeId isActive')
    .sort({ name: 1 })

  return users.map((user) => ({
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    employeeId: user.employeeId || null,
  }))
}
