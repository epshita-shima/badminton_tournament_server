import { AppError } from './AppError.js'

export const MATCH_NUMBER_REQUIRED_MESSAGE = 'Match Number is required.'
export const MATCH_NUMBER_INVALID_MESSAGE = 'Match Number may contain letters, numbers, spaces, and hyphens only.'
export const MATCH_NUMBER_DUPLICATE_MESSAGE = 'A match with this Match Number already exists in this tournament.'
const MATCH_NUMBER_MAX_LENGTH = 40
const MATCH_NUMBER_ALLOWED = /^[A-Za-z0-9 -]+$/

export function storedMatchNumberKey(value) {
  if (value === undefined || value === null) {
    return ''
  }
  return String(value).trim()
}

export function displayMatchNumber(value) {
  return storedMatchNumberKey(value)
}

export function numericMatchNumberValue(value) {
  const key = storedMatchNumberKey(value)
  if (!/^\d+$/.test(key)) {
    return 0
  }
  const numeric = Number(key)
  return Number.isSafeInteger(numeric) ? numeric : 0
}

export function nextNumericMatchNumber(tournament, matches = []) {
  const start = tournament?.matchNumberStart || 1
  const latest = matches.reduce((highest, match) => Math.max(highest, numericMatchNumberValue(match?.matchNumber)), 0)
  const used = new Set(matches.map((match) => storedMatchNumberKey(match?.matchNumber)))
  let next = Math.max(start, latest + 1)
  while (used.has(String(next))) {
    next += 1
  }
  return next
}

export function validateRequiredMatchNumber(value) {
  if (value === undefined || value === null) {
    throw new AppError(MATCH_NUMBER_REQUIRED_MESSAGE, 400)
  }

  const matchNumber = String(value).trim()
  if (!matchNumber) {
    throw new AppError(MATCH_NUMBER_REQUIRED_MESSAGE, 400)
  }
  if (matchNumber.length > MATCH_NUMBER_MAX_LENGTH) {
    throw new AppError(`Match Number cannot exceed ${MATCH_NUMBER_MAX_LENGTH} characters.`, 400)
  }
  if (!MATCH_NUMBER_ALLOWED.test(matchNumber)) {
    throw new AppError(MATCH_NUMBER_INVALID_MESSAGE, 400)
  }
  return matchNumber
}

export function matchNumberSearchValues(search) {
  const token = storedMatchNumberKey(search).replace(/^MNR-/i, '')
  if (!token || !MATCH_NUMBER_ALLOWED.test(token)) {
    return null
  }

  const values = [token]
  if (/^\d+$/.test(token)) {
    const numeric = Number(token)
    if (Number.isSafeInteger(numeric) && numeric > 0 && !values.includes(numeric)) {
      values.push(numeric)
    }
  }
  return values
}
