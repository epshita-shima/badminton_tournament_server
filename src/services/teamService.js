import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Player } from '../models/Player.js'
import { QualificationEvent } from '../models/QualificationEvent.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Series } from '../models/Series.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { TEAM_QUALIFICATION_STATUSES, TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { toPublicTeam } from '../utils/sanitizeTeam.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { validateRegisterPairInput, validateUpdateTeamInput } from '../validators/teamValidators.js'
import { canManageTournaments, canViewStaffPlayerDetails } from './permissionService.js'
import { createPlayerRecord } from './playerService.js'
import { getRegistrationClosedReason, isTournamentRegistrationOpen } from './registrationWindow.js'
import { assertTeamRegistrationIntegrity } from './teamValidationService.js'
import { officialLeagueSlot, sameLeagueSlot } from '../constants/leagueStructure.js'
import {
  assignOfficialTeamIds,
  officialIdChange,
  retireOfficialTeamId,
} from './officialTeamIdService.js'
import {
  lockTournamentGroups,
  resolveTeamGroup,
  resolveTeamGroupChange,
  saveWithGroup,
} from './tournamentGroupService.js'
import { canAccessTournament } from './tournamentService.js'
import { withSafeTransaction } from './transactionService.js'

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sessionOption(session) {
  return session ? { session, ordered: true } : {}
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

async function serializeTeam(team, actor) {
  const populated = await Team.findById(team._id)
    .populate('tournamentId', 'name status groups')
    .populate('players')
    .populate('createdBy', 'name')
  return toPublicTeam(populated, { includePrivatePlayers: canViewStaffPlayerDetails(actor) })
}

async function resolvePlayerSlot(slot, session, createdPlayerIds) {
  if (slot.playerId) {
    const player = await Player.findById(slot.playerId).session(session || null)
    if (!player || player.isActive === false) {
      throw new AppError('Selected player is not available for registration.', 400)
    }
    return player
  }

  const { player, created } = await createPlayerRecord(slot, session)
  if (created) {
    createdPlayerIds.push(player._id)
  }
  return player
}

function assertDistinctPlayers(playerIds) {
  const unique = new Set(playerIds.map((id) => String(id)))
  if (unique.size !== playerIds.length) {
    throw new AppError('Each team needs two different players, and a player cannot appear in more than one team.', 400)
  }
}

function rosterKey(players) {
  return players.map((id) => String(id)).sort().join(',')
}

function teamSignature({ name, players, groupId, subGroupId }) {
  return [name, rosterKey(players), groupId || '', subGroupId || ''].join('::')
}

function resolveLeaderPlayerId(team, players, label = 'Team') {
  const rosterIds = players.map((player) => String(player._id))

  if (team.leaderPlayerId) {
    if (!rosterIds.includes(String(team.leaderPlayerId))) {
      throw new AppError(`${label} team leader must be one of the two registered players.`, 400)
    }
    if (team.leaderIndex !== undefined && rosterIds[team.leaderIndex] !== String(team.leaderPlayerId)) {
      throw new AppError(`${label} team leader must be one of the two registered players.`, 400)
    }
    return players.find((player) => String(player._id) === String(team.leaderPlayerId))._id
  }

  if (team.leaderIndex === 0 || team.leaderIndex === 1) {
    return players[team.leaderIndex]._id
  }

  throw new AppError(`${label} must have exactly one team leader.`, 400)
}

async function findExistingTeams(tournamentId, requestedTeams, session) {
  const playerIds = requestedTeams.flatMap((team) => team.players)
  const existing = await Team.find({
    tournamentId,
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
    players: { $in: playerIds },
  }).session(session || null)

  const existingByRoster = new Map(existing.map((team) => [rosterKey(team.players), team]))
  const matched = []
  const matchedIds = new Set()

  for (const requested of requestedTeams) {
    const current = existingByRoster.get(rosterKey(requested.players))
    if (!current || matchedIds.has(String(current._id))) {
      return null
    }

    if (teamSignature(current) !== teamSignature(requested)) {
      return null
    }

    matchedIds.add(String(current._id))
    matched.push(current)
  }

  return matched.length === requestedTeams.length ? matched : null
}

export async function registerTeamPair(actor, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to register teams.', 403)
  }

  const input = validateRegisterPairInput(payload)
  const tournament = await loadTournamentForActor(actor, input.tournamentId, { write: true })

  if (!isTournamentRegistrationOpen(tournament)) {
    throw new AppError(getRegistrationClosedReason(tournament) || 'Registration is not allowed for this tournament.', 409)
  }

  const createdPlayerIds = []
  const createdTeamIds = []

  try {
    const result = await withSafeTransaction(async (session) => {
      createdPlayerIds.length = 0
      createdTeamIds.length = 0

      const groupTournament = input.teams.some((team) => team.groupAssignment?.groupId)
        ? await lockTournamentGroups(tournament._id, session)
        : tournament

      const resolvedTeams = []
      for (const team of input.teams) {
        const group = team.groupAssignment ? resolveTeamGroup(groupTournament, team.groupAssignment) : {}
        const players = []
        for (const slot of team.players) {
          players.push(await resolvePlayerSlot(slot, session, createdPlayerIds))
        }
        resolvedTeams.push({
          name: team.name,
          players,
          leaderPlayerId: resolveLeaderPlayerId(team, players, team.name),
          ...(group.groupId ? group : {}),
        })
      }

      const playerIds = resolvedTeams.flatMap((team) => team.players.map((player) => player._id))
      assertDistinctPlayers(playerIds)

      const existingTeams = await findExistingTeams(
        tournament._id,
        resolvedTeams.map((team) => ({
          name: team.name,
          players: team.players.map((player) => player._id),
          groupId: team.groupId,
          subGroupId: team.subGroupId,
        })),
        session,
      )
      if (existingTeams) {
        return existingTeams
      }

      for (const team of resolvedTeams) {
        await assertTeamRegistrationIntegrity({
          tournamentId: tournament._id,
          players: team.players.map((player) => player._id),
          session,
        })
      }

      const officialTeamIds = await assignOfficialTeamIds(
        groupTournament,
        resolvedTeams.map((team) => ({ groupId: team.groupId, subGroupId: team.subGroupId })),
        { session },
      )

      const createdTeams = await Team.create(
        resolvedTeams.map((team, index) => ({
          tournamentId: tournament._id,
          name: team.name,
          players: team.players.map((player) => player._id),
          leaderPlayerId: team.leaderPlayerId,
          groupId: team.groupId,
          subGroupId: team.subGroupId,
          ...(officialTeamIds[index] ? { officialTeamId: officialTeamIds[index] } : {}),
          createdBy: actor._id,
        })),
        sessionOption(session),
      )

      createdTeamIds.push(...createdTeams.map((team) => team._id))
      return createdTeams
    })

    const teams = []
    for (const team of result) {
      teams.push(await serializeTeam(team, actor))
    }

    return {
      teams,
      teamA: teams[0] || null,
      teamB: teams[1] || null,
    }
  } catch (error) {
    if (createdTeamIds.length || createdPlayerIds.length) {
      await Team.deleteMany({ _id: { $in: createdTeamIds } })
      await Player.deleteMany({ _id: { $in: createdPlayerIds } })
    }
    throw error
  }
}

export async function listTeams(actor, query = {}) {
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

  if (query.status) {
    filter.registrationStatus = query.status
  }

  if (query.search) {
    filter.name = { $regex: escapeRegex(String(query.search).trim()), $options: 'i' }
  }

  const [items, total] = await Promise.all([
    Team.find(filter)
      .populate('tournamentId', 'name status groups')
      .populate('players')
      .populate('createdBy', 'name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Team.countDocuments(filter),
  ])

  const visible = []
  for (const team of items) {
    const tournament = team.tournamentId
    if (tournament && canAccessTournament(actor, tournament)) {
      visible.push(toPublicTeam(team, { includePrivatePlayers: canViewStaffPlayerDetails(actor) }))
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

export async function getTeamById(actor, teamId) {
  assertValidObjectId(teamId, 'teamId')
  const team = await Team.findById(teamId)
    .populate('tournamentId', 'name status groups')
    .populate('players')
    .populate('createdBy', 'name')

  if (!team) {
    throw new AppError('Team not found.', 404)
  }

  if (!canAccessTournament(actor, team.tournamentId)) {
    throw new AppError('You are not allowed to access this team.', 403)
  }

  return toPublicTeam(team, { includePrivatePlayers: canViewStaffPlayerDetails(actor) })
}

export async function updateTeam(actor, teamId, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to update teams.', 403)
  }

  assertValidObjectId(teamId, 'teamId')
  const team = await Team.findById(teamId)
  if (!team) {
    throw new AppError('Team not found.', 404)
  }

  const tournament = await loadTournamentForActor(actor, team.tournamentId, { write: true })
  if (!isTournamentRegistrationOpen(tournament) && payload.players) {
    throw new AppError('Team players cannot be changed after registration closes.', 409)
  }

  const updates = validateUpdateTeamInput(payload)
  const groupChange = updates.groupAssignment && {
    teamId: team._id,
    current: { groupId: team.groupId, subGroupId: team.subGroupId },
    assignment: updates.groupAssignment,
  }
  if (groupChange) {
    // Checked before any new player is created, and again while the groups are locked below.
    await resolveTeamGroupChange(tournament, groupChange)
  }

  if (updates.name && updates.name !== team.name) {
    team.name = updates.name
  }

  if (updates.players) {
    const createdPlayerIds = []
    const resolved = []
    for (const slot of updates.players) {
      resolved.push(await resolvePlayerSlot(slot, null, createdPlayerIds))
    }

    if (idsAreEqual(resolved[0]._id, resolved[1]._id)) {
      throw new AppError('A team must contain two different players.', 400)
    }

    await assertTeamRegistrationIntegrity({
      tournamentId: team.tournamentId,
      players: resolved.map((player) => player._id),
      excludeTeamId: team._id,
      registrationStatus: updates.registrationStatus || team.registrationStatus,
    })

    team.players = resolved.map((player) => player._id)
  }

  if (updates.leaderIndex !== undefined || updates.leaderPlayerId) {
    const currentPlayers = await Player.find({ _id: { $in: team.players } })
    const orderedPlayers = team.players.map((playerId) =>
      currentPlayers.find((player) => String(player._id) === String(playerId)),
    )
    team.leaderPlayerId = resolveLeaderPlayerId(updates, orderedPlayers)
  } else if (team.leaderPlayerId && !team.players.some((playerId) => String(playerId) === String(team.leaderPlayerId))) {
    team.leaderPlayerId = team.players[0]
  }

  if (updates.registrationStatus) {
    team.registrationStatus = updates.registrationStatus
  }

  if (groupChange) {
    await saveWithGroup(team, async (locked, session) => {
      const next = await resolveTeamGroupChange(locked, groupChange, session)
      const currentSlot = officialLeagueSlot(locked, { groupId: team.groupId, subGroupId: team.subGroupId })
      const nextSlot = officialLeagueSlot(locked, next)
      if (sameLeagueSlot(currentSlot, nextSlot)) {
        return next
      }

      const [officialTeamId] = nextSlot
        ? await assignOfficialTeamIds(locked, [next], { excludeTeamId: team._id, session })
        : [null]
      const change = officialIdChange(team, officialTeamId)
      if (change.retiredOfficialTeamId) {
        await retireOfficialTeamId(team.tournamentId, change.retiredOfficialTeamId, session)
      }
      return {
        ...next,
        officialTeamId: change.officialTeamId || null,
        previousOfficialTeamIds: change.previousOfficialTeamIds,
      }
    })
  } else {
    await team.save()
  }
  return getTeamById(actor, team._id)
}

const TEAM_DELETE_BLOCKED_MESSAGE =
  'This team cannot be permanently deleted because match, scoring, or tournament history exists. Existing players and records were left unchanged. Withdraw the team instead if it should no longer participate.'

async function teamHasHistoricalRecords(team, session) {
  const teamId = team._id
  const [match, game, scoreEvent, qualificationEvent, series] = await Promise.all([
    Match.findOne({
      $or: [{ teamA: teamId }, { teamB: teamId }, { winnerTeamId: teamId }],
    })
      .select('_id')
      .session(session || null)
      .lean(),
    Game.findOne({ winnerTeamId: teamId }).select('_id').session(session || null).lean(),
    ScoreEvent.findOne({ teamId }).select('_id').session(session || null).lean(),
    QualificationEvent.findOne({ teamId }).select('_id').session(session || null).lean(),
    Series.findOne({ $or: [{ teamA: teamId }, { teamB: teamId }] }).select('_id').session(session || null).lean(),
  ])

  const progressedQualification =
    team.qualificationStatus && team.qualificationStatus !== TEAM_QUALIFICATION_STATUSES.PENDING
  const inactiveRegistration =
    team.registrationStatus && team.registrationStatus !== TEAM_REGISTRATION_STATUSES.REGISTERED

  return Boolean(
    match || game || scoreEvent || qualificationEvent || series || progressedQualification || inactiveRegistration,
  )
}

export async function deleteTeam(actor, teamId) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to delete teams.', 403)
  }

  assertValidObjectId(teamId, 'teamId')

  return withSafeTransaction(async (session) => {
    const team = await Team.findById(teamId).session(session || null)
    if (!team) {
      throw new AppError('Team not found.', 404)
    }

    const tournament = await Tournament.findById(team.tournamentId).session(session || null)
    if (!tournament) {
      throw new AppError('Tournament not found.', 404)
    }

    if (!canAccessTournament(actor, tournament, { write: true })) {
      throw new AppError('You are not allowed to delete this team.', 403)
    }

    if (await teamHasHistoricalRecords(team, session)) {
      throw new AppError(TEAM_DELETE_BLOCKED_MESSAGE, 409)
    }

    const deleted = await Team.findOneAndDelete({ _id: team._id }).session(session || null)
    if (!deleted) {
      throw new AppError('Team not found.', 404)
    }

    if (await teamHasHistoricalRecords(deleted, session)) {
      if (!session) {
        await Team.create(deleted.toObject())
      }
      throw new AppError(TEAM_DELETE_BLOCKED_MESSAGE, 409)
    }

    if (deleted.officialTeamId) {
      await retireOfficialTeamId(deleted.tournamentId, deleted.officialTeamId, session)
    }

    return { deleted: true, teamId: String(team._id) }
  })
}
