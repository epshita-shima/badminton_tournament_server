import { env } from '../config/env.js'
import { sendSuccess } from '../utils/apiResponse.js'
import { clearRefreshTokenCookie, setRefreshTokenCookie } from '../utils/cookies.js'
import { getAuthenticatedUser, loginUser, logoutUser, refreshUserSession } from '../services/authService.js'

function getRequestMeta(req) {
  return {
    ip: req.ip,
    userAgent: req.get('user-agent'),
  }
}

export async function login(req, res, next) {
  try {
    const result = await loginUser({
      email: req.body?.email,
      password: req.body?.password,
      ...getRequestMeta(req),
    })

    setRefreshTokenCookie(res, result.refreshToken)
    return sendSuccess(res, {
      user: result.user,
      accessToken: result.accessToken,
    })
  } catch (error) {
    return next(error)
  }
}

export async function refresh(req, res, next) {
  try {
    const result = await refreshUserSession({
      refreshToken: req.cookies?.[env.cookieName],
      ...getRequestMeta(req),
    })

    setRefreshTokenCookie(res, result.refreshToken)
    return sendSuccess(res, {
      user: result.user,
      accessToken: result.accessToken,
    })
  } catch (error) {
    clearRefreshTokenCookie(res)
    return next(error)
  }
}

export async function logout(req, res, next) {
  try {
    await logoutUser(req.cookies?.[env.cookieName])
    clearRefreshTokenCookie(res)
    return sendSuccess(res, { message: 'Logged out.' })
  } catch (error) {
    return next(error)
  }
}

export async function me(req, res, next) {
  try {
    const user = await getAuthenticatedUser(req.user._id)
    return sendSuccess(res, { user })
  } catch (error) {
    return next(error)
  }
}
