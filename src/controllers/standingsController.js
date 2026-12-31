import { sendSuccess } from '../utils/apiResponse.js'
import { getTournamentStandings } from '../services/standingsService.js'

export async function getTournamentStandingsHandler(req, res, next) {
  try {
    const result = await getTournamentStandings(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
