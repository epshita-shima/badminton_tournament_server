import { TOURNAMENT_MANAGED_STATUS_VALUES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { parseDateOnly } from '../utils/dateOnly.js'
import { isValidObjectId } from '../utils/objectId.js'
import { normalizeScoringConfig, validateScoringConfig } from '../services/scoringConfigService.js'

function optionalString(value, fieldName, maxLength) {
  if (value === undefined) {
    return undefined
  }

  const text = String(value || '').trim()
  if (!text) {
    return ''
  }

  if (maxLength && text.length > maxLength) {
    throw new AppError(`${fieldName} cannot exceed ${maxLength} characters.`, 400)
  }

  return text
}

function optionalUrl(value, fieldName) {
  const text = optionalString(value, fieldName, 500)
  if (text === undefined || text === '') {
    return text
  }

  if (text.startsWith('/uploads/tournaments/') && !text.includes('..')) {
    return text
  }

  try {
    const parsed = new URL(text)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('invalid protocol')
    }
  } catch {
    throw new AppError(`${fieldName} must be a valid http or https URL.`, 400)
  }

  return text
}

function uniqueObjectIds(values, fieldName) {
  if (values === undefined) {
    return undefined
  }

  if (!Array.isArray(values)) {
    throw new AppError(`${fieldName} must be an array.`, 400)
  }

  const ids = values.map((value) => String(value))
  if (ids.some((id) => !isValidObjectId(id))) {
    throw new AppError(`${fieldName} contains an invalid identifier.`, 400)
  }

  if (new Set(ids).size !== ids.length) {
    throw new AppError('Duplicate administrator assignments are not allowed.', 400)
  }

  return ids
}

export function validateTournamentDates({ tournamentDate, registrationStartDate, registrationEndDate }) {
  if (compareRequiredDates(registrationStartDate, registrationEndDate) > 0) {
    throw new AppError('Registration start date must not be after registration end date.', 400)
  }

  if (compareRequiredDates(registrationEndDate, tournamentDate) > 0) {
    throw new AppError('Registration end date must not be after the tournament date.', 400)
  }
}

function compareRequiredDates(left, right) {
  return left.getTime() - right.getTime()
}

export function validateCreateTournamentInput(payload = {}) {
  const name = String(payload.name || '').trim()
  const venue = String(payload.venue || '').trim()

  if (!name) {
    throw new AppError('Tournament name is required.', 400)
  }

  if (!venue) {
    throw new AppError('Venue is required.', 400)
  }

  const tournamentDate = parseDateOnly(payload.tournamentDate || payload.startDate, 'Tournament date')
  const registrationStartDate = parseDateOnly(payload.registrationStartDate, 'Registration start date')
  const registrationEndDate = parseDateOnly(payload.registrationEndDate, 'Registration end date')
  validateTournamentDates({ tournamentDate, registrationStartDate, registrationEndDate })

  return {
    name,
    venue,
    startDate: tournamentDate,
    endDate: payload.endDate ? parseDateOnly(payload.endDate, 'End date') : undefined,
    registrationStartDate,
    registrationEndDate,
    description: optionalString(payload.description, 'Description', 2000),
    organizer: optionalString(payload.organizer, 'Organizer', 160),
    bannerUrl: optionalUrl(payload.bannerUrl || payload.logo, 'Banner URL'),
    assignedAdminIds: uniqueObjectIds(payload.assignedAdminIds, 'assignedAdminIds') || [],
    scoringConfig: validateScoringConfig(normalizeScoringConfig(payload.scoringConfig || {})),
  }
}

export function validateUpdateTournamentInput(payload = {}) {
  const updates = {}

  if (payload.name !== undefined) {
    const name = String(payload.name || '').trim()
    if (!name) {
      throw new AppError('Tournament name is required.', 400)
    }
    updates.name = name
  }

  if (payload.venue !== undefined) {
    const venue = String(payload.venue || '').trim()
    if (!venue) {
      throw new AppError('Venue is required.', 400)
    }
    updates.venue = venue
  }

  if (payload.tournamentDate !== undefined || payload.startDate !== undefined) {
    updates.startDate = parseDateOnly(payload.tournamentDate || payload.startDate, 'Tournament date')
  }

  if (payload.endDate !== undefined) {
    updates.endDate = payload.endDate ? parseDateOnly(payload.endDate, 'End date') : null
  }

  if (payload.registrationStartDate !== undefined) {
    updates.registrationStartDate = parseDateOnly(payload.registrationStartDate, 'Registration start date')
  }

  if (payload.registrationEndDate !== undefined) {
    updates.registrationEndDate = parseDateOnly(payload.registrationEndDate, 'Registration end date')
  }

  if (payload.description !== undefined) {
    updates.description = optionalString(payload.description, 'Description', 2000)
  }

  if (payload.organizer !== undefined) {
    updates.organizer = optionalString(payload.organizer, 'Organizer', 160)
  }

  if (payload.bannerUrl !== undefined || payload.logo !== undefined) {
    updates.bannerUrl = optionalUrl(payload.bannerUrl || payload.logo, 'Banner URL')
    updates.logo = updates.bannerUrl
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid tournament fields were provided.', 400)
  }

  return updates
}

export function validateTournamentStatusInput(payload = {}) {
  const status = String(payload.status || '').trim()
  if (!TOURNAMENT_MANAGED_STATUS_VALUES.includes(status)) {
    throw new AppError('Invalid tournament status.', 400)
  }
  return status
}

export function validateScoringConfigInput(payload = {}) {
  const source = payload.scoringConfig || payload
  return validateScoringConfig(normalizeScoringConfig(source))
}

export function validateAssignedAdminsInput(payload = {}) {
  const assignedAdminIds = uniqueObjectIds(payload.assignedAdminIds ?? payload.adminIds, 'assignedAdminIds')
  if (!assignedAdminIds) {
    throw new AppError('assignedAdminIds is required.', 400)
  }
  return assignedAdminIds
}
