import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Series } from '../models/Series.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES, TEAM_REGISTRATION_STATUSES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { formatScheduleNumber, toPublicMatch } from '../utils/sanitizeMatch.js'
import { formatDateOnly, parseDateOnly } from '../utils/dateOnly.js'
import { buildTablePdf } from '../utils/simplePdf.js'
import { pairIdentityLabel } from '../utils/teamDisplay.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  validateCreateMatchInput,
  validateMatchStatusInput,
  validateUpdateMatchInput,
} from '../validators/matchValidators.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { assertMatchIntegrity, isTeamEligible } from './matchValidationService.js'
import { ensureMatchSetSlots } from './matchSetService.js'
import { officialLeagueSlot, sameLeagueSlot } from '../constants/leagueStructure.js'
import {
  assertActiveCourt,
  assertDuplicateLeagueFixture,
  assertLeagueParticipants,
  assertScheduleConflicts,
  matchDurationMinutes,
} from './scheduleValidationService.js'
import { lockTournamentGroups, resolveMatchGroup, saveWithGroup } from './tournamentGroupService.js'
import { resolveScoringConfig } from './scoringRules.js'
import { withSafeTransaction } from './transactionService.js'
import { syncGroupAKnockoutProgression } from './groupAKnockoutService.js'
import { syncGroupBKnockoutProgression } from './groupBKnockoutService.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import {
  MATCH_NUMBER_DUPLICATE_MESSAGE,
  matchNumberSearchValues,
  nextNumericMatchNumber,
  storedMatchNumberKey,
} from '../utils/matchNumber.js'
import { pairDisplayName } from '../utils/teamDisplay.js'
import { applyCompetitionFilter } from '../utils/competitionLabel.js'
import { attachScheduleScores, tournamentDateRange } from '../utils/scheduleScores.js'

function applyMatchCompetitionFilter(filter, query) {
  const competition = query.competition || query.stage
  if (!competition) return
  try {
    applyCompetitionFilter(filter, competition)
  } catch {
    throw new AppError('Competition must be league, knockout, group-a, or group-b.', 400)
  }
}

const MATCH_POPULATE = [
  { path: 'tournamentId', select: 'name status assignedAdminIds groups' },
  { path: 'teamA', populate: { path: 'players' } },
  { path: 'teamB', populate: { path: 'players' } },
  { path: 'courtId', select: 'name code status description' },
  { path: 'assignedScorekeeperId', select: 'name email role employeeId' },
  { path: 'assignmentHistory.courtId', select: 'name code status' },
  { path: 'assignmentHistory.assignedScorekeeperId', select: 'name email role employeeId' },
  { path: 'createdBy', select: 'name' },
]

async function syncTournamentKnockoutProgression(tournamentId) {
  if (!tournamentId) return
  await withSafeTransaction(async (session) => {
    await syncGroupAKnockoutProgression(tournamentId, session)
    await syncGroupBKnockoutProgression(tournamentId, session)
  })
}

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

async function loadGamesByMatch(matchIds) {
  const gamesByMatch = new Map()
  if (!matchIds.length) {
    return gamesByMatch
  }

  const games = await Game.find({ matchId: { $in: matchIds } })
    .select('matchId status winnerTeamId')
    .lean()

  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }

  return gamesByMatch
}

async function serializeMatch(match) {
  const populated = await Match.findById(match._id).populate(MATCH_POPULATE)
  const games = await Game.find({ matchId: match._id }).select('status winnerTeamId').lean()
  return toPublicMatch(populated, games)
}

function sameMatchValue(left, right) {
  return String(left?._id || left || '') === String(right?._id || right || '')
}

function assertGeneratedBracketFixtureLocked(match, updates) {
  if (updates.teamA !== undefined && !sameMatchValue(updates.teamA, match.teamA)) {
    throw new AppError('Knockout bracket participants are resolved automatically.', 409)
  }
  if (updates.teamB !== undefined && !sameMatchValue(updates.teamB, match.teamB)) {
    throw new AppError('Knockout bracket participants are resolved automatically.', 409)
  }
  if (updates.teamAPlaceholder !== undefined && String(updates.teamAPlaceholder || '') !== String(match.teamAPlaceholder || '')) {
    throw new AppError('Knockout bracket participants are resolved automatically.', 409)
  }
  if (updates.teamBPlaceholder !== undefined && String(updates.teamBPlaceholder || '') !== String(match.teamBPlaceholder || '')) {
    throw new AppError('Knockout bracket participants are resolved automatically.', 409)
  }
  if (updates.stage !== undefined && updates.stage !== match.stage) {
    throw new AppError('Knockout bracket fixture identity cannot be changed.', 409)
  }
  if (updates.roundName !== undefined && String(updates.roundName || '') !== String(match.roundName || '')) {
    throw new AppError('Knockout bracket fixture identity cannot be changed.', 409)
  }
  if (
    updates.groupAssignment &&
    (!idsAreEqual(updates.groupAssignment.groupId, match.groupId) ||
      String(updates.groupAssignment.subGroupId || '') !== String(match.subGroupId || ''))
  ) {
    throw new AppError('Knockout bracket fixture identity cannot be changed.', 409)
  }
}

export async function nextMatchNumber(tournament, session) {
  const query = Match.find({ tournamentId: tournament._id }).select('matchNumber').lean()
  const matches = session ? await query.session(session) : await query
  return nextNumericMatchNumber(tournament, matches)
}

async function findDuplicateMatchNumber(tournamentId, matchNumber, excludeMatchId) {
  const key = storedMatchNumberKey(matchNumber)
  const matches = await Match.find({ tournamentId }).select('_id matchNumber').lean()
  return matches.find((match) => {
    if (excludeMatchId && String(match._id) === String(excludeMatchId)) {
      return false
    }
    return storedMatchNumberKey(match.matchNumber) === key
  })
}

async function assertUniqueMatchNumber(tournamentId, matchNumber, excludeMatchId) {
  const duplicate = await findDuplicateMatchNumber(tournamentId, matchNumber, excludeMatchId)
  if (duplicate) {
    throw new AppError(MATCH_NUMBER_DUPLICATE_MESSAGE, 409)
  }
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
    pairName: pairDisplayName(team),
    tournamentId: String(team.tournamentId?._id || team.tournamentId),
    officialTeamId: team.officialTeamId || null,
    groupId: team.groupId ? String(team.groupId) : null,
    subGroupId: team.subGroupId ? String(team.subGroupId) : null,
    players: (team.players || []).map((player) => ({
      id: String(player._id || player.id),
      name: player.name,
    })),
    leaderPlayerId: team.leaderPlayerId ? String(team.leaderPlayerId._id || team.leaderPlayerId) : null,
    registrationStatus: team.registrationStatus,
  }
}

export async function getNextMatchNumber(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  const matchNumber = await nextMatchNumber(tournament)
  return matchNumber
}

export async function listMatches(actor, query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = {}

  if (query.tournamentId) {
    await loadTournamentForActor(actor, query.tournamentId)
    await syncTournamentKnockoutProgression(query.tournamentId)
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

  if (query.courtId) {
    assertValidObjectId(query.courtId, 'courtId')
    filter.courtId = query.courtId
  }
  applyMatchCompetitionFilter(filter, query)
  if (query.groupId) {
    assertValidObjectId(query.groupId, 'groupId')
    filter.groupId = query.groupId
  }
  if (query.subGroupId) {
    assertValidObjectId(query.subGroupId, 'subGroupId')
    filter.subGroupId = query.subGroupId
  }
  if (query.dateFrom || query.dateTo) {
    filter.matchDate = {}
    if (query.dateFrom) {
      filter.matchDate.$gte = parseDateOnly(query.dateFrom, 'dateFrom')
    }
    if (query.dateTo) {
      const end = parseDateOnly(query.dateTo, 'dateTo')
      end.setUTCHours(23, 59, 59, 999)
      filter.matchDate.$lte = end
    }
  }

  if (query.search) {
    const search = String(query.search).trim()
    const matchNumberValues = matchNumberSearchValues(search)
    if (matchNumberValues) {
      filter.$or = [
        { matchNumber: { $in: matchNumberValues } },
        { notes: { $regex: escapeRegex(search), $options: 'i' } },
      ]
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

  const gamesByMatch = await loadGamesByMatch(items.map((match) => match._id))
  const visible = []
  for (const match of items) {
    if (canViewMatch(actor, match)) {
      visible.push(toPublicMatch(match, gamesByMatch.get(String(match._id)) || []))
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

  if (match.bracketKey || match.stage === 'knockout') {
    await syncTournamentKnockoutProgression(match.tournamentId?._id || match.tournamentId)
    const refreshed = await Match.findById(matchId).populate(MATCH_POPULATE)
    if (!refreshed) {
      throw new AppError('Match not found.', 404)
    }
    const games = await Game.find({ matchId: refreshed._id }).select('status winnerTeamId').lean()
    return toPublicMatch(refreshed, games)
  }

  const games = await Game.find({ matchId: match._id }).select('status winnerTeamId').lean()
  return toPublicMatch(match, games)
}

async function sharedLeagueAssignment(tournament, teamA, teamB) {
  const teams = await Team.find({ _id: { $in: [teamA, teamB] } }).select('groupId subGroupId').lean()
  if (teams.length !== 2) {
    return null
  }

  const first = officialLeagueSlot(tournament, teams[0])
  const second = officialLeagueSlot(tournament, teams[1])
  if (!sameLeagueSlot(first, second)) {
    return null
  }

  return { groupId: first.groupId, subGroupId: first.subGroupId }
}

async function createMatchInGroup(matchFields, assignment) {
  return withSafeTransaction(async (session) => {
    const tournament = await lockTournamentGroups(matchFields.tournamentId, session)
    const { teamA, teamB } = matchFields
    const group = await resolveMatchGroup(tournament, { teamA, teamB, assignment }, session)
    const [match] = await Match.create([{ ...matchFields, ...group }], session ? { session } : {})
    return match
  })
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

  const durationMinutes = input.durationMinutes || matchDurationMinutes({}, tournament)
  if (input.teamA && input.teamB) {
    await assertMatchIntegrity({
      tournamentId: input.tournamentId,
      teamA: input.teamA,
      teamB: input.teamB,
      matchDate: input.matchDate,
      startTime: input.startTime,
      durationMinutes,
    })
  } else {
    await assertScheduleConflicts({
      tournament,
      matchDate: input.matchDate,
      startTime: input.startTime,
      durationMinutes,
      courtId: input.courtId,
      teamA: input.teamA,
      teamB: input.teamB,
    })
  }

  if (input.courtId) {
    await assertActiveCourt(input.courtId)
    await assertScheduleConflicts({
      tournament,
      matchDate: input.matchDate,
      startTime: input.startTime,
      durationMinutes,
      courtId: input.courtId,
      teamA: input.teamA,
      teamB: input.teamB,
    })
  }

  const matchNumber = input.matchNumber
  await assertUniqueMatchNumber(input.tournamentId, matchNumber)

  try {
    const matchFields = {
      tournamentId: input.tournamentId,
      matchNumber,
      teamA: input.teamA || undefined,
      teamB: input.teamB || undefined,
      teamAPlaceholder: input.teamA ? '' : input.teamAPlaceholder,
      teamBPlaceholder: input.teamB ? '' : input.teamBPlaceholder,
      stage: input.stage,
      roundName: input.roundName,
      durationMinutes,
      courtId: input.courtId || undefined,
      status: MATCH_STATUSES.SCHEDULED,
      matchDate: input.matchDate,
      startTime: input.startTime,
      notes: input.notes,
      scheduledAt: toScheduledAt(input.matchDate, input.startTime),
      createdBy: actor._id,
    }

    const leagueAssignment =
      input.stage === 'knockout'
        ? null
        : input.groupAssignment || (input.teamA && input.teamB ? await sharedLeagueAssignment(tournament, input.teamA, input.teamB) : null)
    if ((input.stage === 'league' || leagueAssignment?.groupId) && input.teamA && input.teamB) {
      const teams = await Team.find({ _id: { $in: [input.teamA, input.teamB] } }).lean()
      assertLeagueParticipants(tournament, {
        stage: 'league',
        groupId: leagueAssignment?.groupId,
        subGroupId: leagueAssignment?.subGroupId,
        teams,
      })
      await assertDuplicateLeagueFixture({
        tournamentId: tournament._id,
        stage: 'league',
        groupId: leagueAssignment?.groupId,
        subGroupId: leagueAssignment?.subGroupId,
        roundName: input.roundName,
        teamA: input.teamA,
        teamB: input.teamB,
      })
    }

    if (input.stage === 'knockout' && input.groupAssignment?.groupId) {
      const group = tournament.groups.id(input.groupAssignment.groupId)
      if (!group) {
        throw new AppError('The selected group does not belong to this tournament.', 400)
      }
      if (input.groupAssignment.subGroupId && !group.subGroups.id(input.groupAssignment.subGroupId)) {
        throw new AppError(`The selected sub-group does not belong to ${group.name}.`, 400)
      }
    }

    const created =
      input.stage !== 'knockout' && leagueAssignment?.groupId
        ? await createMatchInGroup(matchFields, leagueAssignment)
        : await Match.create({
            ...matchFields,
            ...(input.stage === 'knockout' && input.groupAssignment?.groupId
              ? { groupId: input.groupAssignment.groupId, subGroupId: input.groupAssignment.subGroupId || undefined }
              : {}),
          })

    await ensureMatchSetSlots(created._id, resolveScoringConfig(tournament.scoringConfig).bestOf)
    return serializeMatch(created)
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError(MATCH_NUMBER_DUPLICATE_MESSAGE, 409)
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
  if (match.bracketKey) {
    assertGeneratedBracketFixtureLocked(match, updates)
  }
  const tournament = await loadTournamentForActor(actor, match.tournamentId, { write: true })
  const started = await matchHasStarted(match)
  const changingTeams =
    updates.teamA !== undefined ||
    updates.teamB !== undefined ||
    updates.teamAPlaceholder !== undefined ||
    updates.teamBPlaceholder !== undefined
  const changingSchedule =
    updates.matchDate !== undefined ||
    updates.startTime !== undefined ||
    updates.durationMinutes !== undefined ||
    updates.courtId !== undefined

  if (started && (changingTeams || changingSchedule)) {
    throw new AppError('Team assignments and schedule cannot be changed after scoring has started.', 409)
  }
  if (started && (updates.groupAssignment || updates.stage !== undefined || updates.roundName !== undefined)) {
    throw new AppError('The group cannot be changed after scoring has started.', 409)
  }

  const nextTeamA = updates.teamA !== undefined ? updates.teamA : match.teamA
  const nextTeamB = updates.teamB !== undefined ? updates.teamB : match.teamB
  const nextDate = updates.matchDate || match.matchDate
  const nextTime = updates.startTime || match.startTime
  const nextDuration = updates.durationMinutes || match.durationMinutes || matchDurationMinutes(match, tournament)
  const nextCourtId = updates.courtId !== undefined ? updates.courtId : match.courtId
  const nextStage = updates.stage || match.stage

  if ((changingTeams || changingSchedule) && nextTeamA && nextTeamB) {
    await assertMatchIntegrity({
      tournamentId: match.tournamentId,
      teamA: nextTeamA,
      teamB: nextTeamB,
      excludeMatchId: match._id,
      matchDate: nextDate,
      startTime: nextTime,
      durationMinutes: nextDuration,
    })
  } else if (changingTeams || changingSchedule) {
    await assertScheduleConflicts({
      tournament,
      matchDate: nextDate,
      startTime: nextTime,
      durationMinutes: nextDuration,
      courtId: nextCourtId,
      teamA: nextTeamA,
      teamB: nextTeamB,
      excludeMatchId: match._id,
    })
  }

  if (nextCourtId && (changingSchedule || changingTeams)) {
    await assertActiveCourt(nextCourtId)
    await assertScheduleConflicts({
      tournament,
      matchDate: nextDate,
      startTime: nextTime,
      durationMinutes: nextDuration,
      courtId: nextCourtId,
      teamA: nextTeamA,
      teamB: nextTeamB,
      excludeMatchId: match._id,
    })
  }

  if (updates.teamA !== undefined) match.teamA = updates.teamA || undefined
  if (updates.teamB !== undefined) match.teamB = updates.teamB || undefined
  if (updates.teamAPlaceholder !== undefined) match.teamAPlaceholder = updates.teamAPlaceholder
  if (updates.teamBPlaceholder !== undefined) match.teamBPlaceholder = updates.teamBPlaceholder
  if (updates.stage !== undefined) match.stage = updates.stage
  if (updates.roundName !== undefined) match.roundName = updates.roundName
  if (updates.durationMinutes !== undefined) match.durationMinutes = updates.durationMinutes
  if (updates.courtId !== undefined) match.courtId = updates.courtId || undefined
  if (updates.matchDate) match.matchDate = updates.matchDate
  if (updates.startTime) match.startTime = updates.startTime
  if (updates.notes !== undefined) match.notes = updates.notes
  if (updates.matchNumber !== undefined) {
    const nextKey = storedMatchNumberKey(updates.matchNumber)
    if (nextKey !== storedMatchNumberKey(match.matchNumber)) {
      await assertUniqueMatchNumber(match.tournamentId, nextKey, match._id)
      match.matchNumber = nextKey
    }
  }

  if (match.matchDate && match.startTime) {
    match.scheduledAt = toScheduledAt(match.matchDate, match.startTime)
  }

  const scheduleIdentityChanged =
    changingTeams || updates.stage !== undefined || updates.roundName !== undefined || Boolean(updates.groupAssignment)
  if (scheduleIdentityChanged && nextStage === 'league' && nextTeamA && nextTeamB) {
    const groupId = updates.groupAssignment?.groupId || match.groupId
    const subGroupId = updates.groupAssignment ? updates.groupAssignment.subGroupId : match.subGroupId
    const teams = await Team.find({ _id: { $in: [nextTeamA, nextTeamB] } }).lean()
    assertLeagueParticipants(tournament, { stage: 'league', groupId, subGroupId, teams })
    await assertDuplicateLeagueFixture({
      tournamentId: match.tournamentId,
      stage: 'league',
      groupId,
      subGroupId,
      roundName: updates.roundName !== undefined ? updates.roundName : match.roundName,
      teamA: nextTeamA,
      teamB: nextTeamB,
      excludeMatchId: match._id,
    })
  }

  // New teams must still belong to the group the match is already linked to.
  const assignment =
    updates.groupAssignment ||
    (changingTeams && match.groupId ? { groupId: match.groupId, subGroupId: match.subGroupId } : null)
  if (assignment && nextStage === 'knockout') {
    if (assignment.groupId) {
      const group = tournament.groups.id(assignment.groupId)
      if (!group) {
        throw new AppError('The selected group does not belong to this tournament.', 400)
      }
      if (assignment.subGroupId && !group.subGroups.id(assignment.subGroupId)) {
        throw new AppError(`The selected sub-group does not belong to ${group.name}.`, 400)
      }
      match.groupId = group._id
      match.subGroupId = assignment.subGroupId || undefined
    } else if (updates.groupAssignment) {
      match.groupId = undefined
      match.subGroupId = undefined
    }
    try {
      await match.save()
    } catch (error) {
      if (error?.code === 11000) {
        throw new AppError(MATCH_NUMBER_DUPLICATE_MESSAGE, 409)
      }
      throw error
    }
  } else if (assignment) {
    try {
      await saveWithGroup(match, (tournament, session) =>
        resolveMatchGroup(tournament, { teamA: nextTeamA, teamB: nextTeamB, assignment }, session),
      )
    } catch (error) {
      if (error?.code === 11000) {
        throw new AppError(MATCH_NUMBER_DUPLICATE_MESSAGE, 409)
      }
      throw error
    }
  } else {
    try {
      await match.save()
    } catch (error) {
      if (error?.code === 11000) {
        throw new AppError(MATCH_NUMBER_DUPLICATE_MESSAGE, 409)
      }
      throw error
    }
  }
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

const MATCH_DELETE_BLOCKED_MESSAGE =
  'This match cannot be permanently deleted because scoring history, a completed or cancelled result, or a historical Series link exists. Existing sets, ScoreEvents, and results were left unchanged.'

async function matchHasProtectedHistory(match, session) {
  if (
    match.seriesId ||
    match.startedAt ||
    [MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED, MATCH_STATUSES.CANCELLED].includes(match.status)
  ) {
    return true
  }

  const [scoreEvent, progressedGame, series] = await Promise.all([
    ScoreEvent.findOne({ matchId: match._id }).select('_id').session(session || null).lean(),
    Game.findOne({
      matchId: match._id,
      $or: [
        { status: { $in: [GAME_STATUSES.LIVE, GAME_STATUSES.COMPLETED] } },
        { teamAScore: { $gt: 0 } },
        { teamBScore: { $gt: 0 } },
        { winnerTeamId: { $ne: null } },
        { startedAt: { $ne: null } },
      ],
    })
      .select('_id')
      .session(session || null)
      .lean(),
    Series.findOne({ matchIds: match._id }).select('_id').session(session || null).lean(),
  ])

  return Boolean(scoreEvent || progressedGame || series)
}

export async function deleteMatch(actor, matchId) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to delete matches.', 403)
  }

  assertValidObjectId(matchId, 'matchId')

  return withSafeTransaction(async (session) => {
    const match = await Match.findById(matchId).session(session || null)
    if (!match) {
      throw new AppError('Match not found.', 404)
    }

    const tournament = await Tournament.findById(match.tournamentId).session(session || null)
    if (!tournament) {
      throw new AppError('Tournament not found.', 404)
    }
    if (!canAccessTournament(actor, tournament, { write: true })) {
      throw new AppError('You are not allowed to delete this match.', 403)
    }

    if (await matchHasProtectedHistory(match, session)) {
      throw new AppError(MATCH_DELETE_BLOCKED_MESSAGE, 409)
    }

    const leftoverGame = await Game.findOne({
      matchId: match._id,
      $or: [
        { status: { $nin: [GAME_STATUSES.PENDING, GAME_STATUSES.READY, GAME_STATUSES.NOT_REQUIRED] } },
        { teamAScore: { $gt: 0 } },
        { teamBScore: { $gt: 0 } },
        { winnerTeamId: { $ne: null } },
        { startedAt: { $ne: null } },
      ],
    })
      .select('_id')
      .session(session || null)
      .lean()
    if (leftoverGame) {
      throw new AppError(MATCH_DELETE_BLOCKED_MESSAGE, 409)
    }

    await Game.deleteMany({
      matchId: match._id,
      status: { $in: [GAME_STATUSES.PENDING, GAME_STATUSES.READY, GAME_STATUSES.NOT_REQUIRED] },
      teamAScore: 0,
      teamBScore: 0,
      winnerTeamId: null,
      startedAt: null,
    }).session(session || null)

    const remainingGames = await Game.countDocuments({ matchId: match._id }).session(session || null)
    if (remainingGames > 0) {
      throw new AppError(MATCH_DELETE_BLOCKED_MESSAGE, 409)
    }

    const deleted = await Match.findOneAndDelete({ _id: match._id }).session(session || null)
    if (!deleted) {
      throw new AppError('Match not found.', 404)
    }

    if (await matchHasProtectedHistory(deleted, session)) {
      if (!session) {
        await Match.create(deleted.toObject())
      }
      throw new AppError(MATCH_DELETE_BLOCKED_MESSAGE, 409)
    }

    return {
      deleted: true,
      matchId: String(match._id),
      matchCode: formatMatchCode(match.matchNumber),
    }
  })
}

function scheduleSideLabel(team, placeholder) {
  if (team?.id || team?.pairName || team?.name) {
    return pairIdentityLabel(team)
  }
  return placeholder || 'To be confirmed'
}

export async function getMatchSchedule(actor, query = {}) {
  if (!query.tournamentId) {
    throw new AppError('Tournament is required.', 400)
  }

  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  await syncTournamentKnockoutProgression(tournament._id)
  const filter = { tournamentId: tournament._id }
  if (query.status) {
    if (!Object.values(MATCH_STATUSES).includes(query.status)) {
      throw new AppError('Invalid match status.', 400)
    }
    filter.status = query.status
  }
  if (query.courtId) {
    assertValidObjectId(query.courtId, 'courtId')
    filter.courtId = query.courtId
  }
  applyMatchCompetitionFilter(filter, query)
  if (query.groupId) {
    assertValidObjectId(query.groupId, 'groupId')
    filter.groupId = query.groupId
  }
  if (query.subGroupId) {
    assertValidObjectId(query.subGroupId, 'subGroupId')
    filter.subGroupId = query.subGroupId
  }
  if (query.dateFrom || query.dateTo) {
    filter.matchDate = {}
    if (query.dateFrom) filter.matchDate.$gte = parseDateOnly(query.dateFrom, 'dateFrom')
    if (query.dateTo) {
      const end = parseDateOnly(query.dateTo, 'dateTo')
      end.setUTCHours(23, 59, 59, 999)
      filter.matchDate.$lte = end
    }
  }

  const matches = await Match.find(filter).populate(MATCH_POPULATE).sort({ matchDate: 1, startTime: 1, matchNumber: 1 }).limit(500)
  const visibleMatches = matches.filter((match) => canViewMatch(actor, match))
  const games = visibleMatches.length
    ? await Game.find({ matchId: { $in: visibleMatches.map((match) => match._id) } })
        .select('matchId gameNumber status teamAScore teamBScore autoAwarded')
        .lean()
    : []
  const gamesByMatch = new Map()
  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }
  const items = visibleMatches.map((match) =>
    attachScheduleScores(toPublicMatch(match, gamesByMatch.get(String(match._id)) || []), gamesByMatch.get(String(match._id)) || []),
  )
  const byDate = {}
  const byCourt = {}
  for (const match of items) {
    const dateKey = match.matchDate || 'Unscheduled'
    byDate[dateKey] = (byDate[dateKey] || 0) + 1
    const courtKey = match.court?.name || 'Unassigned'
    byCourt[courtKey] = (byCourt[courtKey] || 0) + 1
  }

  return {
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      tournamentDate: formatDateOnly(tournament.startDate),
      startDate: formatDateOnly(tournament.startDate),
      endDate: formatDateOnly(tournament.endDate),
      dateRange: tournamentDateRange(tournament),
      matchNumberStart: tournament.matchNumberStart || 1,
      defaultMatchDurationMinutes: tournament.defaultMatchDurationMinutes || 45,
    },
    items,
    summary: {
      totalMatches: items.length,
      leagueMatches: items.filter((match) => match.stage !== 'knockout').length,
      knockoutMatches: items.filter((match) => match.stage === 'knockout').length,
      scheduledMatches: items.filter((match) => match.status === MATCH_STATUSES.SCHEDULED).length,
      liveMatches: items.filter((match) => match.status === MATCH_STATUSES.LIVE).length,
      completedMatches: items.filter((match) => match.status === MATCH_STATUSES.COMPLETED).length,
      byDate,
      byCourt,
    },
  }
}

export async function buildMatchSchedulePdf(actor, query = {}) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to export the match schedule.', 403)
  }
  const schedule = await getMatchSchedule(actor, query)
  const filterLines = [
    query.dateFrom || query.dateTo ? `Dates: ${query.dateFrom || 'start'} to ${query.dateTo || 'end'}` : '',
    query.competition || query.stage ? `Stage: ${query.competition || query.stage}` : '',
    query.status ? `Status: ${query.status}` : '',
    query.courtId ? 'Court filter applied' : '',
    query.groupId ? 'Group filter applied' : '',
    query.subGroupId ? 'Sub-group filter applied' : '',
  ].filter(Boolean)

  return {
    filename: `match-schedule-${schedule.tournament.name.replace(/[^\w]+/g, '-')}.pdf`,
    buffer: buildTablePdf({
      title: 'Tournament Match Schedule',
      subtitleLines: [
        `Tournament: ${schedule.tournament.name}`,
        schedule.tournament.dateRange ? `Tournament Date: ${schedule.tournament.dateRange}` : '',
        `Matches: ${schedule.summary.totalMatches}`,
        filterLines.length ? `Filters: ${filterLines.join(' · ')}` : 'Filters: All matches',
      ].filter(Boolean),
      columns: [
        { key: 'scheduleNumber', label: 'Match No', weight: 0.55 },
        { key: 'matchDate', label: 'Date', weight: 0.75 },
        { key: 'day', label: 'Day', weight: 0.7 },
        { key: 'startTime', label: 'Time', weight: 0.55 },
        { key: 'court', label: 'Court', weight: 0.7 },
        { key: 'stage', label: 'Stage', weight: 0.65 },
        { key: 'group', label: 'Group', weight: 0.85 },
        { key: 'roundName', label: 'Round', weight: 0.75 },
        { key: 'teamA', label: 'Team-1', weight: 1.7 },
        { key: 'teamB', label: 'Team-2', weight: 1.7 },
        { key: 'status', label: 'Status', weight: 0.65 },
        { key: 'scoreLabel', label: 'Set Scores', weight: 1.5 },
        { key: 'winnerLabel', label: 'Winner', weight: 1.3 },
      ],
      rows: schedule.items.map((match) => ({
        scheduleNumber: match.scheduleNumber || formatScheduleNumber(match.matchNumber),
        matchDate: match.matchDate || '',
        day: match.day || '',
        startTime: match.startTime || '',
        court: match.court?.name || '',
        stage: match.stageLabel || (match.stage === 'knockout' ? 'Knockout' : 'League'),
        group: [match.groupName, match.subGroupName].filter(Boolean).join(' / '),
        roundName: match.roundName || '',
        teamA: scheduleSideLabel(match.teamA, match.teamAPlaceholder),
        teamB: scheduleSideLabel(match.teamB, match.teamBPlaceholder),
        status: match.status,
        scoreLabel: match.scoreLabel || '',
        winnerLabel: match.winnerLabel || '—',
      })),
    }),
  }
}
