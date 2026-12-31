import crypto from 'node:crypto'
import path from 'node:path'
import multer from 'multer'
import {
  ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS,
  ALLOWED_TOURNAMENT_IMAGE_MIME_TYPES,
  MAX_TOURNAMENT_IMAGE_BYTES,
  TOURNAMENT_UPLOADS_DIR,
  ensureUploadDirectories,
} from '../config/uploads.js'
import { AppError } from '../utils/AppError.js'
import { assertValidTournamentImageFile } from '../utils/tournamentBanner.js'

ensureUploadDirectories()

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, TOURNAMENT_UPLOADS_DIR)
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
    fileSize: MAX_TOURNAMENT_IMAGE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname || '').toLowerCase()
    const mimeAllowed = !file.mimetype || ALLOWED_TOURNAMENT_IMAGE_MIME_TYPES.includes(file.mimetype)
    const extensionAllowed = !extension || ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS.includes(extension)

    if (!mimeAllowed || !extensionAllowed) {
      callback(new AppError('Tournament image must be a JPG, JPEG, PNG, or WEBP file.', 400))
      return
    }

    callback(null, true)
  },
})

export function uploadTournamentBanner(req, res, next) {
  upload.single('banner')(req, res, async (error) => {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        next(new AppError('Tournament image must be 5 MB or smaller.', 400))
        return
      }

      if (error.code === 'LIMIT_UNEXPECTED_FILE') {
        next(new AppError('Only one tournament cover image can be uploaded.', 400))
        return
      }

      next(error instanceof AppError ? error : new AppError(error.message || 'Unable to upload tournament image.', 400))
      return
    }

    try {
      await assertValidTournamentImageFile(req.file)
      next()
    } catch (validationError) {
      next(validationError)
    }
  })
}
