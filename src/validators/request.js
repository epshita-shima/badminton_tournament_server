import { AppError } from '../utils/AppError.js'

export function requireFields(payload, fieldNames) {
  const missing = fieldNames.filter((fieldName) => {
    const value = payload?.[fieldName]
    return value === undefined || value === null || value === ''
  })

  if (missing.length > 0) {
    throw new AppError(`Missing required fields: ${missing.join(', ')}`, 400)
  }
}
