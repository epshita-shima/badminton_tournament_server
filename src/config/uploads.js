import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { env } from './env.js'

const currentDir = path.dirname(fileURLToPath(import.meta.url))

export const UPLOADS_ROOT = env.isTest
  ? path.join(os.tmpdir(), 'btm-test-uploads')
  : path.resolve(currentDir, '../../uploads')
export const TOURNAMENT_UPLOADS_DIR = path.join(UPLOADS_ROOT, 'tournaments')
export const PLAYER_UPLOADS_DIR = path.join(UPLOADS_ROOT, 'players')
export const TOURNAMENT_UPLOAD_PUBLIC_PREFIX = '/uploads/tournaments'
export const PLAYER_UPLOAD_PUBLIC_PREFIX = '/uploads/players'
export const MAX_TOURNAMENT_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_PLAYER_IMAGE_BYTES = 5 * 1024 * 1024
export const ALLOWED_TOURNAMENT_IMAGE_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
export const ALLOWED_TOURNAMENT_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp']

function directoryExists(directoryPath) {
  try {
    return fs.statSync(directoryPath).isDirectory()
  } catch {
    return false
  }
}

function ensureDirectory(directoryPath) {
  if (directoryExists(directoryPath)) {
    return
  }

  try {
    fs.mkdirSync(directoryPath, { recursive: true })
  } catch (error) {
    if (directoryExists(directoryPath)) {
      return
    }

    // Vercel serverless filesystems are read-only except /tmp. Existing bundled
    // upload folders can still be read; missing folders must not crash startup.
    if (process.env.VERCEL) {
      return
    }

    throw error
  }
}

export function ensureUploadDirectories() {
  ensureDirectory(TOURNAMENT_UPLOADS_DIR)
  ensureDirectory(PLAYER_UPLOADS_DIR)
}
