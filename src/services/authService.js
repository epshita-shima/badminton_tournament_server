import { User } from '../models/User.js'
import { AppError } from '../utils/AppError.js'
import { verifyPassword } from '../utils/password.js'
import { toPublicUser } from '../utils/sanitizeUser.js'
import { signAccessToken } from '../utils/tokens.js'
import { validateLoginInput } from '../validators/authValidators.js'
import { issueAuthTokens, revokeRefreshToken, rotateRefreshToken } from './tokenService.js'

export async function loginUser({ email, password, ip, userAgent }) {
  const credentials = validateLoginInput({ email, password })
  const user = await User.findOne({ email: credentials.email }).select('+passwordHash')

  if (!user || !(await verifyPassword(credentials.password, user.passwordHash))) {
    throw new AppError('Invalid email or password.', 401)
  }

  if (!user.isActive) {
    throw new AppError('This account is inactive.', 403)
  }

  user.lastLoginAt = new Date()
  await user.save()

  const tokens = await issueAuthTokens(user, { ip, userAgent })

  return {
    user: toPublicUser(user),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  }
}

export async function refreshUserSession({ refreshToken, ip, userAgent }) {
  const rotated = await rotateRefreshToken(refreshToken, { ip, userAgent })
  const user = await User.findById(rotated.userId)

  if (!user || !user.isActive) {
    await revokeRefreshToken(rotated.refreshToken)
    throw new AppError('Authentication is no longer valid.', 401)
  }

  return {
    user: toPublicUser(user),
    accessToken: signAccessToken(user),
    refreshToken: rotated.refreshToken,
  }
}

export async function logoutUser(refreshToken) {
  await revokeRefreshToken(refreshToken)
}

export async function getAuthenticatedUser(userId) {
  const user = await User.findById(userId)

  if (!user || !user.isActive) {
    throw new AppError('Authentication is no longer valid.', 401)
  }

  return toPublicUser(user)
}
