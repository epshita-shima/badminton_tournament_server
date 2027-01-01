import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { MATCH_STATUSES, TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  assertScheduleConflicts,
  matchDurationMinutes,
} from './scheduleValidationService.js'

const ACTIVE_MATCH_STATUSES = [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE]

export function assertTwoDifferentTeams(teamA, teamB) {
  if (!teamA || !teamB) {
    throw new AppError('Each match must contain two teams.', 400)
  }

  if (idsAreEqual(teamA, teamB)) {
    throw new AppError('A team cannot play against itself.', 400)
  }
}

function rosterPlayerId(player) {
  return String(player?._id || player?.id || player)
}

export function isTeamEligible(team) {
  return (
    team &&
    team.registrationStatus === TEAM_REGISTRATION_STATUSES.REGISTERED &&
    Array.isArray(team.players) &&
    team.players.length === 2 &&
    rosterPlayerId(team.players[0]) !== rosterPlayerId(team.players[1])
  )
}

export async function assertMatchIntegrity({
  tournamentId,
  teamA,
  teamB,
  excludeMatchId,
  excludeSeriesId,
  matchDate,
  startTime,
  durationMinutes,
}) {
  assertValidObjectId(tournamentId, 'tournamentId')
  assertValidObjectId(teamA, 'teamA')
  assertValidObjectId(teamB, 'teamB')
  assertTwoDifferentTeams(teamA, teamB)

  const tournament = await Tournament.findById(tournamentId).lean()
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  const teams = await Team.find({ _id: { $in: [teamA, teamB] } }).lean()
  if (teams.length !== 2) {
    throw new AppError('Both teams must exist.', 400)
  }

  const invalidTeam = teams.find((team) => !idsAreEqual(team.tournamentId, tournamentId))
  if (invalidTeam) {
    throw new AppError('Both teams must belong to the same tournament as the match.', 400)
  }

  const ineligibleTeam = teams.find((team) => !isTeamEligible(team))
  if (ineligibleTeam) {
    throw new AppError('Both teams must be registered and contain exactly two players.', 400)
  }

  if (excludeMatchId) {
    assertValidObjectId(excludeMatchId, 'matchId')
    const existingMatch = await Match.findById(excludeMatchId).lean()
    if (!existingMatch) {
      throw new AppError('Match not found.', 404)
    }
  }

  if (matchDate && startTime) {
    await assertScheduleConflicts({
      tournament,
      matchDate,
      startTime,
      durationMinutes: durationMinutes || matchDurationMinutes({}, tournament),
      teamA,
      teamB,
      excludeMatchId,
      excludeSeriesId,
    })
  }

  return { tournament, teams }
}

export async function assertCourtScheduleAvailable({
  courtId,
  matchDate,
  startTime,
  durationMinutes,
  tournamentId,
  excludeMatchId,
  excludeSeriesId,
}) {
  if (!courtId || !matchDate || !startTime) {
    return
  }

  const existing = excludeMatchId ? await Match.findById(excludeMatchId).select('tournamentId teamA teamB durationMinutes').lean() : null
  const resolvedTournamentId = tournamentId || existing?.tournamentId
  const tournament = resolvedTournamentId ? await Tournament.findById(resolvedTournamentId).lean() : null
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  await assertScheduleConflicts({
    tournament,
    matchDate,
    startTime,
    durationMinutes: durationMinutes || existing?.durationMinutes || matchDurationMinutes({}, tournament),
    courtId,
    teamA: existing?.teamA,
    teamB: existing?.teamB,
    excludeMatchId,
    excludeSeriesId,
  })
}
