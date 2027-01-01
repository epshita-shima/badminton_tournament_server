import { sendSuccess } from '../utils/apiResponse.js'
import {
  cancelMatch,
  createMatch,
  buildMatchSchedulePdf,
  deleteMatch,
  getMatchById,
  getMatchSchedule,
  getNextMatchNumber,
  listEligibleTeams,
  listMatches,
  updateMatch,
  updateMatchStatus,
} from '../services/matchService.js'
import {
  assignMatch,
  assignMatchScorekeeper,
  listAssignableScorekeepers,
  updateMatchAssignment,
} from '../services/matchAssignmentService.js'
import { formatMatchCode, formatScheduleNumber } from '../utils/sanitizeMatch.js'

export async function listMatchesHandler(req, res, next) {
  try {
    const result = await listMatches(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function createMatchHandler(req, res, next) {
  try {
    const match = await createMatch(req.user, req.body)
    return sendSuccess(res, { match }, 201)
  } catch (error) {
    return next(error)
  }
}

export async function getMatchHandler(req, res, next) {
  try {
    const match = await getMatchById(req.user, req.params.matchId)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function updateMatchHandler(req, res, next) {
  try {
    const match = await updateMatch(req.user, req.params.matchId, req.body)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function updateMatchStatusHandler(req, res, next) {
  try {
    const match = await updateMatchStatus(req.user, req.params.matchId, req.body)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function cancelMatchHandler(req, res, next) {
  try {
    const match = await cancelMatch(req.user, req.params.matchId)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function listEligibleTeamsHandler(req, res, next) {
  try {
    const teams = await listEligibleTeams(req.user, req.query.tournamentId)
    return sendSuccess(res, { teams })
  } catch (error) {
    return next(error)
  }
}

export async function assignMatchHandler(req, res, next) {
  try {
    const match = await assignMatch(req.user, req.params.matchId, req.body)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function updateMatchAssignmentHandler(req, res, next) {
  try {
    const match = await updateMatchAssignment(req.user, req.params.matchId, req.body)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function assignMatchScorekeeperHandler(req, res, next) {
  try {
    const match = await assignMatchScorekeeper(req.user, req.params.matchId, req.body)
    return sendSuccess(res, { match })
  } catch (error) {
    return next(error)
  }
}

export async function listAssignableScorekeepersHandler(req, res, next) {
  try {
    const scorekeepers = await listAssignableScorekeepers(req.user)
    return sendSuccess(res, { scorekeepers })
  } catch (error) {
    return next(error)
  }
}

export async function deleteMatchHandler(req, res, next) {
  try {
    const result = await deleteMatch(req.user, req.params.matchId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getMatchScheduleHandler(req, res, next) {
  try {
    const schedule = await getMatchSchedule(req.user, req.query)
    return sendSuccess(res, schedule)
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

export async function getNextMatchNumberHandler(req, res, next) {
  try {
    const matchNumber = await getNextMatchNumber(req.user, req.query.tournamentId)
    return sendSuccess(res, {
      matchNumber,
      matchCode: formatMatchCode(matchNumber),
      scheduleNumber: formatScheduleNumber(matchNumber),
    })
  } catch (error) {
    return next(error)
  }
}
