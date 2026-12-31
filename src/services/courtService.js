import { Court } from '../models/Court.js'
import { Match } from '../models/Match.js'
import { COURT_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { toPublicCourt } from '../utils/sanitizeCourt.js'
import { toPublicMatch } from '../utils/sanitizeMatch.js'
import { getMatchScoreSummary } from './liveScoringService.js'
import { assertValidObjectId } from '../validators/objectId.js'
import {
  validateCourtStatusInput,
  validateCreateCourtInput,
  validateUpdateCourtInput,
} from '../validators/courtValidators.js'
import { canManageTournaments } from './permissionService.js'
import { idsAreEqual } from '../utils/objectId.js'

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function assertCanManageCourts(actor) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to manage courts.', 403)
  }
}

async function serializeCourt(court) {
  const populated = await Court.findById(court._id).populate('createdBy', 'name')
  return toPublicCourt(populated)
}

export async function listCourts(actor, query = {}) {
  if (!actor?.isActive) {
    throw new AppError('You are not allowed to view courts.', 403)
  }

  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = {}

  if (query.status) {
    if (![COURT_STATUSES.ACTIVE, COURT_STATUSES.INACTIVE].includes(query.status)) {
      throw new AppError('Invalid court status.', 400)
    }
    filter.status = query.status
  }

  if (query.search) {
    const term = escapeRegex(String(query.search).trim())
    filter.$or = [
      { name: { $regex: term, $options: 'i' } },
      { code: { $regex: term, $options: 'i' } },
      { description: { $regex: term, $options: 'i' } },
    ]
  }

  const [items, total] = await Promise.all([
    Court.find(filter)
      .populate('createdBy', 'name')
      .sort({ name: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Court.countDocuments(filter),
  ])

  return {
    items: items.map((court) => toPublicCourt(court)),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function getCourtById(actor, courtId) {
  if (!actor?.isActive) {
    throw new AppError('You are not allowed to view courts.', 403)
  }

  assertValidObjectId(courtId, 'courtId')
  const court = await Court.findById(courtId).populate('createdBy', 'name')
  if (!court) {
    throw new AppError('Court not found.', 404)
  }

  return toPublicCourt(court)
}

export async function createCourt(actor, payload) {
  assertCanManageCourts(actor)
  const input = validateCreateCourtInput(payload)

  try {
    const created = await Court.create({
      ...input,
      createdBy: actor._id,
    })
    return serializeCourt(created)
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError('A court with this code already exists.', 409)
    }
    throw error
  }
}

export async function updateCourt(actor, courtId, payload) {
  assertCanManageCourts(actor)
  assertValidObjectId(courtId, 'courtId')

  const court = await Court.findById(courtId)
  if (!court) {
    throw new AppError('Court not found.', 404)
  }

  const updates = validateUpdateCourtInput(payload)
  Object.assign(court, updates)

  try {
    await court.save()
    return serializeCourt(court)
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError('A court with this code already exists.', 409)
    }
    throw error
  }
}

export async function updateCourtStatus(actor, courtId, payload) {
  const { status } = validateCourtStatusInput(payload)
  return updateCourt(actor, courtId, { status })
}

function occupancyForCourt(matches) {
  const live = matches.find((match) => match.status === MATCH_STATUSES.LIVE)
  if (live) {
    return { state: 'live', match: live }
  }

  const upcoming = matches
    .filter((match) => [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY].includes(match.status))
    .sort((left, right) => {
      const dateCompare = String(left.matchDate || '').localeCompare(String(right.matchDate || ''))
      if (dateCompare !== 0) return dateCompare
      return String(left.startTime || '').localeCompare(String(right.startTime || ''))
    })[0]

  if (upcoming) {
    return { state: 'upcoming', match: upcoming }
  }

  const completed = matches
    .filter((match) => match.status === MATCH_STATUSES.COMPLETED)
    .sort((left, right) => new Date(right.completedAt || right.updatedAt || 0) - new Date(left.completedAt || left.updatedAt || 0))[0]

  if (completed) {
    return { state: 'completed', match: completed }
  }

  return { state: 'available', match: null }
}

export async function getCourtOverview(actor) {
  if (!actor?.isActive) {
    throw new AppError('You are not allowed to view courts.', 403)
  }

  const courts = await Court.find({ status: COURT_STATUSES.ACTIVE }).sort({ name: 1 })
  const courtIds = courts.map((court) => court._id)
  const matchFilter = {
    courtId: { $in: courtIds },
    status: { $in: [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED] },
  }

  const matches = await Match.find(matchFilter)
    .populate('tournamentId', 'name status assignedAdminIds')
    .populate({ path: 'teamA', populate: { path: 'players' } })
    .populate({ path: 'teamB', populate: { path: 'players' } })
    .populate('courtId', 'name code status')
    .populate('assignedScorekeeperId', 'name email role employeeId')
    .populate('createdBy', 'name')

  const items = []
  for (const court of courts) {
    const courtMatches = matches.filter((match) => idsAreEqual(match.courtId?._id || match.courtId, court._id))
    const occupancy = occupancyForCourt(courtMatches)
    const currentMatch = occupancy.match ? toPublicMatch(occupancy.match) : null
    if (currentMatch) {
      currentMatch.liveScore = await getMatchScoreSummary(currentMatch.id)
    }

    items.push({
      court: toPublicCourt(court),
      state: occupancy.state,
      currentMatch,
    })
  }

  return items
}
