import { sendSuccess } from '../utils/apiResponse.js'
import {
  createCourt,
  deleteCourt,
  getCourtById,
  getCourtOverview,
  listCourts,
  updateCourt,
  updateCourtStatus,
} from '../services/courtService.js'

export async function listCourtsHandler(req, res, next) {
  try {
    const result = await listCourts(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getCourtOverviewHandler(req, res, next) {
  try {
    const items = await getCourtOverview(req.user)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function getCourtHandler(req, res, next) {
  try {
    const court = await getCourtById(req.user, req.params.courtId)
    return sendSuccess(res, { court })
  } catch (error) {
    return next(error)
  }
}

export async function createCourtHandler(req, res, next) {
  try {
    const court = await createCourt(req.user, req.body)
    return sendSuccess(res, { court }, 201)
  } catch (error) {
    return next(error)
  }
}

export async function updateCourtHandler(req, res, next) {
  try {
    const court = await updateCourt(req.user, req.params.courtId, req.body)
    return sendSuccess(res, { court })
  } catch (error) {
    return next(error)
  }
}

export async function deleteCourtHandler(req, res, next) {
  try {
    const result = await deleteCourt(req.user, req.params.courtId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function updateCourtStatusHandler(req, res, next) {
  try {
    const court = await updateCourtStatus(req.user, req.params.courtId, req.body)
    return sendSuccess(res, { court })
  } catch (error) {
    return next(error)
  }
}
