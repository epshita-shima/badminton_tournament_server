import { sendSuccess } from '../utils/apiResponse.js'
import { PUBLIC_VIEWER } from '../utils/publicActor.js'
import {
  toPublicDashboardSummary,
  toPublicGroups,
  toPublicResultItem,
  toPublicStandings,
} from '../utils/sanitizePublicView.js'
import { getDashboardSummary } from '../services/dashboardService.js'
import { listTournamentResults } from '../services/resultsService.js'
import { getTournamentStandings } from '../services/standingsService.js'
import { getTournamentGroups } from '../services/tournamentGroupService.js'
import {
  buildDetailedMatchPdf,
  buildMatchSchedulePdf,
  buildTeamReportPdf,
  buildTournamentOperationsPdf,
  getDetailedMatchReport,
  getMatchScheduleReport,
  getTeamReport,
  getTournamentOperationsReport,
  listReportTeams,
  listReportTournaments,
} from '../services/reportService.js'

function sendPdf(res, pdf) {
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`)
  return res.status(200).send(pdf.buffer)
}

export async function getPublicDashboardSummaryHandler(req, res, next) {
  try {
    const summary = await getDashboardSummary(PUBLIC_VIEWER, req.query)
    return sendSuccess(res, toPublicDashboardSummary(summary))
  } catch (error) {
    return next(error)
  }
}

export async function listPublicTournamentsHandler(req, res, next) {
  try {
    const items = await listReportTournaments(PUBLIC_VIEWER)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function getPublicTournamentStandingsHandler(req, res, next) {
  try {
    const result = await getTournamentStandings(PUBLIC_VIEWER, req.params.tournamentId)
    return sendSuccess(res, toPublicStandings(result))
  } catch (error) {
    return next(error)
  }
}

export async function getPublicTournamentGroupsHandler(req, res, next) {
  try {
    const result = await getTournamentGroups(PUBLIC_VIEWER, req.params.tournamentId)
    return sendSuccess(res, toPublicGroups(result))
  } catch (error) {
    return next(error)
  }
}

export async function listPublicMatchResultsHandler(req, res, next) {
  try {
    const result = await listTournamentResults(PUBLIC_VIEWER, req.query)
    return sendSuccess(res, {
      tournament: result.tournament,
      items: (result.items || []).map(toPublicResultItem),
    })
  } catch (error) {
    return next(error)
  }
}

export async function listPublicReportTournamentsHandler(req, res, next) {
  try {
    const items = await listReportTournaments(PUBLIC_VIEWER)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function listPublicReportTeamsHandler(req, res, next) {
  try {
    const items = await listReportTeams(PUBLIC_VIEWER, req.query.tournamentId)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function getPublicMatchScheduleReportHandler(req, res, next) {
  try {
    const report = await getMatchScheduleReport(PUBLIC_VIEWER, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadPublicMatchSchedulePdfHandler(req, res, next) {
  try {
    const pdf = await buildMatchSchedulePdf(PUBLIC_VIEWER, req.query)
    return sendPdf(res, pdf)
  } catch (error) {
    return next(error)
  }
}

export async function getPublicDetailedMatchReportHandler(req, res, next) {
  try {
    const report = await getDetailedMatchReport(PUBLIC_VIEWER, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadPublicDetailedMatchPdfHandler(req, res, next) {
  try {
    const pdf = await buildDetailedMatchPdf(PUBLIC_VIEWER, req.query)
    return sendPdf(res, pdf)
  } catch (error) {
    return next(error)
  }
}

export async function getPublicTeamReportHandler(req, res, next) {
  try {
    const report = await getTeamReport(PUBLIC_VIEWER, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadPublicTeamReportPdfHandler(req, res, next) {
  try {
    const pdf = await buildTeamReportPdf(PUBLIC_VIEWER, req.query)
    return sendPdf(res, pdf)
  } catch (error) {
    return next(error)
  }
}

export async function getPublicTournamentOperationsReportHandler(req, res, next) {
  try {
    const report = await getTournamentOperationsReport(PUBLIC_VIEWER, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadPublicTournamentOperationsPdfHandler(req, res, next) {
  try {
    const pdf = await buildTournamentOperationsPdf(PUBLIC_VIEWER, req.query)
    return sendPdf(res, pdf)
  } catch (error) {
    return next(error)
  }
}
