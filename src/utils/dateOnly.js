import { AppError } from './AppError.js'

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseDateOnly(value, fieldName = 'date') {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))
  }

  const raw = String(value || '').trim()
  const match = raw.match(DATE_ONLY_PATTERN) || raw.match(/^(\d{4})-(\d{2})-(\d{2})T/)

  if (!match) {
    throw new AppError(`${fieldName} must be a valid date in YYYY-MM-DD format.`, 400)
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new AppError(`${fieldName} must be a valid calendar date.`, 400)
  }

  return date
}

export function formatDateOnly(value) {
  if (!value) {
    return null
  }

  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function compareDateOnly(left, right) {
  return parseDateOnly(left).getTime() - parseDateOnly(right).getTime()
}

/** Weekday of a stored calendar date, evaluated in Asia/Dhaka without shifting the date. */
export function weekdayInDhaka(value) {
  const dateOnly = formatDateOnly(value)
  if (!dateOnly) {
    return ''
  }

  const [year, month, day] = dateOnly.split('-').map(Number)
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    timeZone: 'Asia/Dhaka',
  }).format(new Date(Date.UTC(year, month - 1, day)))
}
