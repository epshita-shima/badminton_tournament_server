import { sendSuccess } from '../utils/apiResponse.js'
import {
  changeUserRole,
  changeUserStatus,
  createUser,
  getUserById,
  listUsers,
  updateUser,
} from '../services/userService.js'

export async function createUserHandler(req, res, next) {
  try {
    const user = await createUser(req.user, req.body)
    return sendSuccess(res, { user }, 201)
  } catch (error) {
    return next(error)
  }
}

export async function listUsersHandler(req, res, next) {
  try {
    const result = await listUsers(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getUserHandler(req, res, next) {
  try {
    const user = await getUserById(req.user, req.params.userId)
    return sendSuccess(res, { user })
  } catch (error) {
    return next(error)
  }
}

export async function updateUserHandler(req, res, next) {
  try {
    const user = await updateUser(req.user, req.params.userId, req.body)
    return sendSuccess(res, { user })
  } catch (error) {
    return next(error)
  }
}

export async function changeUserRoleHandler(req, res, next) {
  try {
    const user = await changeUserRole(req.user, req.params.userId, req.body)
    return sendSuccess(res, { user })
  } catch (error) {
    return next(error)
  }
}

export async function changeUserStatusHandler(req, res, next) {
  try {
    const user = await changeUserStatus(req.user, req.params.userId, req.body)
    return sendSuccess(res, { user })
  } catch (error) {
    return next(error)
  }
}
