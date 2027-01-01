import { sendSuccess } from '../utils/apiResponse.js'
import {
  changeTeamQualification,
  getQualificationHistory,
  getTeamMatchHistory,
  getTournamentQualification,
  restoreTeamQualification,
} from '../services/qualificationService.js'
import { resolveQualificationTie, saveQualificationRules } from '../services/qualificationReviewService.js'

export async function getTournamentQualificationHandler(req, res, next) {
  try {
    const result = await getTournamentQualification(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getQualificationHistoryHandler(req, res, next) {
  try {
    const result = await getQualificationHistory(req.user, req.params.id, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getTeamMatchHistoryHandler(req, res, next) {
  try {
    const result = await getTeamMatchHistory(req.user, req.params.id, req.params.teamId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function changeTeamQualificationHandler(req, res, next) {
  try {
    const result = await changeTeamQualification(req.user, req.params.id, req.params.teamId, req.body)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function restoreTeamQualificationHandler(req, res, next) {
  try {
    const result = await restoreTeamQualification(req.user, req.params.id, req.params.teamId, req.body)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function saveQualificationRulesHandler(req, res, next) {
  try {
    const result = await saveQualificationRules(req.user, req.params.id, req.body)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function resolveQualificationTieHandler(req, res, next) {
  try {
    const result = await resolveQualificationTie(req.user, req.params.id, req.body)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
