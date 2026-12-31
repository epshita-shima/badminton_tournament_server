import { AppError } from '../utils/AppError.js'
import { canManageUsers, canWriteApplicationData } from '../services/permissionService.js'

export function authorizeRoles(...roles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401))
    }

    if (!roles.includes(req.user.role)) {
      return next(new AppError('You are not allowed to perform this action.', 403))
    }

    return next()
  }
}

export function requireUserManagement(req, _res, next) {
  if (!canManageUsers(req.user)) {
    return next(new AppError('You are not allowed to manage users.', 403))
  }

  return next()
}

export function rejectViewerWrites(req, _res, next) {
  if (!canWriteApplicationData(req.user)) {
    return next(new AppError('Viewers have read-only access.', 403))
  }

  return next()
}
