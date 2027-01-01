import { Player } from '../models/Player.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { toPublicPlayer } from '../utils/sanitizePlayer.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { validatePlayerInput } from '../validators/playerValidators.js'
import { buildPlayerSearchFilter } from './playerQueryService.js'
import { canAccessTournament } from './tournamentService.js'
import { canManageTournaments, canViewStaffPlayerDetails } from './permissionService.js'
import { withSafeTransaction } from './transactionService.js'

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function loadRegistrations(playerIds) {
  if (!playerIds.length) {
    return new Map()
  }

  const teams = await Team.find({
    players: { $in: playerIds },
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
  })
    .populate('tournamentId', 'name status')
    .lean()

  const registrations = new Map(playerIds.map((id) => [String(id), []]))

  teams.forEach((team) => {
    team.players.forEach((playerId) => {
      const key = String(playerId)
      if (!registrations.has(key)) {
        return
      }
      registrations.get(key).push({
        teamId: String(team._id),
        teamName: team.name,
        tournamentId: String(team.tournamentId?._id || team.tournamentId),
        tournamentName: team.tournamentId?.name || '',
        status: team.registrationStatus,
      })
    })
  })

  return registrations
}

async function serializePlayers(players, actor) {
  const registrations = await loadRegistrations(players.map((player) => player._id))
  const includePrivate = canViewStaffPlayerDetails(actor)
  return players.map((player) =>
    toPublicPlayer(player, {
      registrations: registrations.get(String(player._id)) || [],
      includePrivate,
    }),
  )
}

export async function findReusablePlayer({ employeeId, phone, session } = {}) {
  if (employeeId) {
    const existing = await Player.findOne({ employeeId }).session(session || null)
    if (existing) {
      return existing
    }
  }

  if (phone) {
    const matches = await Player.find({ phone, isActive: true }).session(session || null).limit(2)
    if (matches.length >= 1) {
      throw new AppError('A player with this phone number already exists. Select the existing player instead.', 409)
    }
  }

  return null
}

async function findRetryPlayer(input, session) {
  if (input.employeeId) {
    const existing = await Player.findOne({ employeeId: input.employeeId }).session(session || null)
    if (existing) {
      return existing
    }
  }

  if (input.phone && input.name) {
    const matches = await Player.find({
      phone: input.phone,
      name: input.name,
      isActive: true,
    })
      .session(session || null)
      .limit(2)

    if (matches.length === 1) {
      return matches[0]
    }
  }

  if (!input.employeeId && !input.phone && input.name) {
    const matches = await Player.find({ name: input.name, isActive: true }).session(session || null).limit(2)
    if (matches.length === 1) {
      return matches[0]
    }
  }

  return null
}

export async function createPlayerRecord(input, session) {
  const retryPlayer = await findRetryPlayer(input, session)
  if (retryPlayer) {
    return { player: retryPlayer, created: false }
  }

  await findReusablePlayer({ phone: input.phone, session })

  const payload = {
    name: input.name,
    department: input.department || undefined,
    designation: input.designation || undefined,
    profileImage: input.profileImage || undefined,
    phone: input.phone || undefined,
    employeeId: input.employeeId || undefined,
  }

  const created = session ? (await Player.create([payload], { session }))[0] : await Player.create(payload)
  return { player: created, created: true }
}

export async function listPlayers(actor, query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = buildPlayerSearchFilter({
    search: query.search,
    isActive:
      query.isActive === undefined ? undefined : query.isActive === 'true' || query.isActive === true,
    includePrivate: canViewStaffPlayerDetails(actor),
  })

  if (query.employeeId) {
    filter.employeeId = { $regex: escapeRegex(String(query.employeeId).trim()), $options: 'i' }
  }

  if (query.phone) {
    if (!canViewStaffPlayerDetails(actor)) {
      throw new AppError('You are not allowed to search by phone number.', 403)
    }
    filter.phone = { $regex: escapeRegex(String(query.phone).trim()), $options: 'i' }
  }

  if (query.employeeId && !canViewStaffPlayerDetails(actor)) {
    throw new AppError('You are not allowed to search by Employee ID.', 403)
  }

  if (query.department) {
    filter.department = { $regex: escapeRegex(String(query.department).trim()), $options: 'i' }
  }

  if (query.tournamentId) {
    assertValidObjectId(query.tournamentId, 'tournamentId')
    const tournament = await Tournament.findById(query.tournamentId)
    if (!tournament || !canAccessTournament(actor, tournament)) {
      throw new AppError('You are not allowed to access this tournament.', 403)
    }

    const teams = await Team.find({ tournamentId: query.tournamentId }).select('players').lean()
    const playerIds = [...new Set(teams.flatMap((team) => team.players.map((id) => String(id))))]
    filter._id = { $in: playerIds }
  }

  const [items, total, departments] = await Promise.all([
    Player.find(filter).sort({ name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    Player.countDocuments(filter),
    Player.distinct('department', { department: { $nin: [null, ''] } }),
  ])

  return {
    items: await serializePlayers(items, actor),
    departments: departments.filter(Boolean).sort((left, right) => left.localeCompare(right)),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function getPlayerById(actor, playerId) {
  assertValidObjectId(playerId, 'playerId')
  const player = await Player.findById(playerId).lean()
  if (!player) {
    throw new AppError('Player not found.', 404)
  }

  const [serialized] = await serializePlayers([player], actor)
  return serialized
}

export async function createPlayer(actor, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to register players.', 403)
  }

  const input = validatePlayerInput(payload)
  const reusable = await findReusablePlayer(input)
  if (reusable) {
    throw new AppError('An existing player already matches this Employee ID or phone number. Select that player instead.', 409)
  }

  const { player } = await createPlayerRecord(input)
  return toPublicPlayer(player, { includePrivate: true })
}

export async function updatePlayer(actor, playerId, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to update players.', 403)
  }

  assertValidObjectId(playerId, 'playerId')
  const player = await Player.findById(playerId)
  if (!player) {
    throw new AppError('Player not found.', 404)
  }

  const updates = validatePlayerInput(payload, { partial: true })

  if (updates.employeeId) {
    const duplicate = await Player.findOne({ employeeId: updates.employeeId, _id: { $ne: player._id } })
    if (duplicate) {
      throw new AppError('Another player already uses this Employee ID.', 409)
    }
  }

  Object.assign(player, {
    ...updates,
    employeeId: updates.employeeId === '' ? undefined : updates.employeeId ?? player.employeeId,
    phone: updates.phone === '' ? undefined : updates.phone ?? player.phone,
  })

  await player.save()
  return getPlayerById(actor, player._id)
}

async function playerHasHistoricalRecords(playerId, session) {
  const [team, scoreEvent] = await Promise.all([
    Team.findOne({
      $or: [{ players: playerId }, { leaderPlayerId: playerId }],
    })
      .select('_id')
      .session(session || null)
      .lean(),
    ScoreEvent.findOne({ playerId }).select('_id').session(session || null).lean(),
  ])

  return Boolean(team || scoreEvent)
}

export async function deletePlayer(actor, playerId) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to delete players.', 403)
  }

  assertValidObjectId(playerId, 'playerId')

  return withSafeTransaction(async (session) => {
    const player = await Player.findById(playerId).session(session || null)
    if (!player) {
      throw new AppError('Player not found.', 404)
    }

    if (await playerHasHistoricalRecords(player._id, session)) {
      throw new AppError(
        'This player cannot be permanently deleted because historical team, match, or scoring records exist.',
        409,
      )
    }

    const deleted = await Player.findOneAndDelete({ _id: player._id }).session(session || null)
    if (!deleted) {
      throw new AppError('Player not found.', 404)
    }

    if (await playerHasHistoricalRecords(player._id, session)) {
      if (!session) {
        await Player.create(deleted.toObject())
      }
      throw new AppError(
        'This player cannot be permanently deleted because historical team, match, or scoring records exist.',
        409,
      )
    }

    return { deleted: true, playerId: String(player._id) }
  })
}
