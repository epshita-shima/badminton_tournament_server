import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { MATCH_STATUSES, TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'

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
    const conflict = await Match.findOne({
      tournamentId,
      matchDate,
      startTime,
      status: { $in: ACTIVE_MATCH_STATUSES },
      $or: [{ teamA: { $in: [teamA, teamB] } }, { teamB: { $in: [teamA, teamB] } }],
      ...(excludeMatchId ? { _id: { $ne: excludeMatchId } } : {}),
      ...(excludeSeriesId ? { seriesId: { $ne: excludeSeriesId } } : {}),
    }).lean()

    if (conflict) {
      throw new AppError('A team is already assigned to another active match at this date and start time.', 409)
    }
  }

  return { tournament, teams }
}

export async function assertCourtScheduleAvailable({
  courtId,
  matchDate,
  startTime,
  excludeMatchId,
  excludeSeriesId,
}) {
  if (!courtId || !matchDate || !startTime) {
    return
  }

  const conflict = await Match.findOne({
    courtId,
    matchDate,
    startTime,
    status: { $in: ACTIVE_MATCH_STATUSES },
    ...(excludeMatchId ? { _id: { $ne: excludeMatchId } } : {}),
    ...(excludeSeriesId ? { seriesId: { $ne: excludeSeriesId } } : {}),
  }).lean()

  if (conflict) {
    throw new AppError('This court already has a match scheduled at the same date and start time.', 409)
  }
}
