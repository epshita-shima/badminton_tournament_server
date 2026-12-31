import { TEAM_QUALIFICATION_ACTION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'

export function validateQualificationChangeInput(body = {}) {
  const status = String(body.status || '').trim()
  const reason = body.reason == null ? '' : String(body.reason).trim()

  if (!TEAM_QUALIFICATION_ACTION_STATUSES.includes(status)) {
    throw new AppError('Status must be qualified, eliminated, or withdrawn.', 400)
  }

  if (reason.length > 500) {
    throw new AppError('Reason cannot exceed 500 characters.', 400)
  }

  return { status, reason }
}

export function validateQualificationRestoreInput(body = {}) {
  const reason = body.reason == null ? '' : String(body.reason).trim()

  if (reason.length > 500) {
    throw new AppError('Reason cannot exceed 500 characters.', 400)
  }

  return { reason }
}
