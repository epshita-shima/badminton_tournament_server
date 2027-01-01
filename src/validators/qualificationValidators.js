import { TEAM_QUALIFICATION_ACTION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { isValidObjectId } from '../utils/objectId.js'

export function validateQualificationChangeInput(body = {}) {
  const status = String(body.status || '').trim()
  const reason = body.reason == null ? '' : String(body.reason).trim()

  if (!TEAM_QUALIFICATION_ACTION_STATUSES.includes(status)) {
    throw new AppError('Status must be qualified, eliminated, or withdrawn.', 400)
  }

  if (reason.length > 500) {
    throw new AppError('Reason cannot exceed 500 characters.', 400)
  }

  return { status, reason }
}

export function validateQualificationRestoreInput(body = {}) {
  const reason = body.reason == null ? '' : String(body.reason).trim()

  if (reason.length > 500) {
    throw new AppError('Reason cannot exceed 500 characters.', 400)
  }

  return { reason }
}

function optionalObjectId(value, fieldName) {
  if (value == null || value === '') return null
  if (!isValidObjectId(value)) {
    throw new AppError(`Invalid ${fieldName}.`, 400)
  }
  return String(value)
}

export function validateQualificationRulesInput(body = {}) {
  if (!Array.isArray(body.rules) || body.rules.length === 0) {
    throw new AppError('Qualification rules are required for each configured league group.', 400)
  }

  const seen = new Set()
  const rules = body.rules.map((rule, index) => {
    const groupId = optionalObjectId(rule?.groupId, `rules[${index}].groupId`)
    if (!groupId) {
      throw new AppError('Each qualification rule must identify a configured league group.', 400)
    }

    const subGroupId = optionalObjectId(rule?.subGroupId, `rules[${index}].subGroupId`)
    const qualifyCount = Number(rule?.qualifyCount)
    if (!Number.isInteger(qualifyCount) || qualifyCount < 0) {
      throw new AppError('Each qualification rule must use a whole number of qualifying teams.', 400)
    }

    const key = `${groupId}::${subGroupId || ''}`
    if (seen.has(key)) {
      throw new AppError('Each configured league group can have only one qualification rule.', 400)
    }
    seen.add(key)

    return { groupId, subGroupId, qualifyCount }
  })

  return { rules }
}

export function validateQualificationTieInput(body = {}) {
  const groupId = optionalObjectId(body.groupId, 'groupId')
  if (!groupId) {
    throw new AppError('A configured league group is required to resolve a qualification tie.', 400)
  }

  const subGroupId = optionalObjectId(body.subGroupId, 'subGroupId')
  const reason = body.reason == null ? '' : String(body.reason).trim()
  if (!reason) {
    throw new AppError('A reason is required to resolve a qualification tie.', 400)
  }
  if (reason.length > 500) {
    throw new AppError('Reason cannot exceed 500 characters.', 400)
  }

  if (!Array.isArray(body.teamIds) || body.teamIds.length === 0) {
    throw new AppError('Select the teams that should qualify from the tied group.', 400)
  }

  const teamIds = body.teamIds.map((teamId, index) => {
    if (!isValidObjectId(teamId)) {
      throw new AppError(`Invalid teamIds[${index}].`, 400)
    }
    return String(teamId)
  })

  if (new Set(teamIds).size !== teamIds.length) {
    throw new AppError('The same team cannot be selected twice for a qualification tie.', 400)
  }

  return { groupId, subGroupId, teamIds, reason }
}
