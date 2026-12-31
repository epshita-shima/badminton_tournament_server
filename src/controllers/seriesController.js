import { sendSuccess } from '../utils/apiResponse.js'
import {
  assignSeries,
  createSeries,
  getSeriesById,
  getTournamentStandings,
  listSeries,
} from '../services/seriesService.js'

export async function listSeriesHandler(req, res, next) {
  try {
    const result = await listSeries(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function createSeriesHandler(req, res, next) {
  try {
    const series = await createSeries(req.user, req.body)
    return sendSuccess(res, { series }, 201)
  } catch (error) {
    return next(error)
  }
}

export async function getSeriesHandler(req, res, next) {
  try {
    const series = await getSeriesById(req.user, req.params.seriesId)
    return sendSuccess(res, { series })
  } catch (error) {
    return next(error)
  }
}

export async function assignSeriesHandler(req, res, next) {
  try {
    const series = await assignSeries(req.user, req.params.seriesId, req.body)
    return sendSuccess(res, { series })
  } catch (error) {
    return next(error)
  }
}

export async function getTournamentStandingsHandler(req, res, next) {
  try {
    const result = await getTournamentStandings(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
