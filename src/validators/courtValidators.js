import { COURT_STATUS_VALUES, COURT_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,19}$/

function requiredName(value) {
  const name = String(value || '').trim()
  if (!name) {
    throw new AppError('Court name is required.', 400)
  }
  if (name.length > 80) {
    throw new AppError('Court name cannot exceed 80 characters.', 400)
  }
  return name
}

function requiredCode(value) {
  const code = String(value || '').trim().toUpperCase()
  if (!code) {
    throw new AppError('Court code is required.', 400)
  }
  if (!CODE_PATTERN.test(code)) {
    throw new AppError('Court code must use letters, numbers, or hyphens.', 400)
  }
  return code
}

function optionalDescription(value) {
  if (value === undefined || value === null) {
    return ''
  }
  const description = String(value).trim()
  if (description.length > 300) {
    throw new AppError('Court description cannot exceed 300 characters.', 400)
  }
  return description
}

function optionalStatus(value) {
  if (value === undefined || value === null || value === '') {
    return COURT_STATUSES.ACTIVE
  }
  const status = String(value).trim()
  if (!COURT_STATUS_VALUES.includes(status)) {
    throw new AppError('Invalid court status.', 400)
  }
  return status
}

export function validateCreateCourtInput(payload = {}) {
  return {
    name: requiredName(payload.name),
    code: requiredCode(payload.code),
    description: optionalDescription(payload.description),
    status: optionalStatus(payload.status),
  }
}

export function validateUpdateCourtInput(payload = {}) {
  const updates = {}

  if (payload.name !== undefined) {
    updates.name = requiredName(payload.name)
  }
  if (payload.code !== undefined) {
    updates.code = requiredCode(payload.code)
  }
  if (payload.description !== undefined) {
    updates.description = optionalDescription(payload.description)
  }
  if (payload.status !== undefined) {
    updates.status = optionalStatus(payload.status)
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid court fields were provided.', 400)
  }

  return updates
}

export function validateCourtStatusInput(payload = {}) {
  const status = String(payload.status || '').trim()
  if (!COURT_STATUS_VALUES.includes(status)) {
    throw new AppError('Invalid court status.', 400)
  }
  return { status }
}
