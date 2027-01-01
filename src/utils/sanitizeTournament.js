import { DEFAULT_SCORING_CONFIG } from '../constants/scoring.js'
import { TOURNAMENT_READ_ONLY_STATUSES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { formatDateOnly } from './dateOnly.js'

function toPublicAdmin(user) {
  if (!user) {
    return null
  }

  return {
    id: String(user._id || user.id),
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
  }
}

export function normalizeTournamentStatus(status) {
  if (status === TOURNAMENT_STATUSES.REGISTRATION) {
    return TOURNAMENT_STATUSES.UPCOMING
  }
  return status
}

export function toPublicScoringConfig() {
  return { ...DEFAULT_SCORING_CONFIG }
}

export function toPublicTournament(tournament, { admins = [] } = {}) {
  if (!tournament) {
    return null
  }

  const assignedAdmins = admins.filter(Boolean).map(toPublicAdmin)
  const status = tournament.status

  return {
    id: String(tournament._id),
    name: tournament.name,
    shortName: tournament.shortName || null,
    description: tournament.description || '',
    bannerUrl: tournament.bannerUrl || tournament.logo || '',
    tournamentDate: formatDateOnly(tournament.startDate),
    startDate: formatDateOnly(tournament.startDate),
    endDate: formatDateOnly(tournament.endDate),
    registrationStartDate: formatDateOnly(tournament.registrationStartDate),
    registrationEndDate: formatDateOnly(tournament.registrationEndDate),
    venue: tournament.venue,
    organizer: tournament.organizer || '',
    status,
    displayStatus: normalizeTournamentStatus(status),
    scoringConfig: toPublicScoringConfig(tournament.scoringConfig),
    matchNumberStart: tournament.matchNumberStart || 1,
    defaultMatchDurationMinutes: tournament.defaultMatchDurationMinutes || 45,
    assignedAdminIds: (tournament.assignedAdminIds || []).map((id) => String(id._id || id)),
    assignedAdmins,
    createdBy: tournament.createdBy
      ? {
          id: String(tournament.createdBy._id || tournament.createdBy),
          name: tournament.createdBy.name || null,
          email: tournament.createdBy.email || null,
        }
      : null,
    readOnly: TOURNAMENT_READ_ONLY_STATUSES.includes(status),
    createdAt: tournament.createdAt,
    updatedAt: tournament.updatedAt,
  }
}
