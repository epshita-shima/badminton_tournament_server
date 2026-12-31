import { RefreshToken } from '../models/RefreshToken.js'
import { AppError } from '../utils/AppError.js'
import {
  createRefreshTokenValue,
  createTokenFamilyId,
  getRefreshTokenExpiryDate,
  hashToken,
  signAccessToken,
} from '../utils/tokens.js'

export async function issueAuthTokens(user, { ip, userAgent, familyId } = {}) {
  const refreshToken = createRefreshTokenValue()
  const tokenHash = hashToken(refreshToken)
  const nextFamilyId = familyId || createTokenFamilyId()

  await RefreshToken.create({
    userId: user._id,
    tokenHash,
    familyId: nextFamilyId,
    expiresAt: getRefreshTokenExpiryDate(),
    createdByIp: ip,
    userAgent,
  })

  return {
    accessToken: signAccessToken(user),
    refreshToken,
    familyId: nextFamilyId,
    tokenHash,
  }
}

export async function rotateRefreshToken(rawToken, { ip, userAgent } = {}) {
  if (!rawToken) {
    throw new AppError('Refresh token is required.', 401)
  }

  const tokenHash = hashToken(rawToken)
  const storedToken = await RefreshToken.findOne({ tokenHash })

  if (!storedToken) {
    throw new AppError('Invalid refresh token.', 401)
  }

  if (storedToken.revokedAt) {
    await RefreshToken.updateMany(
      { familyId: storedToken.familyId, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    )
    throw new AppError('Refresh token reuse detected.', 401)
  }

  if (storedToken.expiresAt.getTime() <= Date.now()) {
    storedToken.revokedAt = new Date()
    await storedToken.save()
    throw new AppError('Refresh token has expired.', 401)
  }

  const nextRefreshToken = createRefreshTokenValue()
  const nextHash = hashToken(nextRefreshToken)

  storedToken.revokedAt = new Date()
  storedToken.replacedByHash = nextHash
  await storedToken.save()

  await RefreshToken.create({
    userId: storedToken.userId,
    tokenHash: nextHash,
    familyId: storedToken.familyId,
    expiresAt: getRefreshTokenExpiryDate(),
    createdByIp: ip,
    userAgent,
  })

  return {
    userId: storedToken.userId,
    refreshToken: nextRefreshToken,
  }
}

export async function revokeRefreshToken(rawToken) {
  if (!rawToken) {
    return
  }

  await RefreshToken.updateOne(
    { tokenHash: hashToken(rawToken), revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  )
}

export async function revokeAllUserRefreshTokens(userId) {
  await RefreshToken.updateMany(
    { userId, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  )
}
