import { formatDateOnly, weekdayInDhaka } from './dateOnly.js'
import { publicGroupFields } from './groupDisplay.js'
import { toPublicTeam } from './sanitizeTeam.js'
import { toPublicCourt } from './sanitizeCourt.js'
import { matchPointsForTeams, matchTournamentPointsDisplay } from '../services/standingsCalculation.js'
import { MATCH_STATUSES } from '../constants/statuses.js'
import { competitionKey, competitionLabel } from './competitionLabel.js'
import { displayMatchNumber } from './matchNumber.js'

export function formatMatchCode(matchNumber) {
  return displayMatchNumber(matchNumber)
}

export function formatScheduleNumber(matchNumber) {
  return displayMatchNumber(matchNumber)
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

  if (typeof user === 'object' && (user.name || user.email || user.role)) {
    return {
      id: String(user._id || user.id),
      name: user.name || '',
      role: user.role || '',
    }
  }

  return { id: String(user._id || user) }
}

export function toPublicMatch(match, games) {
  if (!match) {
    return null
  }

  const points = Array.isArray(games) ? matchPointsForTeams(match, games) : { teamA: 0, teamB: 0 }
  const displayedPoints = Array.isArray(games)
    ? matchTournamentPointsDisplay(match, games)
    : matchTournamentPointsDisplay(match, [])

  const tournament = match.tournamentId && typeof match.tournamentId === 'object' ? match.tournamentId : null
  const court = publicCourt(match.courtId)
  const scorekeeper = publicScorekeeper(match.assignedScorekeeperId)

  return {
    id: String(match._id || match.id),
    tournamentId: String(tournament?._id || match.tournamentId),
    tournamentName: tournament?.name || '',
    ...publicGroupFields(match, tournament),
    matchNumber: displayMatchNumber(match.matchNumber),
    matchCode: formatMatchCode(match.matchNumber),
    scheduleNumber: formatScheduleNumber(match.matchNumber),
    stage: match.stage || '',
    competition: competitionKey(match),
    competitionLabel: competitionLabel(match),
    roundName: match.roundName || '',
    durationMinutes: match.durationMinutes || null,
    teamA: publicTeam(match.teamA),
    teamB: publicTeam(match.teamB),
    teamAPlaceholder: match.teamAPlaceholder || '',
    teamBPlaceholder: match.teamBPlaceholder || '',
    bracketKey: match.bracketKey || '',
    fixtureKey: match.fixtureKey || '',
    teamASource: match.teamASource || null,
    teamBSource: match.teamBSource || null,
    progressionConflict: Boolean(match.progressionConflict),
    progressionConflictMessage: match.progressionConflictMessage || '',
    status: match.status,
    matchDate: formatDateOnly(match.matchDate) || formatDateOnly(match.scheduledAt),
    day: weekdayInDhaka(match.matchDate || match.scheduledAt),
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
    teamAMatchPoints: points.teamA,
    teamBMatchPoints: points.teamB,
    matchPoints: {
      teamA: points.teamA,
      teamB: points.teamB,
    },
    teamATournamentPoints: displayedPoints.teamA,
    teamBTournamentPoints: displayedPoints.teamB,
    tournamentPointsFinal: displayedPoints.final,
    tournamentPointsStatus: displayedPoints.status,
    tournamentPointsLabel: displayedPoints.label,
    matchCompleted: match.status === MATCH_STATUSES.COMPLETED,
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
