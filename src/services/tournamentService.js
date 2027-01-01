import { Match } from '../models/Match.js'
import { QualificationEvent } from '../models/QualificationEvent.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Series } from '../models/Series.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { User } from '../models/User.js'
import { USER_ROLES } from '../constants/roles.js'
import {
  MATCH_STATUSES,
  TOURNAMENT_READ_ONLY_STATUSES,
  TOURNAMENT_STATUSES,
} from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { toPublicTournament } from '../utils/sanitizeTournament.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  validateAssignedAdminsInput,
  validateCreateTournamentInput,
  validateScoringConfigInput,
  validateTournamentStatusInput,
  validateUpdateTournamentInput,
} from '../validators/tournamentValidators.js'
import { mergeScoringConfig } from './scoringConfigService.js'
import { canManageTournaments, isAuthorizedForTournament } from './permissionService.js'
import { removeLocalTournamentBanner } from '../utils/tournamentBanner.js'
import { withSafeTransaction } from './transactionService.js'

const STATUS_TRANSITIONS = Object.freeze({
  [TOURNAMENT_STATUSES.DRAFT]: [TOURNAMENT_STATUSES.UPCOMING, TOURNAMENT_STATUSES.CANCELLED],
  [TOURNAMENT_STATUSES.UPCOMING]: [TOURNAMENT_STATUSES.ONGOING, TOURNAMENT_STATUSES.CANCELLED],
  [TOURNAMENT_STATUSES.REGISTRATION]: [
    TOURNAMENT_STATUSES.UPCOMING,
    TOURNAMENT_STATUSES.ONGOING,
    TOURNAMENT_STATUSES.CANCELLED,
  ],
  [TOURNAMENT_STATUSES.ONGOING]: [TOURNAMENT_STATUSES.COMPLETED, TOURNAMENT_STATUSES.CANCELLED],
  [TOURNAMENT_STATUSES.COMPLETED]: [],
  [TOURNAMENT_STATUSES.CANCELLED]: [],
})

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isAssignedAdmin(user, tournament) {
  const userId = user._id || user.id
  return (tournament.assignedAdminIds || []).some((id) => idsAreEqual(id, userId))
}

export function canAccessTournament(user, tournament, { write = false } = {}) {
  if (!user || !tournament || !user.isActive) {
    return false
  }

  if (user.role === USER_ROLES.SUPER_ADMIN) {
    return true
  }

  if (user.role === USER_ROLES.TOURNAMENT_ADMIN) {
    return isAssignedAdmin(user, tournament) || isAuthorizedForTournament(user, tournament._id)
  }

  if (write) {
    return false
  }

  return user.role === USER_ROLES.VIEWER || user.role === USER_ROLES.SCOREKEEPER
}

export async function buildAccessFilter(user) {
  if (user.role === USER_ROLES.SUPER_ADMIN || user.role === USER_ROLES.VIEWER || user.role === USER_ROLES.SCOREKEEPER) {
    return {}
  }

  if (user.role === USER_ROLES.TOURNAMENT_ADMIN) {
    const authorizedIds = user.authorizedTournamentIds || []
    return {
      $or: [{ assignedAdminIds: user._id }, { _id: { $in: authorizedIds } }],
    }
  }

  return { _id: { $in: [] } }
}

export async function loadTournament(tournamentId) {
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  return tournament
}

async function loadAdmins(assignedAdminIds = []) {
  if (!assignedAdminIds.length) {
    return []
  }

  const users = await User.find({ _id: { $in: assignedAdminIds } }).select('name email role isActive')
  const usersById = new Map(users.map((user) => [String(user._id), user]))
  return assignedAdminIds.map((id) => usersById.get(String(id))).filter(Boolean)
}

async function serializeTournament(tournament) {
  const populated = await Tournament.findById(tournament._id).populate('createdBy', 'name email')
  const admins = await loadAdmins(populated.assignedAdminIds)
  return toPublicTournament(populated, { admins })
}

async function assertAssignableAdmins(adminIds) {
  if (!adminIds.length) {
    return []
  }

  const users = await User.find({ _id: { $in: adminIds } })
  if (users.length !== adminIds.length) {
    throw new AppError('One or more assigned administrators were not found.', 400)
  }

  for (const user of users) {
    if (user.role !== USER_ROLES.TOURNAMENT_ADMIN) {
      throw new AppError('Only tournament admins can be assigned to a tournament.', 400)
    }
    if (!user.isActive) {
      throw new AppError('Inactive users cannot be assigned as tournament administrators.', 400)
    }
  }

  return adminIds
}

async function syncAdminAssignments(tournamentId, previousIds, nextIds) {
  const previous = previousIds.map(String)
  const next = nextIds.map(String)
  const added = next.filter((id) => !previous.includes(id))
  const removed = previous.filter((id) => !next.includes(id))

  if (added.length) {
    await User.updateMany(
      { _id: { $in: added } },
      { $addToSet: { authorizedTournamentIds: tournamentId } },
    )
  }

  if (removed.length) {
    await User.updateMany(
      { _id: { $in: removed } },
      { $pull: { authorizedTournamentIds: tournamentId } },
    )
  }
}

export function assertWritable(tournament) {
  if (TOURNAMENT_READ_ONLY_STATUSES.includes(tournament.status)) {
    throw new AppError('Completed and cancelled tournaments are read-only.', 409)
  }
}

export function assertCanWrite(user, tournament) {
  if (!canManageTournaments(user) || !canAccessTournament(user, tournament, { write: true })) {
    throw new AppError('You are not allowed to manage this tournament.', 403)
  }
}

export async function createTournament(actor, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to create tournaments.', 403)
  }

  const input = validateCreateTournamentInput(payload)
  const assignedAdminIds = [...input.assignedAdminIds]

  if (actor.role === USER_ROLES.TOURNAMENT_ADMIN && !assignedAdminIds.includes(String(actor._id))) {
    assignedAdminIds.push(String(actor._id))
  }

  await assertAssignableAdmins(assignedAdminIds)

  const tournament = await Tournament.create({
    name: input.name,
    venue: input.venue,
    startDate: input.startDate,
    endDate: input.endDate,
    description: input.description,
    organizer: input.organizer,
    bannerUrl: input.bannerUrl,
    logo: input.bannerUrl,
    scoringConfig: input.scoringConfig,
    assignedAdminIds,
    createdBy: actor._id,
    status: TOURNAMENT_STATUSES.DRAFT,
  })

  await syncAdminAssignments(tournament._id, [], assignedAdminIds)
  return serializeTournament(tournament)
}

export async function listTournaments(actor, query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = await buildAccessFilter(actor)

  if (query.status) {
    filter.status =
      query.status === TOURNAMENT_STATUSES.UPCOMING
        ? { $in: [TOURNAMENT_STATUSES.UPCOMING, TOURNAMENT_STATUSES.REGISTRATION] }
        : query.status
  }

  if (query.search) {
    filter.name = { $regex: escapeRegex(String(query.search).trim()), $options: 'i' }
  }

  const [items, total, summarySource] = await Promise.all([
    Tournament.find(filter)
      .populate('createdBy', 'name email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Tournament.countDocuments(filter),
    Tournament.find(await buildAccessFilter(actor)).select('status createdAt name venue startDate'),
  ])

  const serialized = await Promise.all(items.map((item) => serializeTournament(item)))
  const summary = {
    total: summarySource.length,
    draft: summarySource.filter((item) => item.status === TOURNAMENT_STATUSES.DRAFT).length,
    upcoming: summarySource.filter((item) =>
      [TOURNAMENT_STATUSES.UPCOMING, TOURNAMENT_STATUSES.REGISTRATION].includes(item.status),
    ).length,
    ongoing: summarySource.filter((item) => item.status === TOURNAMENT_STATUSES.ONGOING).length,
    recent: summarySource
      .slice()
      .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
      .slice(0, 5)
      .map((item) => ({
        id: String(item._id),
        name: item.name,
        venue: item.venue,
        status: item.status,
        tournamentDate: item.startDate ? item.startDate.toISOString() : null,
        createdAt: item.createdAt,
      })),
  }

  return {
    items: serialized,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
    summary,
  }
}

export async function getTournamentById(actor, tournamentId) {
  const tournament = await loadTournament(tournamentId)

  if (!canAccessTournament(actor, tournament)) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  return serializeTournament(tournament)
}

export async function updateTournament(actor, tournamentId, payload) {
  const tournament = await loadTournament(tournamentId)
  assertCanWrite(actor, tournament)
  assertWritable(tournament)

  const updates = validateUpdateTournamentInput(payload)
  const previousBannerUrl = tournament.bannerUrl || tournament.logo || ''
  Object.assign(tournament, updates)

  await tournament.save()

  if (updates.bannerUrl !== undefined && previousBannerUrl && previousBannerUrl !== updates.bannerUrl) {
    await removeLocalTournamentBanner(previousBannerUrl)
  }

  return serializeTournament(tournament)
}

export async function updateTournamentStatus(actor, tournamentId, payload) {
  const tournament = await loadTournament(tournamentId)
  assertCanWrite(actor, tournament)

  const nextStatus = validateTournamentStatusInput(payload)
  if (tournament.status === nextStatus) {
    return serializeTournament(tournament)
  }

  const allowed = STATUS_TRANSITIONS[tournament.status] || []
  if (!allowed.includes(nextStatus)) {
    throw new AppError(`Cannot change tournament status from ${tournament.status} to ${nextStatus}.`, 409)
  }

  if (nextStatus === TOURNAMENT_STATUSES.COMPLETED) {
    const unfinished = await Match.countDocuments({
      tournamentId: tournament._id,
      status: { $in: [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE] },
    })
    if (unfinished > 0) {
      throw new AppError('Complete or cancel every unfinished match before completing the tournament.', 409)
    }
  }

  tournament.status = nextStatus
  await tournament.save()
  return serializeTournament(tournament)
}

export async function updateTournamentScoringConfig(actor, tournamentId, payload) {
  const tournament = await loadTournament(tournamentId)
  assertCanWrite(actor, tournament)
  assertWritable(tournament)

  tournament.scoringConfig = mergeScoringConfig(
    tournament.scoringConfig?.toObject?.() || tournament.scoringConfig,
    payload.scoringConfig || payload,
  )
  await tournament.save()
  return serializeTournament(tournament)
}

export async function updateTournamentAdmins(actor, tournamentId, payload) {
  const tournament = await loadTournament(tournamentId)
  assertCanWrite(actor, tournament)
  assertWritable(tournament)

  const assignedAdminIds = await assertAssignableAdmins(validateAssignedAdminsInput(payload))
  const previousIds = (tournament.assignedAdminIds || []).map(String)
  tournament.assignedAdminIds = assignedAdminIds
  await tournament.save()
  await syncAdminAssignments(tournament._id, previousIds, assignedAdminIds)
  return serializeTournament(tournament)
}

export async function getTournamentAdmins(actor, tournamentId) {
  const tournament = await getTournamentById(actor, tournamentId)
  return {
    tournamentId: tournament.id,
    items: tournament.assignedAdmins,
  }
}

const TOURNAMENT_DELETE_BLOCKED_MESSAGE =
  'This tournament cannot be permanently deleted because teams, matches, standings history, Series records, or scoring history exist. Existing teams, matches, sets, and ScoreEvents were left unchanged.'

async function tournamentHasDependentRecords(tournamentId, session) {
  const [team, match, series, scoreEvent, qualificationEvent] = await Promise.all([
    Team.findOne({ tournamentId }).select('_id').session(session || null).lean(),
    Match.findOne({ tournamentId }).select('_id').session(session || null).lean(),
    Series.findOne({ tournamentId }).select('_id').session(session || null).lean(),
    ScoreEvent.findOne({ tournamentId }).select('_id').session(session || null).lean(),
    QualificationEvent.findOne({ tournamentId }).select('_id').session(session || null).lean(),
  ])

  return Boolean(team || match || series || scoreEvent || qualificationEvent)
}

export async function deleteTournament(actor, tournamentId) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to delete tournaments.', 403)
  }

  assertValidObjectId(tournamentId, 'tournamentId')

  const result = await withSafeTransaction(async (session) => {
    const tournament = await Tournament.findById(tournamentId).session(session || null)
    if (!tournament) {
      throw new AppError('Tournament not found.', 404)
    }
    if (!canAccessTournament(actor, tournament, { write: true })) {
      throw new AppError('You are not allowed to delete this tournament.', 403)
    }
    if (await tournamentHasDependentRecords(tournament._id, session)) {
      throw new AppError(TOURNAMENT_DELETE_BLOCKED_MESSAGE, 409)
    }

    const deleted = await Tournament.findOneAndDelete({ _id: tournament._id }).session(session || null)
    if (!deleted) {
      throw new AppError('Tournament not found.', 404)
    }
    if (await tournamentHasDependentRecords(deleted._id, session)) {
      if (!session) {
        await Tournament.create(deleted.toObject())
      }
      throw new AppError(TOURNAMENT_DELETE_BLOCKED_MESSAGE, 409)
    }

    return {
      deleted: true,
      tournamentId: String(tournament._id),
      bannerUrl: tournament.bannerUrl || tournament.logo || '',
    }
  })

  await User.updateMany(
    { authorizedTournamentIds: tournamentId },
    { $pull: { authorizedTournamentIds: tournamentId } },
  )

  if (result.bannerUrl) {
    await removeLocalTournamentBanner(result.bannerUrl)
  }

  return { deleted: true, tournamentId: result.tournamentId }
}
