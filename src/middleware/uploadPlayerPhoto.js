import crypto from 'node:crypto'
import path from 'node:path'
import multer from 'multer'
import {
  ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS,
  ALLOWED_TOURNAMENT_IMAGE_MIME_TYPES,
  MAX_PLAYER_IMAGE_BYTES,
  PLAYER_UPLOADS_DIR,
  ensureUploadDirectories,
} from '../config/uploads.js'
import { AppError } from '../utils/AppError.js'
import { detectTournamentImageType, removeUploadedFile } from '../utils/tournamentBanner.js'
import fs from 'node:fs/promises'

ensureUploadDirectories()

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, PLAYER_UPLOADS_DIR)
  },
  filename: (_req, file, callback) => {
    const extension = path.extname(file.originalname || '').toLowerCase()
    const safeExtension = ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS.includes(extension) ? extension : '.jpg'
    callback(null, `${Date.now()}-${crypto.randomUUID()}${safeExtension}`)
  },
})

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_PLAYER_IMAGE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname || '').toLowerCase()
    const mimeAllowed = !file.mimetype || ALLOWED_TOURNAMENT_IMAGE_MIME_TYPES.includes(file.mimetype)
    const extensionAllowed = !extension || ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS.includes(extension)

    if (!mimeAllowed || !extensionAllowed) {
      callback(new AppError('Player photo must be a JPG, JPEG, PNG, or WEBP file.', 400))
      return
    }

    callback(null, true)
  },
})

async function assertValidPlayerPhoto(file) {
  if (!file) {
    return
  }

  const handle = await fs.open(file.path, 'r')
  const buffer = Buffer.alloc(16)
  await handle.read(buffer, 0, 16, 0)
  await handle.close()

  if (!detectTournamentImageType(buffer)) {
    await removeUploadedFile(file.path)
    throw new AppError('Player photo must be a JPG, JPEG, PNG, or WEBP file.', 400)
  }
}

export function uploadPlayerPhoto(req, res, next) {
  upload.single('photo')(req, res, async (error) => {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        next(new AppError('Player photo must be 5 MB or smaller.', 400))
        return
      }

      next(error instanceof AppError ? error : new AppError(error.message || 'Unable to upload player photo.', 400))
      return
    }

    try {
      await assertValidPlayerPhoto(req.file)
      next()
    } catch (validationError) {
      next(validationError)
    }
  })
}
