import { Tournament } from '../models/Tournament.js'
import { User } from '../models/User.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { hashPassword } from '../utils/password.js'
import { toPublicUser } from '../utils/sanitizeUser.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  validateCreateUserInput,
  validateRoleInput,
  validateStatusInput,
  validateUpdateUserInput,
} from '../validators/authValidators.js'
import { canAssignRole, canManageTournamentAccess, canManageUsers } from './permissionService.js'
import { revokeAllUserRefreshTokens } from './tokenService.js'

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function assertCanManageUsers(actor) {
  if (!canManageUsers(actor)) {
    throw new AppError('You are not allowed to manage users.', 403)
  }
}

async function resolveTournamentAccess(actor, tournamentIds) {
  if (tournamentIds === undefined) {
    return undefined
  }

  if (!canManageTournamentAccess(actor)) {
    throw new AppError('You are not allowed to change tournament access.', 403)
  }

  if (!tournamentIds.length) {
    return []
  }

  const tournaments = await Tournament.find({ _id: { $in: tournamentIds } }).select('_id')
  if (tournaments.length !== tournamentIds.length) {
    throw new AppError('One or more tournaments were not found.', 400)
  }

  return tournamentIds
}

export async function createUser(actor, payload) {
  assertCanManageUsers(actor)
  const input = validateCreateUserInput(payload)

  if (!canAssignRole(actor, input.role)) {
    throw new AppError('You cannot assign that role.', 403)
  }

  const authorizedTournamentIds = (await resolveTournamentAccess(actor, input.authorizedTournamentIds)) || []

  const user = await User.create({
    name: input.name,
    email: input.email,
    passwordHash: await hashPassword(input.password),
    role: input.role,
    employeeId: input.employeeId,
    profileImage: input.profileImage,
    authorizedTournamentIds,
  })

  return toPublicUser(user)
}

export async function listUsers(actor, query = {}) {
  assertCanManageUsers(actor)

  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = {}

  if (query.role) {
    filter.role = query.role
  }

  if (query.search) {
    const term = escapeRegex(String(query.search).trim())
    filter.$or = [{ name: { $regex: term, $options: 'i' } }, { email: { $regex: term, $options: 'i' } }]
  }

  const [items, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ])

  return {
    items: items.map((user) => toPublicUser(user)),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function getUserById(actor, userId) {
  assertCanManageUsers(actor)
  assertValidObjectId(userId, 'userId')

  const user = await User.findById(userId)
  if (!user) {
    throw new AppError('User not found.', 404)
  }

  return toPublicUser(user)
}

export async function updateUser(actor, userId, payload) {
  assertCanManageUsers(actor)
  assertValidObjectId(userId, 'userId')

  const user = await User.findById(userId)
  if (!user) {
    throw new AppError('User not found.', 404)
  }

  if (user.role === USER_ROLES.SUPER_ADMIN && actor.role !== USER_ROLES.SUPER_ADMIN) {
    throw new AppError('You cannot update a Super Admin account.', 403)
  }

  const updates = validateUpdateUserInput(payload)
  if (updates.authorizedTournamentIds !== undefined) {
    updates.authorizedTournamentIds = await resolveTournamentAccess(actor, updates.authorizedTournamentIds)
  }

  Object.assign(user, updates)
  await user.save()
  return toPublicUser(user)
}

export async function changeUserRole(actor, userId, payload) {
  assertCanManageUsers(actor)
  assertValidObjectId(userId, 'userId')

  const user = await User.findById(userId)
  if (!user) {
    throw new AppError('User not found.', 404)
  }

  const nextRole = validateRoleInput(payload)
  if (!canAssignRole(actor, nextRole, user.role)) {
    throw new AppError('You cannot assign that role.', 403)
  }

  user.role = nextRole
  user.tokenVersion = (user.tokenVersion || 0) + 1
  await user.save()
  await revokeAllUserRefreshTokens(user._id)
  return toPublicUser(user)
}

export async function changeUserStatus(actor, userId, payload) {
  assertCanManageUsers(actor)
  assertValidObjectId(userId, 'userId')

  const user = await User.findById(userId)
  if (!user) {
    throw new AppError('User not found.', 404)
  }

  if (String(user._id) === String(actor._id || actor.id)) {
    throw new AppError('You cannot change the status of your own account.', 400)
  }

  if (user.role === USER_ROLES.SUPER_ADMIN && actor.role !== USER_ROLES.SUPER_ADMIN) {
    throw new AppError('You cannot change a Super Admin account status.', 403)
  }

  user.isActive = validateStatusInput(payload)
  user.tokenVersion = (user.tokenVersion || 0) + 1
  await user.save()

  if (!user.isActive) {
    await revokeAllUserRefreshTokens(user._id)
  }

  return toPublicUser(user)
}
