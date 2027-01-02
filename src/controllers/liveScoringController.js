import { sendSuccess } from '../utils/apiResponse.js'
import {
  correctPoint,
  getMatchScoreboard,
  getPublicMatchScoreboard,
  getManOfTheTournament,
  getPublicDashboardManOfTheTournament,
  getTournamentPlayerStats,
  listLiveMatches,
  listPublicLiveMatches,
  recordPoint,
  startMatchScoring,
  startNextGame,
  undoLastPoint,
} from '../services/liveScoringService.js'

export async function getMatchScoreboardHandler(req, res, next) {
  try {
    const scoreboard = await getMatchScoreboard(req.user, req.params.matchId)
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function getPublicMatchScoreboardHandler(req, res, next) {
  try {
    const scoreboard = await getPublicMatchScoreboard(req.params.matchId)
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function listPublicLiveMatchesHandler(_req, res, next) {
  try {
    const items = await listPublicLiveMatches()
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function startMatchScoringHandler(req, res, next) {
  try {
    const scoreboard = await startMatchScoring(req.user, req.params.matchId)
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function startNextGameHandler(req, res, next) {
  try {
    const scoreboard = await startNextGame(req.user, req.params.matchId)
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function recordPointHandler(req, res, next) {
  try {
    const scoreboard = await recordPoint(req.user, req.params.matchId, {
      ...req.body,
      clientEventId: req.body?.clientEventId || req.headers['idempotency-key'],
    })
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function undoLastPointHandler(req, res, next) {
  try {
    const scoreboard = await undoLastPoint(req.user, req.params.matchId, {
      ...req.body,
      clientEventId: req.body?.clientEventId || req.headers['idempotency-key'],
    })
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function correctPointHandler(req, res, next) {
  try {
    const scoreboard = await correctPoint(req.user, req.params.matchId, {
      ...req.body,
      clientEventId: req.body?.clientEventId || req.headers['idempotency-key'],
    })
    return sendSuccess(res, { scoreboard })
  } catch (error) {
    return next(error)
  }
}

export async function listLiveMatchesHandler(req, res, next) {
  try {
    const items = await listLiveMatches(req.user)
    return sendSuccess(res, { items })
  } catch (error) {
    return next(error)
  }
}

export async function getTournamentPlayerStatsHandler(req, res, next) {
  try {
    const stats = await getTournamentPlayerStats(req.user, req.params.id)
    return sendSuccess(res, stats)
  } catch (error) {
    return next(error)
  }
}

export async function getManOfTheTournamentHandler(req, res, next) {
  try {
    const award = await getManOfTheTournament(req.user, req.params.id)
    return sendSuccess(res, award)
  } catch (error) {
    return next(error)
  }
}

export async function getPublicDashboardManOfTheTournamentHandler(req, res, next) {
  try {
    const result = await getPublicDashboardManOfTheTournament(req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
