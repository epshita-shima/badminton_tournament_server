import { PLAYER_UPLOAD_PUBLIC_PREFIX } from '../config/uploads.js'
import { AppError } from '../utils/AppError.js'
import { sendSuccess } from '../utils/apiResponse.js'
import { createPlayer, deletePlayer, getPlayerById, listPlayers, updatePlayer } from '../services/playerService.js'

export async function listPlayersHandler(req, res, next) {
  try {
    const result = await listPlayers(req.user, req.query)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function getPlayerHandler(req, res, next) {
  try {
    const player = await getPlayerById(req.user, req.params.playerId)
    return sendSuccess(res, { player })
  } catch (error) {
    return next(error)
  }
}

export async function createPlayerHandler(req, res, next) {
  try {
    const player = await createPlayer(req.user, req.body)
    return sendSuccess(res, { player }, 201)
  } catch (error) {
    return next(error)
  }
}

export async function updatePlayerHandler(req, res, next) {
  try {
    const player = await updatePlayer(req.user, req.params.playerId, req.body)
    return sendSuccess(res, { player })
  } catch (error) {
    return next(error)
  }
}

export async function deletePlayerHandler(req, res, next) {
  try {
    const result = await deletePlayer(req.user, req.params.playerId)
    return sendSuccess(res, result)
  } catch (error) {
    return next(error)
  }
}

export async function uploadPlayerPhotoHandler(req, res, next) {
  try {
    if (!req.file) {
      return next(new AppError('Player photo is required.', 400))
    }

    return sendSuccess(
      res,
      {
        profileImage: `${PLAYER_UPLOAD_PUBLIC_PREFIX}/${req.file.filename}`,
      },
      201,
    )
  } catch (error) {
    return next(error)
  }
}
