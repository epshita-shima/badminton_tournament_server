import { Court } from '../models/Court.js'
import { Match } from '../models/Match.js'
import { COURT_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'

export const DEFAULT_MATCH_DURATION_MINUTES = 45
const BLOCKING_STATUSES = [
  MATCH_STATUSES.SCHEDULED,
  MATCH_STATUSES.READY,
  MATCH_STATUSES.LIVE,
  MATCH_STATUSES.COMPLETED,
]

export function matchDurationMinutes(match, tournament) {
  return match?.durationMinutes || tournament?.defaultMatchDurationMinutes || DEFAULT_MATCH_DURATION_MINUTES
}

export function timeToMinutes(startTime) {
  const [hours, minutes] = String(startTime || '').split(':').map(Number)
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) {
    return null
  }
  return hours * 60 + minutes
}

export function rangesOverlap(startA, durationA, startB, durationB) {
  return startA < startB + durationB && startB < startA + durationA
}

function fixtureKey(teamA, teamB) {
  return [String(teamA), String(teamB)].sort().join(':')
}

function scheduleWindow(match, tournament) {
  const start = timeToMinutes(match.startTime)
  if (start === null || !match.matchDate) {
    return null
  }
  return {
    start,
    duration: matchDurationMinutes(match, tournament),
    date: new Date(match.matchDate).toISOString().slice(0, 10),
  }
}

async function loadBlockingMatches({ tournamentId, matchDate, excludeMatchId, excludeSeriesId }) {
  return Match.find({
    tournamentId,
    matchDate,
    status: { $in: BLOCKING_STATUSES },
    ...(excludeMatchId ? { _id: { $ne: excludeMatchId } } : {}),
    ...(excludeSeriesId ? { seriesId: { $ne: excludeSeriesId } } : {}),
  })
    .select('teamA teamB courtId matchDate startTime durationMinutes matchNumber stage groupId subGroupId roundName status')
    .lean()
}

export async function assertActiveCourt(courtId) {
  if (!courtId) {
    return null
  }
  assertValidObjectId(courtId, 'courtId')
  const court = await Court.findById(courtId)
  if (!court) {
    throw new AppError('Court not found.', 404)
  }
  if (court.status !== COURT_STATUSES.ACTIVE) {
    throw new AppError('Inactive courts cannot receive a new match assignment.', 409)
  }
  return court
}

export async function assertScheduleConflicts({
  tournament,
  matchDate,
  startTime,
  durationMinutes,
  courtId,
  teamA,
  teamB,
  excludeMatchId,
  excludeSeriesId,
}) {
  if (!matchDate || !startTime) {
    return
  }

  const start = timeToMinutes(startTime)
  const duration = durationMinutes || matchDurationMinutes({}, tournament)
  if (start + duration > 24 * 60) {
    throw new AppError('Match duration cannot extend past midnight.', 400)
  }

  const others = await loadBlockingMatches({
    tournamentId: tournament._id,
    matchDate,
    excludeMatchId,
    excludeSeriesId,
  })

  for (const other of others) {
    const window = scheduleWindow(other, tournament)
    if (!window || !rangesOverlap(start, duration, window.start, window.duration)) {
      continue
    }

    if (courtId && other.courtId && idsAreEqual(courtId, other.courtId)) {
      throw new AppError('This court already has a match that overlaps this time.', 409)
    }

    const otherTeams = [other.teamA, other.teamB].filter(Boolean)
    const requestedTeams = [teamA, teamB].filter(Boolean)
    if (requestedTeams.some((teamId) => otherTeams.some((otherTeamId) => idsAreEqual(teamId, otherTeamId)))) {
      throw new AppError('A selected pair is already scheduled in an overlapping match.', 409)
    }
  }
}

export async function assertDuplicateLeagueFixture({
  tournamentId,
  stage,
  groupId,
  subGroupId,
  roundName,
  teamA,
  teamB,
  excludeMatchId,
}) {
  if (stage !== 'league' || !teamA || !teamB) {
    return
  }

  const existing = await Match.find({
    tournamentId,
    status: { $ne: MATCH_STATUSES.CANCELLED },
    $and: [
      { $or: [{ stage: 'league' }, { stage: { $exists: false } }, { stage: null }, { stage: '' }] },
      { $or: [{ groupId: groupId || null }, ...(groupId ? [] : [{ groupId: { $exists: false } }])] },
      { $or: [{ subGroupId: subGroupId || null }, ...(subGroupId ? [] : [{ subGroupId: { $exists: false } }])] },
      { $or: [{ roundName: roundName || '' }, ...(roundName ? [] : [{ roundName: { $exists: false } }, { roundName: null }])] },
    ],
    ...(excludeMatchId ? { _id: { $ne: excludeMatchId } } : {}),
  })
    .select('teamA teamB')
    .lean()

  const key = fixtureKey(teamA, teamB)
  if (existing.some((match) => match.teamA && match.teamB && fixtureKey(match.teamA, match.teamB) === key)) {
    throw new AppError('These two pairs are already scheduled in this league group, stage, and round.', 409)
  }
}

export function assertLeagueParticipants(tournament, { stage, groupId, subGroupId, teams }) {
  if (stage !== 'league') {
    return
  }
  if (!groupId) {
    throw new AppError('Select a group for a league match.', 400)
  }

  const group = tournament.groups.id(groupId)
  if (!group) {
    throw new AppError('The selected group does not belong to this tournament.', 400)
  }
  if (group.hasSubGroups && !subGroupId) {
    throw new AppError(`Select a sub-group for ${group.name}.`, 400)
  }
  if (!group.hasSubGroups && subGroupId) {
    throw new AppError(`${group.name} does not use sub-groups.`, 400)
  }
  if (subGroupId && !group.subGroups.id(subGroupId)) {
    throw new AppError(`The selected sub-group does not belong to ${group.name}.`, 400)
  }

  for (const team of teams) {
    if (!idsAreEqual(team.groupId, groupId) || String(team.subGroupId || '') !== String(subGroupId || '')) {
      throw new AppError('Both pairs must belong to the selected league group.', 400)
    }
  }
}
