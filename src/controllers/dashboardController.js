import { sendSuccess } from '../utils/apiResponse.js'
import { getDashboardSummary } from '../services/dashboardService.js'

export async function getDashboardSummaryHandler(req, res, next) {
  try {
    const summary = await getDashboardSummary(req.user, req.query)
    return sendSuccess(res, summary)
  } catch (error) {
    return next(error)
  }
}
