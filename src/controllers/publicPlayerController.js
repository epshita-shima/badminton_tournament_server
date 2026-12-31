import { sendSuccess } from '../utils/apiResponse.js'
import { getPublicPlayerProfile, listPublicPlayers } from '../services/publicPlayerService.js'

export async function listPublicPlayersHandler(req, res, next) {
  try {
    const result = await listPublicPlayers(req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getPublicPlayerHandler(req, res, next) {
  try {
    const player = await getPublicPlayerProfile(req.params.playerId)
    return sendSuccess(res, { player })
  } catch (error) {
    return next(error)
  }
}
