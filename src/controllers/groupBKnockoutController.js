import { sendSuccess } from '../utils/apiResponse.js'
import {
  generateGroupBKnockoutBracket,
  getGroupBKnockoutBracket,
  resolveGroupBKnockoutConflict,
} from '../services/groupBKnockoutService.js'

export async function getGroupBKnockoutBracketHandler(req, res, next) {
  try {
    const result = await getGroupBKnockoutBracket(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function generateGroupBKnockoutBracketHandler(req, res, next) {
  try {
    const result = await generateGroupBKnockoutBracket(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function resolveGroupBKnockoutConflictHandler(req, res, next) {
  try {
    const result = await resolveGroupBKnockoutConflict(req.user, req.params.id, req.params.matchId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
