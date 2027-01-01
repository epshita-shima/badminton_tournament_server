import { AppError } from '../utils/AppError.js'
import { isValidObjectId } from '../utils/objectId.js'

const MAX_NAME_LENGTH = 60

export function validateGroupName(value, label = 'Group name') {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ')
  if (!name) {
    throw new AppError(`${label} is required.`, 400)
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new AppError(`${label} cannot exceed ${MAX_NAME_LENGTH} characters.`, 400)
  }
  return name
}

function validateHasSubGroups(value) {
  if (typeof value !== 'boolean') {
    throw new AppError('hasSubGroups must be true or false.', 400)
  }
  return value
}

export function validateCreateGroupInput(payload = {}) {
  return {
    name: validateGroupName(payload.name),
    hasSubGroups: payload.hasSubGroups === undefined ? false : validateHasSubGroups(payload.hasSubGroups),
  }
}

export function validateUpdateGroupInput(payload = {}) {
  const updates = {}
  if (payload.name !== undefined) {
    updates.name = validateGroupName(payload.name)
  }
  if (payload.hasSubGroups !== undefined) {
    updates.hasSubGroups = validateHasSubGroups(payload.hasSubGroups)
  }
  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid group fields were provided.', 400)
  }
  return updates
}

function optionalId(value, label) {
  if (value === undefined || value === null || value === '') {
    return null
  }
  if (!isValidObjectId(value)) {
    throw new AppError(`Select a valid ${label}.`, 400)
  }
  return String(value)
}

/** Returns undefined when the request does not mention a group, so older clients are unaffected. */
export function validateGroupAssignment(payload = {}) {
  if (payload?.groupId === undefined && payload?.subGroupId === undefined) {
    return undefined
  }
  return {
    groupId: optionalId(payload.groupId, 'group'),
    subGroupId: optionalId(payload.subGroupId, 'sub-group'),
  }
}
