import { USER_ROLE_VALUES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { isValidObjectId } from '../utils/objectId.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateLoginInput(payload = {}) {
  const email = String(payload.email || '')
    .trim()
    .toLowerCase()
  const password = String(payload.password || '')

  if (!email || !password) {
    throw new AppError('Email and password are required.', 400)
  }

  if (!EMAIL_PATTERN.test(email)) {
    throw new AppError('Email must be valid.', 400)
  }

  return { email, password }
}

export function validateCreateUserInput(payload = {}) {
  const name = String(payload.name || '').trim()
  const email = String(payload.email || '')
    .trim()
    .toLowerCase()
  const password = String(payload.password || '')
  const role = String(payload.role || '').trim()

  if (!name || !email || !password || !role) {
    throw new AppError('Name, email, password, and role are required.', 400)
  }

  if (!EMAIL_PATTERN.test(email)) {
    throw new AppError('Email must be valid.', 400)
  }

  if (password.length < 8) {
    throw new AppError('Password must be at least 8 characters.', 400)
  }

  if (!USER_ROLE_VALUES.includes(role)) {
    throw new AppError('Invalid role.', 400)
  }

  return {
    name,
    email,
    password,
    role,
    employeeId: payload.employeeId,
    profileImage: payload.profileImage,
    authorizedTournamentIds: validateAuthorizedTournamentIds(payload.authorizedTournamentIds),
  }
}

export function validateAuthorizedTournamentIds(value) {
  if (value === undefined) {
    return undefined
  }

  if (!Array.isArray(value)) {
    throw new AppError('Tournament access must be a list of tournament IDs.', 400)
  }

  const ids = value.map((id) => String(id))
  if (ids.some((id) => !isValidObjectId(id))) {
    throw new AppError('Tournament access contains an invalid tournament ID.', 400)
  }

  if (new Set(ids).size !== ids.length) {
    throw new AppError('Duplicate tournament access is not allowed.', 400)
  }

  return ids
}

export function validateUpdateUserInput(payload = {}) {
  const updates = {}

  if (payload.name !== undefined) {
    const name = String(payload.name).trim()
    if (!name) {
      throw new AppError('Name cannot be empty.', 400)
    }
    updates.name = name
  }

  if (payload.email !== undefined) {
    const email = String(payload.email).trim().toLowerCase()
    if (!EMAIL_PATTERN.test(email)) {
      throw new AppError('Email must be valid.', 400)
    }
    updates.email = email
  }

  if (payload.employeeId !== undefined) {
    updates.employeeId = payload.employeeId
  }

  if (payload.profileImage !== undefined) {
    updates.profileImage = payload.profileImage
  }

  if (payload.authorizedTournamentIds !== undefined) {
    updates.authorizedTournamentIds = validateAuthorizedTournamentIds(payload.authorizedTournamentIds)
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid user fields were provided.', 400)
  }

  return updates
}

export function validateRoleInput(payload = {}) {
  const role = String(payload.role || '').trim()
  if (!USER_ROLE_VALUES.includes(role)) {
    throw new AppError('Invalid role.', 400)
  }
  return role
}

export function validateStatusInput(payload = {}) {
  if (typeof payload.isActive !== 'boolean') {
    throw new AppError('isActive must be a boolean.', 400)
  }
  return payload.isActive
}
