import { sendSuccess } from '../utils/apiResponse.js'
import {
  buildDetailedMatchPdf,
  buildMatchSchedulePdf,
  buildTeamReportPdf,
  getDetailedMatchReport,
  getMatchScheduleReport,
  getTeamReport,
  getTournamentOperationsReport,
  buildTournamentOperationsPdf,
  listReportTeams,
  listReportTournaments,
} from '../services/reportService.js'

export async function listReportTournamentsHandler(req, res, next) {
  try {
    const items = await listReportTournaments(req.user)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function listReportTeamsHandler(req, res, next) {
  try {
    const items = await listReportTeams(req.user, req.query.tournamentId)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function getMatchScheduleReportHandler(req, res, next) {
  try {
    const report = await getMatchScheduleReport(req.user, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function getDetailedMatchReportHandler(req, res, next) {
  try {
    const report = await getDetailedMatchReport(req.user, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadDetailedMatchPdfHandler(req, res, next) {
  try {
    const pdf = await buildDetailedMatchPdf(req.user, req.query)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`)
    return res.status(200).send(pdf.buffer)
  } catch (error) {
    return next(error)
  }
}

export async function getTeamReportHandler(req, res, next) {
  try {
    const report = await getTeamReport(req.user, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadMatchSchedulePdfHandler(req, res, next) {
  try {
    const pdf = await buildMatchSchedulePdf(req.user, req.query)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`)
    return res.status(200).send(pdf.buffer)
  } catch (error) {
    return next(error)
  }
}

export async function getTournamentOperationsReportHandler(req, res, next) {
  try {
    const report = await getTournamentOperationsReport(req.user, req.query)
    return sendSuccess(res, { report })
  } catch (error) {
    return next(error)
  }
}

export async function downloadTournamentOperationsPdfHandler(req, res, next) {
  try {
    const pdf = await buildTournamentOperationsPdf(req.user, req.query)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`)
    return res.status(200).send(pdf.buffer)
  } catch (error) {
    return next(error)
  }
}

export async function downloadTeamReportPdfHandler(req, res, next) {
  try {
    const pdf = await buildTeamReportPdf(req.user, req.query)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`)
    return res.status(200).send(pdf.buffer)
  } catch (error) {
    return next(error)
  }
}
