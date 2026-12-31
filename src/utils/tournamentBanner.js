import fs from 'node:fs/promises'
import path from 'node:path'
import {
  ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS,
  TOURNAMENT_UPLOAD_PUBLIC_PREFIX,
  TOURNAMENT_UPLOADS_DIR,
} from '../config/uploads.js'
import { AppError } from './AppError.js'

function isJpeg(buffer) {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
}

function isPng(buffer) {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  )
}

function isWebp(buffer) {
  return (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  )
}

export function detectTournamentImageType(buffer) {
  if (isJpeg(buffer)) {
    return 'image/jpeg'
  }
  if (isPng(buffer)) {
    return 'image/png'
  }
  if (isWebp(buffer)) {
    return 'image/webp'
  }
  return null
}

export function isLocalTournamentBannerPath(value) {
  return typeof value === 'string' && value.startsWith(`${TOURNAMENT_UPLOAD_PUBLIC_PREFIX}/`) && !value.includes('..')
}

export function toPublicTournamentBannerPath(filename) {
  return `${TOURNAMENT_UPLOAD_PUBLIC_PREFIX}/${filename}`
}

export async function assertValidTournamentImageFile(file) {
  if (!file) {
    return
  }

  const extension = path.extname(file.originalname || '').toLowerCase()
  if (extension && !ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS.includes(extension)) {
    await removeUploadedFile(file.path)
    throw new AppError('Tournament image must be a JPG, JPEG, PNG, or WEBP file.', 400)
  }

  const handle = await fs.open(file.path, 'r')
  const buffer = Buffer.alloc(16)
  await handle.read(buffer, 0, 16, 0)
  await handle.close()

  if (!detectTournamentImageType(buffer)) {
    await removeUploadedFile(file.path)
    throw new AppError('Tournament image must be a JPG, JPEG, PNG, or WEBP file.', 400)
  }
}

export async function removeUploadedFile(filePath) {
  if (!filePath) {
    return
  }

  try {
    await fs.unlink(filePath)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
}

export async function removeLocalTournamentBanner(bannerUrl) {
  if (!isLocalTournamentBannerPath(bannerUrl)) {
    return
  }

  const filename = path.basename(bannerUrl)
  await removeUploadedFile(path.join(TOURNAMENT_UPLOADS_DIR, filename))
}
