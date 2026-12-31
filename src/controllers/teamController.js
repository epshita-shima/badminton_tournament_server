import { sendSuccess } from '../utils/apiResponse.js'
import { deleteTeam, getTeamById, listTeams, registerTeamPair, updateTeam } from '../services/teamService.js'

export async function registerTeamsHandler(req, res, next) {
  try {
    const result = await registerTeamPair(req.user, req.body)
    return sendSuccess(res, result, 201)
  } catch (error) {
    return next(error)
  }
}

export const registerTeamPairHandler = registerTeamsHandler

export async function listTeamsHandler(req, res, next) {
  try {
    const result = await listTeams(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getTeamHandler(req, res, next) {
  try {
    const team = await getTeamById(req.user, req.params.teamId)
    return sendSuccess(res, { team })
  } catch (error) {
    return next(error)
  }
}

export async function updateTeamHandler(req, res, next) {
  try {
    const team = await updateTeam(req.user, req.params.teamId, req.body)
    return sendSuccess(res, { team })
  } catch (error) {
    return next(error)
  }
}

export async function deleteTeamHandler(req, res, next) {
  try {
    const result = await deleteTeam(req.user, req.params.teamId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
