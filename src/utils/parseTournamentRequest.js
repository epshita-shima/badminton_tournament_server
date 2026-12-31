import { toPublicTournamentBannerPath } from './tournamentBanner.js'

function parseMaybeJson(value) {
  if (typeof value !== 'string') {
    return value
  }

  const text = value.trim()
  if (!text || !(text.startsWith('{') || text.startsWith('['))) {
    return value
  }

  try {
    return JSON.parse(text)
  } catch {
    return value
  }
}

export function parseTournamentRequest(req) {
  const payload = { ...(req.body || {}) }

  if (payload.scoringConfig !== undefined) {
    payload.scoringConfig = parseMaybeJson(payload.scoringConfig)
  }

  if (payload.assignedAdminIds !== undefined) {
    payload.assignedAdminIds = parseMaybeJson(payload.assignedAdminIds)
  }

  if (req.file) {
    payload.bannerUrl = toPublicTournamentBannerPath(req.file.filename)
    payload.logo = payload.bannerUrl
  }

  return payload
}
