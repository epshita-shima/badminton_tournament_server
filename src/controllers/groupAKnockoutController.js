import { sendSuccess } from '../utils/apiResponse.js'
import {
  generateGroupAKnockoutBracket,
  getGroupAKnockoutBracket,
  resolveGroupAKnockoutConflict,
} from '../services/groupAKnockoutService.js'

export async function getGroupAKnockoutBracketHandler(req, res, next) {
  try {
    const result = await getGroupAKnockoutBracket(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function generateGroupAKnockoutBracketHandler(req, res, next) {
  try {
    const result = await generateGroupAKnockoutBracket(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function resolveGroupAKnockoutConflictHandler(req, res, next) {
  try {
    const result = await resolveGroupAKnockoutConflict(req.user, req.params.id, req.params.matchId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
