import { sendSuccess } from '../utils/apiResponse.js'
import { parseTournamentRequest } from '../utils/parseTournamentRequest.js'
import { removeUploadedFile } from '../utils/tournamentBanner.js'
import {
  createTournament,
  deleteTournament,
  getTournamentAdmins,
  getTournamentById,
  listTournaments,
  updateTournament,
  updateTournamentAdmins,
  updateTournamentScoringConfig,
  updateTournamentStatus,
} from '../services/tournamentService.js'

export async function createTournamentHandler(req, res, next) {
  try {
    const tournament = await createTournament(req.user, parseTournamentRequest(req))
    return sendSuccess(res, { tournament }, 201)
  } catch (error) {
    if (req.file?.path) {
      await removeUploadedFile(req.file.path)
    }
    return next(error)
  }
}

export async function listTournamentsHandler(req, res, next) {
  try {
    const result = await listTournaments(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getTournamentHandler(req, res, next) {
  try {
    const tournament = await getTournamentById(req.user, req.params.id)
    return sendSuccess(res, { tournament })
  } catch (error) {
    return next(error)
  }
}

export async function updateTournamentHandler(req, res, next) {
  try {
    const tournament = await updateTournament(req.user, req.params.id, parseTournamentRequest(req))
    return sendSuccess(res, { tournament })
  } catch (error) {
    if (req.file?.path) {
      await removeUploadedFile(req.file.path)
    }
    return next(error)
  }
}

export async function updateTournamentStatusHandler(req, res, next) {
  try {
    const tournament = await updateTournamentStatus(req.user, req.params.id, req.body)
    return sendSuccess(res, { tournament })
  } catch (error) {
    return next(error)
  }
}

export async function updateTournamentScoringConfigHandler(req, res, next) {
  try {
    const tournament = await updateTournamentScoringConfig(req.user, req.params.id, req.body)
    return sendSuccess(res, { tournament })
  } catch (error) {
    return next(error)
  }
}

export async function updateTournamentAdminsHandler(req, res, next) {
  try {
    const tournament = await updateTournamentAdmins(req.user, req.params.id, req.body)
    return sendSuccess(res, { tournament })
  } catch (error) {
    return next(error)
  }
}

export async function deleteTournamentHandler(req, res, next) {
  try {
    const result = await deleteTournament(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getTournamentAdminsHandler(req, res, next) {
  try {
    const result = await getTournamentAdmins(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
