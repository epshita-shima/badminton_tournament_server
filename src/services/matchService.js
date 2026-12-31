import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES, TEAM_REGISTRATION_STATUSES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { toPublicMatch } from '../utils/sanitizeMatch.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  validateCreateMatchInput,
  validateMatchStatusInput,
  validateUpdateMatchInput,
} from '../validators/matchValidators.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { assertCourtScheduleAvailable, assertMatchIntegrity, isTeamEligible } from './matchValidationService.js'
import { ensureMatchSetSlots } from './matchSetService.js'
import { resolveScoringConfig } from './scoringRules.js'

const MATCH_POPULATE = [
  { path: 'tournamentId', select: 'name status assignedAdminIds' },
  { path: 'teamA', populate: { path: 'players' } },
  { path: 'teamB', populate: { path: 'players' } },
  { path: 'courtId', select: 'name code status description' },
  { path: 'assignedScorekeeperId', select: 'name email role employeeId' },
  { path: 'assignmentHistory.courtId', select: 'name code status' },
  { path: 'assignmentHistory.assignedScorekeeperId', select: 'name email role employeeId' },
  { path: 'createdBy', select: 'name' },
]

function canViewMatch(actor, match) {
  if (!match?.tournamentId || !canAccessTournament(actor, match.tournamentId)) {
    return false
  }

  return true
}

const STATUS_TRANSITIONS = Object.freeze({
  [MATCH_STATUSES.SCHEDULED]: [MATCH_STATUSES.READY, MATCH_STATUSES.CANCELLED],
  [MATCH_STATUSES.READY]: [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.CANCELLED],
  [MATCH_STATUSES.LIVE]: [],
  [MATCH_STATUSES.COMPLETED]: [],
  [MATCH_STATUSES.CANCELLED]: [],
})

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function toScheduledAt(matchDate, startTime) {
  const [hours, minutes] = String(startTime).split(':').map(Number)
  return new Date(
    Date.UTC(matchDate.getUTCFullYear(), matchDate.getUTCMonth(), matchDate.getUTCDate(), hours, minutes, 0),
  )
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

async function serializeMatch(match) {
  const populated = await Match.findById(match._id).populate(MATCH_POPULATE)
  return toPublicMatch(populated)
}

async function nextMatchNumber(tournamentId) {
  const latest = await Match.findOne({ tournamentId }).sort({ matchNumber: -1 }).select('matchNumber').lean()
  return (latest?.matchNumber || 0) + 1
}

export async function matchHasStarted(match) {
  if (!match) {
    return false
  }

  if ([MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED].includes(match.status) || match.startedAt) {
    return true
  }

  const [startedGame, eventCount] = await Promise.all([
    Game.exists({
      matchId: match._id,
      $or: [
        { startedAt: { $ne: null } },
        { status: { $in: [GAME_STATUSES.LIVE, GAME_STATUSES.COMPLETED] } },
      ],
    }),
    ScoreEvent.countDocuments({ matchId: match._id }),
  ])

  return Boolean(startedGame) || eventCount > 0
}

export async function listEligibleTeams(actor, tournamentId) {
  await loadTournamentForActor(actor, tournamentId)
  const teams = await Team.find({
    tournamentId,
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
  })
    .populate('tournamentId', 'name status assignedAdminIds')
    .populate('players')
    .sort({ name: 1 })

  return teams.filter((team) => isTeamEligible(team)).map((team) => toPublicMatchTeam(team))
}

function toPublicMatchTeam(team) {
  return {
    id: String(team._id),
    name: team.name,
    tournamentId: String(team.tournamentId?._id || team.tournamentId),
    players: (team.players || []).map((player) => ({
      id: String(player._id || player.id),
      name: player.name,
    })),
    leaderPlayerId: team.leaderPlayerId ? String(team.leaderPlayerId._id || team.leaderPlayerId) : null,
    registrationStatus: team.registrationStatus,
  }
}

export async function getNextMatchNumber(actor, tournamentId) {
  await loadTournamentForActor(actor, tournamentId, { write: true })
  return nextMatchNumber(tournamentId)
}

export async function listMatches(actor, query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = {}

  if (query.tournamentId) {
    await loadTournamentForActor(actor, query.tournamentId)
    filter.tournamentId = query.tournamentId
  } else if (actor.role === 'tournament_admin') {
    const tournaments = await Tournament.find({
      $or: [{ assignedAdminIds: actor._id }, { _id: { $in: actor.authorizedTournamentIds || [] } }],
    }).select('_id')
    filter.tournamentId = { $in: tournaments.map((item) => item._id) }
  }

  if (query.assignable === 'true' || query.assignable === true) {
    filter.status = { $in: [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY] }
  } else if (query.status) {
    if (!Object.values(MATCH_STATUSES).includes(query.status)) {
      throw new AppError('Invalid match status.', 400)
    }
    filter.status = query.status
  }

  if (query.search) {
    const search = String(query.search).trim()
    const numeric = Number(String(search).replace(/^MNR-/i, ''))
    if (Number.isInteger(numeric) && numeric > 0) {
      filter.matchNumber = numeric
    } else {
      filter.notes = { $regex: escapeRegex(search), $options: 'i' }
    }
  }

  const [items, total] = await Promise.all([
    Match.find(filter)
      .populate(MATCH_POPULATE)
      .sort({ matchDate: 1, startTime: 1, matchNumber: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Match.countDocuments(filter),
  ])

  const visible = []
  for (const match of items) {
    if (canViewMatch(actor, match)) {
      visible.push(toPublicMatch(match))
    }
  }

  return {
    items: visible,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function getMatchById(actor, matchId) {
  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId).populate(MATCH_POPULATE)

  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  if (!canViewMatch(actor, match)) {
    throw new AppError('You are not allowed to access this match.', 403)
  }

  return toPublicMatch(match)
}

export async function createMatch(actor, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to create matches.', 403)
  }

  const input = validateCreateMatchInput(payload)
  const tournament = await loadTournamentForActor(actor, input.tournamentId, { write: true })

  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED || tournament.status === TOURNAMENT_STATUSES.COMPLETED) {
    throw new AppError('Matches cannot be created for a completed or cancelled tournament.', 409)
  }

  await assertMatchIntegrity({
    tournamentId: input.tournamentId,
    teamA: input.teamA,
    teamB: input.teamB,
    matchDate: input.matchDate,
    startTime: input.startTime,
  })

  const matchNumber = input.matchNumber || (await nextMatchNumber(input.tournamentId))
  const duplicate = await Match.findOne({ tournamentId: input.tournamentId, matchNumber })
  if (duplicate) {
    throw new AppError('A match with this number already exists in the tournament.', 409)
  }

  try {
    const created = await Match.create({
      tournamentId: input.tournamentId,
      matchNumber,
      teamA: input.teamA,
      teamB: input.teamB,
      status: MATCH_STATUSES.SCHEDULED,
      matchDate: input.matchDate,
      startTime: input.startTime,
      notes: input.notes,
      scheduledAt: toScheduledAt(input.matchDate, input.startTime),
      createdBy: actor._id,
    })

    await ensureMatchSetSlots(created._id, resolveScoringConfig(tournament.scoringConfig).bestOf)
    return serializeMatch(created)
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError('A match with this number already exists in the tournament.', 409)
    }
    throw error
  }
}

export async function updateMatch(actor, matchId, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to update matches.', 403)
  }

  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId)
  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  await loadTournamentForActor(actor, match.tournamentId, { write: true })

  if (match.status === MATCH_STATUSES.CANCELLED || match.status === MATCH_STATUSES.COMPLETED) {
    throw new AppError('Cancelled or completed matches cannot be edited.', 409)
  }

  const updates = validateUpdateMatchInput(payload)
  const started = await matchHasStarted(match)
  const changingTeams = updates.teamA !== undefined || updates.teamB !== undefined
  const changingSchedule = updates.matchDate !== undefined || updates.startTime !== undefined

  if (started && (changingTeams || changingSchedule)) {
    throw new AppError('Team assignments and schedule cannot be changed after scoring has started.', 409)
  }

  const nextTeamA = updates.teamA || match.teamA
  const nextTeamB = updates.teamB || match.teamB
  const nextDate = updates.matchDate || match.matchDate
  const nextTime = updates.startTime || match.startTime

  if (changingTeams || changingSchedule) {
    await assertMatchIntegrity({
      tournamentId: match.tournamentId,
      teamA: nextTeamA,
      teamB: nextTeamB,
      excludeMatchId: match._id,
      matchDate: nextDate,
      startTime: nextTime,
    })
  }

  if (updates.teamA) match.teamA = updates.teamA
  if (updates.teamB) match.teamB = updates.teamB
  if (updates.matchDate) match.matchDate = updates.matchDate
  if (updates.startTime) match.startTime = updates.startTime
  if (updates.notes !== undefined) match.notes = updates.notes

  if (match.matchDate && match.startTime) {
    match.scheduledAt = toScheduledAt(match.matchDate, match.startTime)
  }

  if (changingSchedule && match.courtId) {
    await assertCourtScheduleAvailable({
      courtId: match.courtId,
      matchDate: match.matchDate,
      startTime: match.startTime,
      excludeMatchId: match._id,
    })
  }

  await match.save()
  return getMatchById(actor, match._id)
}

export async function updateMatchStatus(actor, matchId, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to update match status.', 403)
  }

  assertValidObjectId(matchId, 'matchId')
  const match = await Match.findById(matchId)
  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  await loadTournamentForActor(actor, match.tournamentId, { write: true })
  const { status } = validateMatchStatusInput(payload)
  const allowed = STATUS_TRANSITIONS[match.status] || []

  if (!allowed.includes(status)) {
    throw new AppError(`Match status cannot change from ${match.status} to ${status}.`, 409)
  }

  match.status = status
  await match.save()
  return getMatchById(actor, match._id)
}

export async function cancelMatch(actor, matchId) {
  return updateMatchStatus(actor, matchId, { status: MATCH_STATUSES.CANCELLED })
}
