import { Match } from '../models/Match.js'
import { Tournament } from '../models/Tournament.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { sendSuccess } from '../utils/apiResponse.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canAccessMatch, isScorekeeperAssignedToMatch } from '../services/permissionService.js'
import { canAccessTournament } from '../services/tournamentService.js'

async function loadMatch(matchId) {
  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId)
  if (!match) {
    throw new AppError('Match not found.', 404)
  }
  return match
}

async function loadTournamentForMatch(match) {
  const tournament = await Tournament.findById(match.tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  return tournament
}

export async function getMatchAccess(req, res, next) {
  try {
    const match = await loadMatch(req.params.matchId)
    if (req.user.role === USER_ROLES.TOURNAMENT_ADMIN) {
      const tournament = await loadTournamentForMatch(match)
      if (!canAccessTournament(req.user, tournament)) {
        throw new AppError('You are not allowed to access this match.', 403)
      }
    } else if (!canAccessMatch(req.user, match, { write: false })) {
      throw new AppError('You are not allowed to access this match.', 403)
    }

    return sendSuccess(res, {
      matchId: String(match._id),
      access: 'read',
    })
  } catch (error) {
    return next(error)
  }
}

export async function authorizeMatchScoring(req, res, next) {
  try {
    const match = await loadMatch(req.params.matchId)
    let allowed = false

    if (req.user.role === USER_ROLES.SUPER_ADMIN) {
      allowed = true
    } else if (req.user.role === USER_ROLES.TOURNAMENT_ADMIN) {
      const tournament = await loadTournamentForMatch(match)
      allowed = canAccessTournament(req.user, tournament, { write: true })
    } else if (req.user.role === USER_ROLES.SCOREKEEPER) {
      allowed = isScorekeeperAssignedToMatch(req.user, match)
    }

    if (!allowed) {
      throw new AppError('You are not allowed to score this match.', 403)
    }

    return sendSuccess(res, {
      matchId: String(match._id),
      access: 'score',
    })
  } catch (error) {
    return next(error)
  }
}
