import { User } from '../models/User.js'
import { AppError } from '../utils/AppError.js'
import { verifyAccessToken } from '../utils/tokens.js'

export async function authenticate(req, _res, next) {
  try {
    const header = req.headers.authorization || ''
    const [scheme, token] = header.split(' ')

    if (scheme !== 'Bearer' || !token) {
      throw new AppError('Authentication required.', 401)
    }

    let payload
    try {
      payload = verifyAccessToken(token)
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        throw new AppError('Access token has expired.', 401)
      }
      throw new AppError('Invalid access token.', 401)
    }

    const user = await User.findById(payload.sub)
    if (!user || !user.isActive) {
      throw new AppError('Authentication is no longer valid.', 401)
    }

    if ((user.tokenVersion || 0) !== (payload.tokenVersion || 0)) {
      throw new AppError('Authentication is no longer valid.', 401)
    }

    req.user = user
    next()
  } catch (error) {
    next(error)
  }
}
