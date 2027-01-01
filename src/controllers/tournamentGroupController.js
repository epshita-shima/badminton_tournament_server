import { sendSuccess } from '../utils/apiResponse.js'
import {
  createGroup,
  createSubGroup,
  deleteGroup,
  deleteSubGroup,
  getTournamentGroups,
  updateGroup,
  updateSubGroup,
} from '../services/tournamentGroupService.js'

export async function getTournamentGroupsHandler(req, res, next) {
  try {
    const result = await getTournamentGroups(req.user, req.params.id)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function createGroupHandler(req, res, next) {
  try {
    const result = await createGroup(req.user, req.params.id, req.body)
    return sendSuccess(res, result, 201)
  } catch (error) {
    return next(error)
  }
}

export async function updateGroupHandler(req, res, next) {
  try {
    const result = await updateGroup(req.user, req.params.id, req.params.groupId, req.body)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function deleteGroupHandler(req, res, next) {
  try {
    const result = await deleteGroup(req.user, req.params.id, req.params.groupId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function createSubGroupHandler(req, res, next) {
  try {
    const result = await createSubGroup(req.user, req.params.id, req.params.groupId, req.body)
    return sendSuccess(res, result, 201)
  } catch (error) {
    return next(error)
  }
}

export async function updateSubGroupHandler(req, res, next) {
  try {
    const { id, groupId, subGroupId } = req.params
    const result = await updateSubGroup(req.user, id, groupId, subGroupId, req.body)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function deleteSubGroupHandler(req, res, next) {
  try {
    const { id, groupId, subGroupId } = req.params
    const result = await deleteSubGroup(req.user, id, groupId, subGroupId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}
