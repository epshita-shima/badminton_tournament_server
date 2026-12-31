import { MATCH_STATUSES, MATCH_WIN_POINTS } from '../constants/statuses.js'
import { formatDateOnly } from './dateOnly.js'
import { toPublicTeam } from './sanitizeTeam.js'
import { toPublicCourt } from './sanitizeCourt.js'
import { idsAreEqual } from './objectId.js'

export function formatMatchCode(matchNumber) {
  return `MNR-${String(matchNumber).padStart(3, '0')}`
}

function publicTeam(team) {
  if (!team) {
    return null
  }

  if (typeof team === 'object' && team.name) {
    return toPublicTeam(team)
  }

  return { id: String(team._id || team) }
}

function publicCourt(court) {
  if (!court) {
    return null
  }

  if (typeof court === 'object' && court.name) {
    return toPublicCourt(court)
  }

  return { id: String(court._id || court) }
}

function publicScorekeeper(user) {
  if (!user) {
    return null
  }

  if (typeof user === 'object' && (user.name || user.email)) {
    return {
      id: String(user._id || user.id),
      name: user.name || '',
      email: user.email || '',
      role: user.role || '',
      employeeId: user.employeeId || null,
    }
  }

  return { id: String(user._id || user) }
}

export function toPublicMatch(match) {
  if (!match) {
    return null
  }

  const tournament = match.tournamentId && typeof match.tournamentId === 'object' ? match.tournamentId : null
  const court = publicCourt(match.courtId)
  const scorekeeper = publicScorekeeper(match.assignedScorekeeperId)

  return {
    id: String(match._id || match.id),
    tournamentId: String(tournament?._id || match.tournamentId),
    tournamentName: tournament?.name || '',
    matchNumber: match.matchNumber,
    matchCode: formatMatchCode(match.matchNumber),
    teamA: publicTeam(match.teamA),
    teamB: publicTeam(match.teamB),
    status: match.status,
    matchDate: formatDateOnly(match.matchDate) || formatDateOnly(match.scheduledAt),
    startTime: match.startTime || '',
    notes: match.notes || '',
    scheduledAt: match.scheduledAt || null,
    startedAt: match.startedAt || null,
    completedAt: match.completedAt || null,
    courtId: court?.id || (match.courtId ? String(match.courtId._id || match.courtId) : null),
    court,
    assignedScorekeeperId: scorekeeper?.id || null,
    assignedScorekeeper: scorekeeper,
    seriesId: match.seriesId ? String(match.seriesId._id || match.seriesId) : null,
    seriesMatchNumber: match.seriesMatchNumber || null,
    winnerTeamId: match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null,
    matchWinner: match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null,
    teamATotalPoints: match.teamATotalPoints || 0,
    teamBTotalPoints: match.teamBTotalPoints || 0,
    totalRallyPoints: {
      teamA: match.teamATotalPoints || 0,
      teamB: match.teamBTotalPoints || 0,
    },
    teamAMatchPoints:
      match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, match.teamA?._id || match.teamA)
        ? MATCH_WIN_POINTS
        : 0,
    teamBMatchPoints:
      match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, match.teamB?._id || match.teamB)
        ? MATCH_WIN_POINTS
        : 0,
    matchPoints: {
      teamA:
        match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, match.teamA?._id || match.teamA)
          ? MATCH_WIN_POINTS
          : 0,
      teamB:
        match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, match.teamB?._id || match.teamB)
          ? MATCH_WIN_POINTS
          : 0,
    },
    assignmentHistory: (match.assignmentHistory || []).map((entry) => {
      const historyCourt = publicCourt(entry.courtId)
      const historyScorekeeper = publicScorekeeper(entry.assignedScorekeeperId)
      return {
        courtId: historyCourt?.id || (entry.courtId ? String(entry.courtId._id || entry.courtId) : null),
        court: historyCourt,
        assignedScorekeeperId: historyScorekeeper?.id || null,
        assignedScorekeeper: historyScorekeeper,
        assignedBy: entry.assignedBy ? String(entry.assignedBy._id || entry.assignedBy) : null,
        assignedAt: entry.assignedAt || null,
        action: entry.action || 'assigned',
      }
    }),
    createdBy: match.createdBy
      ? {
          id: String(match.createdBy._id || match.createdBy),
          name: match.createdBy.name || null,
        }
      : null,
    createdAt: match.createdAt,
    updatedAt: match.updatedAt,
  }
}
