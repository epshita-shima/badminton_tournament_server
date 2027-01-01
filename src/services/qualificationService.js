import { Match } from '../models/Match.js'
import { QualificationEvent } from '../models/QualificationEvent.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import {
  MATCH_STATUSES,
  TEAM_QUALIFICATION_STATUSES,
  TOURNAMENT_STATUSES,
} from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { formatDateOnly } from '../utils/dateOnly.js'
import { pairDisplayName, teamPairPopulate } from '../utils/teamDisplay.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  validateQualificationChangeInput,
  validateQualificationRestoreInput,
} from '../validators/qualificationValidators.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { withSafeTransaction } from './transactionService.js'
import { buildLeagueQualificationReview } from './qualificationReviewService.js'

const UNFINISHED_MATCH_STATUSES = [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE]

function sessionOption(session) {
  return session ? { session } : {}
}

function currentQualificationStatus(team) {
  return team.qualificationStatus || TEAM_QUALIFICATION_STATUSES.PENDING
}

function canManageQualification(actor, tournament) {
  return canManageTournaments(actor) && canAccessTournament(actor, tournament, { write: true })
}

async function loadTournamentForActor(actor, tournamentId, { write = false } = {}) {
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  if (!canAccessTournament(actor, tournament, { write })) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  return tournament
}

async function loadTeamInTournament(tournamentId, teamId, session) {
  assertValidObjectId(teamId, 'teamId')
  const query = Team.findById(teamId)
  const team = session ? await query.session(session) : await query
  if (!team) {
    throw new AppError('Team not found.', 404)
  }

  if (!idsAreEqual(team.tournamentId, tournamentId)) {
    throw new AppError('This team does not belong to the selected tournament.', 400)
  }

  return team
}

function teamMatchFilter(teamId) {
  return { $or: [{ teamA: teamId }, { teamB: teamId }] }
}

async function getUnfinishedMatches(teamId, session) {
  const query = Match.find({
    ...teamMatchFilter(teamId),
    status: { $in: UNFINISHED_MATCH_STATUSES },
    stage: { $ne: 'knockout' },
  }).select('matchNumber status stage')
  return session ? query.session(session) : query
}

function serializeHistoryEvent(event, actor) {
  const changedBy = event.changedBy && typeof event.changedBy === 'object' ? event.changedBy : null
  const team = event.teamId && typeof event.teamId === 'object' ? event.teamId : null
  const includeEmail = canManageTournaments(actor)

  return {
    id: String(event._id),
    tournamentId: String(event.tournamentId?._id || event.tournamentId),
    teamId: String(team?._id || event.teamId),
    teamName: team?.name || '',
    pairName: pairDisplayName(team),
    previousStatus: event.previousStatus,
    newStatus: event.newStatus,
    action: event.action,
    reason: event.reason || '',
    changedBy: changedBy
      ? {
          id: String(changedBy._id),
          name: changedBy.name || '',
          ...(includeEmail ? { email: changedBy.email || '' } : {}),
        }
      : { id: String(event.changedBy) },
    changedAt: event.changedAt || event.createdAt,
  }
}

function opponentFor(match, teamId) {
  return idsAreEqual(match.teamA?._id || match.teamA, teamId) ? match.teamB : match.teamA
}

function serializeMatchHistoryItem(match, teamId) {
  const opponent = opponentFor(match, teamId)
  const winnerTeamId = match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null
  let result = 'pending'
  if (match.status === MATCH_STATUSES.COMPLETED) {
    result = winnerTeamId && idsAreEqual(winnerTeamId, teamId) ? 'won' : 'lost'
  } else if (match.status === MATCH_STATUSES.CANCELLED) {
    result = 'cancelled'
  }

  return {
    id: String(match._id),
    matchCode: formatMatchCode(match.matchNumber),
    matchNumber: formatMatchCode(match.matchNumber),
    roundName: match.roundName || '',
    status: match.status,
    result,
    opponent: opponent
      ? { id: String(opponent._id || opponent), name: opponent.name || '', pairName: pairDisplayName(opponent) }
      : null,
    winnerTeamId,
    matchDate: formatDateOnly(match.matchDate) || formatDateOnly(match.scheduledAt),
    startTime: match.startTime || '',
    completedAt: match.completedAt || null,
  }
}

function buildStanding(team, matches) {
  const completed = matches.filter((match) => match.status === MATCH_STATUSES.COMPLETED)
  const unfinished = matches.filter((match) => UNFINISHED_MATCH_STATUSES.includes(match.status))
  const won = completed.filter((match) => idsAreEqual(match.winnerTeamId, team._id)).length
  const lost = completed.length - won

  return {
    teamId: String(team._id),
    teamName: team.name,
    pairName: pairDisplayName(team),
    officialTeamId: team.officialTeamId || null,
    registrationStatus: team.registrationStatus,
    qualificationStatus: currentQualificationStatus(team),
    played: completed.length,
    won,
    lost,
    unfinishedMatches: unfinished.length,
    canQualify: unfinished.length === 0,
    players: (team.players || []).map((player) => ({
      id: String(player._id || player),
      name: player.name || '',
    })),
  }
}

export async function getTournamentQualification(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const [teams, matches] = await Promise.all([
    Team.find({ tournamentId: tournament._id }).populate('players', 'name').sort({ name: 1 }),
    Match.find({ tournamentId: tournament._id, stage: { $ne: 'knockout' } }).select(
      'teamA teamB status winnerTeamId stage',
    ),
  ])

  const matchesByTeam = new Map()
  for (const team of teams) {
    matchesByTeam.set(String(team._id), [])
  }
  for (const match of matches) {
    const teamAId = String(match.teamA)
    const teamBId = String(match.teamB)
    if (matchesByTeam.has(teamAId)) matchesByTeam.get(teamAId).push(match)
    if (matchesByTeam.has(teamBId)) matchesByTeam.get(teamBId).push(match)
  }

  const standings = teams.map((team) => buildStanding(team, matchesByTeam.get(String(team._id)) || []))
  const qualifiedTeams = standings.filter((team) => team.qualificationStatus === TEAM_QUALIFICATION_STATUSES.QUALIFIED)

  return {
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      status: tournament.status,
    },
    standings,
    qualifiedTeams,
    permissions: {
      canManage: canManageQualification(actor, tournament),
      readOnly: !canManageQualification(actor, tournament),
    },
    leagueQualification: await buildLeagueQualificationReview(tournament),
  }
}

export async function getTeamMatchHistory(actor, tournamentId, teamId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const team = await loadTeamInTournament(tournament._id, teamId)
  const matches = await Match.find({
    tournamentId: tournament._id,
    ...teamMatchFilter(team._id),
  })
    .populate(teamPairPopulate('teamA'))
    .populate(teamPairPopulate('teamB'))
    .sort({ matchNumber: 1 })

  return {
    team: {
      id: String(team._id),
      name: team.name,
      qualificationStatus: currentQualificationStatus(team),
    },
    matches: matches.map((match) => serializeMatchHistoryItem(match, team._id)),
  }
}

export async function getQualificationHistory(actor, tournamentId, query = {}) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const filter = { tournamentId: tournament._id }

  if (query.teamId) {
    await loadTeamInTournament(tournament._id, query.teamId)
    filter.teamId = query.teamId
  }

  const events = await QualificationEvent.find(filter)
    .populate(teamPairPopulate('teamId'))
    .populate('changedBy', 'name email')
    .sort({ changedAt: -1, createdAt: -1 })

  return {
    tournamentId: String(tournament._id),
    items: events.map((event) => serializeHistoryEvent(event, actor)),
  }
}

async function assertWritableTournament(tournament) {
  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED) {
    throw new AppError('Qualification cannot be changed for a cancelled tournament.', 409)
  }
}

async function applyQualificationChange({
  actor,
  tournament,
  team,
  nextStatus,
  reason,
  action,
  session,
}) {
  const previousStatus = currentQualificationStatus(team)
  if (previousStatus === nextStatus) {
    throw new AppError(`This team is already marked as ${nextStatus}.`, 409)
  }

  if (nextStatus === TEAM_QUALIFICATION_STATUSES.QUALIFIED) {
    const unfinished = await getUnfinishedMatches(team._id, session)
    if (unfinished.length > 0) {
      throw new AppError('A team cannot be qualified while it still has an unfinished match.', 409)
    }
  }

  team.qualificationStatus = nextStatus
  await team.save(sessionOption(session))

  const [event] = await QualificationEvent.create(
    [
      {
        tournamentId: tournament._id,
        teamId: team._id,
        previousStatus,
        newStatus: nextStatus,
        action,
        reason,
        changedBy: actor._id,
        changedAt: new Date(),
      },
    ],
    sessionOption(session),
  )

  return event
}

export async function changeTeamQualification(actor, tournamentId, teamId, body = {}) {
  if (actor.role === USER_ROLES.SCOREKEEPER || actor.role === USER_ROLES.VIEWER) {
    throw new AppError('You are not allowed to change qualification status.', 403)
  }

  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  await assertWritableTournament(tournament)
  const { status, reason } = validateQualificationChangeInput(body)

  const event = await withSafeTransaction(async (session) => {
    const team = await loadTeamInTournament(tournament._id, teamId, session)
    return applyQualificationChange({
      actor,
      tournament,
      team,
      nextStatus: status,
      reason,
      action: 'status_changed',
      session,
    })
  })

  const populated = await QualificationEvent.findById(event._id)
    .populate(teamPairPopulate('teamId'))
    .populate('changedBy', 'name email')

  return {
    event: serializeHistoryEvent(populated),
    qualification: await getTournamentQualification(actor, tournamentId),
  }
}

export async function restoreTeamQualification(actor, tournamentId, teamId, body = {}) {
  if (actor.role === USER_ROLES.SCOREKEEPER || actor.role === USER_ROLES.VIEWER) {
    throw new AppError('You are not allowed to change qualification status.', 403)
  }

  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  await assertWritableTournament(tournament)
  const { reason } = validateQualificationRestoreInput(body)

  const event = await withSafeTransaction(async (session) => {
    const team = await loadTeamInTournament(tournament._id, teamId, session)
    const latestQuery = QualificationEvent.findOne({ tournamentId: tournament._id, teamId: team._id }).sort({
      changedAt: -1,
      createdAt: -1,
    })
    const latest = session ? await latestQuery.session(session) : await latestQuery
    if (!latest) {
      throw new AppError('There is no qualification decision to restore.', 409)
    }

    return applyQualificationChange({
      actor,
      tournament,
      team,
      nextStatus: latest.previousStatus,
      reason: reason || `Restored previous status ${latest.previousStatus}.`,
      action: 'status_restored',
      session,
    })
  })

  const populated = await QualificationEvent.findById(event._id)
    .populate(teamPairPopulate('teamId'))
    .populate('changedBy', 'name email')

  return {
    event: serializeHistoryEvent(populated),
    qualification: await getTournamentQualification(actor, tournamentId),
  }
}
