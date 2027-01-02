import { Server } from 'socket.io'
import { env } from './env.js'
import { SOCKET_EVENTS } from '../constants/socketEvents.js'
import { USER_ROLES } from '../constants/roles.js'
import { User } from '../models/User.js'
import { Match } from '../models/Match.js'
import { Tournament } from '../models/Tournament.js'
import { logger } from '../utils/logger.js'
import { verifyAccessToken } from '../utils/tokens.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canAccessTournament } from '../services/tournamentService.js'

let io

export function matchRoom(matchId) {
  return `match:${String(matchId)}`
}

export function liveMatchesRoom() {
  return 'live-matches'
}

async function resolveSocketUser(socket) {
  const token = socket.handshake.auth?.token || socket.handshake.query?.token
  if (!token) {
    return null
  }

  const payload = verifyAccessToken(String(token))
  const user = await User.findById(payload.sub)
  if (!user || !user.isActive) {
    return null
  }

  if ((user.tokenVersion || 0) !== (payload.tokenVersion || 0)) {
    return null
  }

  return user
}

async function canSubscribeToMatch(user, matchId) {
  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId).select('tournamentId').lean()
  if (!match) {
    return false
  }

  if (!user) {
    return true
  }

  if (user.role === USER_ROLES.TOURNAMENT_ADMIN) {
    const tournament = await Tournament.findById(match.tournamentId).lean()
    return canAccessTournament(user, tournament)
  }

  return (
    user.role === USER_ROLES.SUPER_ADMIN ||
    user.role === USER_ROLES.SCOREKEEPER ||
    user.role === USER_ROLES.VIEWER
  )
}

export function initializeSocket(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: env.clientOrigin,
      methods: ['GET', 'POST'],
    },
  })

  io.use(async (socket, next) => {
    try {
      socket.user = await resolveSocketUser(socket)
      next()
    } catch {
      socket.user = null
      next()
    }
  })

  io.on(SOCKET_EVENTS.CONNECTION, (socket) => {
    logger.info(`Socket connected: ${socket.id}`)

    socket.on(SOCKET_EVENTS.MATCH_SUBSCRIBE, async (payload, ack) => {
      try {
        const matchId = typeof payload === 'string' ? payload : payload?.matchId
        const allowed = await canSubscribeToMatch(socket.user, matchId)
        if (!allowed) {
          const error = { success: false, message: 'You are not allowed to watch this match.' }
          if (typeof ack === 'function') ack(error)
          return
        }

        await socket.join(matchRoom(matchId))
        if (typeof ack === 'function') ack({ success: true, matchId: String(matchId) })
      } catch (error) {
        if (typeof ack === 'function') {
          ack({ success: false, message: error.message || 'Unable to subscribe to this match.' })
        }
      }
    })

    socket.on(SOCKET_EVENTS.MATCH_UNSUBSCRIBE, async (payload, ack) => {
      const matchId = typeof payload === 'string' ? payload : payload?.matchId
      if (matchId) {
        await socket.leave(matchRoom(matchId))
      }
      if (typeof ack === 'function') ack({ success: true })
    })

    socket.on(SOCKET_EVENTS.LIVE_SUBSCRIBE, async (_payload, ack) => {
      await socket.join(liveMatchesRoom())
      if (typeof ack === 'function') ack({ success: true })
    })

    socket.on(SOCKET_EVENTS.LIVE_UNSUBSCRIBE, async (_payload, ack) => {
      await socket.leave(liveMatchesRoom())
      if (typeof ack === 'function') ack({ success: true })
    })

    socket.on(SOCKET_EVENTS.DISCONNECT, (reason) => {
      logger.info(`Socket disconnected: ${socket.id} (${reason})`)
    })
  })

  logger.info('Socket.IO server initialized.')
  return io
}

export function getSocketServer() {
  if (!io) {
    throw new Error('Socket.IO has not been initialized.')
  }

  return io
}

export function emitMatchScoreUpdate(matchId, payload) {
  if (!io) {
    return
  }

  const statusPayload = {
    matchId: String(matchId),
    status: payload?.match?.status || payload?.status,
  }

  io.to(matchRoom(matchId)).emit(SOCKET_EVENTS.MATCH_SCORE_UPDATED, payload)
  io.to(matchRoom(matchId)).emit(SOCKET_EVENTS.MATCH_STATUS_UPDATED, statusPayload)
  io.to(liveMatchesRoom()).emit(SOCKET_EVENTS.MATCH_SCORE_UPDATED, payload)
  io.to(liveMatchesRoom()).emit(SOCKET_EVENTS.MATCH_STATUS_UPDATED, statusPayload)
}

export async function closeSocketServer() {
  if (!io) {
    return
  }

  await io.close()
  io = undefined
  logger.info('Socket.IO server closed.')
}
