import { MATCH_STATUSES, MATCH_WIN_POINTS } from '../constants/statuses.js'
import { formatDateOnly } from './dateOnly.js'
import { formatMatchCode } from './sanitizeMatch.js'
import { toPublicTeam } from './sanitizeTeam.js'
import { toPublicCourt } from './sanitizeCourt.js'
import { idsAreEqual } from './objectId.js'

export function formatSeriesCode(seriesNumber) {
  return `SER-${String(seriesNumber).padStart(3, '0')}`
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

export function toPublicSeries(series, matches = []) {
  if (!series) {
    return null
  }

  const tournament = series.tournamentId && typeof series.tournamentId === 'object' ? series.tournamentId : null
  const court = publicCourt(series.courtId)
  const scorekeeper = publicScorekeeper(series.assignedScorekeeperId)

  return {
    id: String(series._id || series.id),
    tournamentId: String(tournament?._id || series.tournamentId),
    tournamentName: tournament?.name || '',
    seriesNumber: series.seriesNumber,
    seriesCode: formatSeriesCode(series.seriesNumber),
    teamA: publicTeam(series.teamA),
    teamB: publicTeam(series.teamB),
    courtId: court?.id || (series.courtId ? String(series.courtId._id || series.courtId) : null),
    court,
    assignedScorekeeperId: scorekeeper?.id || null,
    assignedScorekeeper: scorekeeper,
    status: series.status,
    teamAMatchWins: series.teamAMatchWins || 0,
    teamBMatchWins: series.teamBMatchWins || 0,
    winnerTeamId: series.winnerTeamId ? String(series.winnerTeamId._id || series.winnerTeamId) : null,
    seriesWinner: series.winnerTeamId ? String(series.winnerTeamId._id || series.winnerTeamId) : null,
    teamATournamentPoints: series.teamATournamentPoints || 0,
    teamBTournamentPoints: series.teamBTournamentPoints || 0,
    seriesTournamentPoints: {
      teamA: series.teamATournamentPoints || 0,
      teamB: series.teamBTournamentPoints || 0,
    },
    matchDate: formatDateOnly(series.matchDate),
    startTime: series.startTime || '',
    startedAt: series.startedAt || null,
    completedAt: series.completedAt || null,
    matches: matches.map((match) => {
      const completed = match.status === MATCH_STATUSES.COMPLETED
      const teamAId = series.teamA?._id || series.teamA
      const teamBId = series.teamB?._id || series.teamB
      const teamAMatchPoints = completed && idsAreEqual(match.winnerTeamId, teamAId) ? MATCH_WIN_POINTS : 0
      const teamBMatchPoints = completed && idsAreEqual(match.winnerTeamId, teamBId) ? MATCH_WIN_POINTS : 0
      return {
        id: String(match._id || match.id),
        matchNumber: formatMatchCode(match.matchNumber),
        matchCode: formatMatchCode(match.matchNumber),
        seriesMatchNumber: match.seriesMatchNumber,
        status: match.status,
        winnerTeamId: match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null,
        matchWinner: match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null,
        teamATotalPoints: match.teamATotalPoints || 0,
        teamBTotalPoints: match.teamBTotalPoints || 0,
        teamAMatchPoints,
        teamBMatchPoints,
        matchPoints: {
          teamA: teamAMatchPoints,
          teamB: teamBMatchPoints,
        },
      }
    }),
    createdAt: series.createdAt,
    updatedAt: series.updatedAt,
  }
}
