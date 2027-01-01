import { sendSuccess } from '../utils/apiResponse.js'
import { listTournamentResults } from '../services/resultsService.js'

export async function listTournamentResultsHandler(req, res, next) {
  try {
    const result = await listTournamentResults(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
