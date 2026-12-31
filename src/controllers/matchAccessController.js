import { Match } from '../models/Match.js'
import { AppError } from '../utils/AppError.js'
import { sendSuccess } from '../utils/apiResponse.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canAccessMatch } from '../services/permissionService.js'

async function loadMatch(matchId) {
  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId)
  if (!match) {
    throw new AppError('Match not found.', 404)
  }
  return match
}

export async function getMatchAccess(req, res, next) {
  try {
    const match = await loadMatch(req.params.matchId)
    if (!canAccessMatch(req.user, match, { write: false })) {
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
    if (!canAccessMatch(req.user, match, { write: true })) {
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
