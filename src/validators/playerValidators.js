import { AppError } from '../utils/AppError.js'

function optionalString(value, fieldName, maxLength) {
  if (value === undefined || value === null) {
    return ''
  }

  const text = String(value).trim()
  if (maxLength && text.length > maxLength) {
    throw new AppError(`${fieldName} cannot exceed ${maxLength} characters.`, 400)
  }

  return text
}

export function validatePlayerInput(payload = {}, { partial = false } = {}) {
  const input = {}

  if (!partial || payload.name !== undefined) {
    const name = String(payload.name || '').trim()
    if (!name) {
      throw new AppError('Player name is required.', 400)
    }
    if (name.length > 120) {
      throw new AppError('Player name cannot exceed 120 characters.', 400)
    }
    input.name = name
  }

  if (!partial || payload.employeeId !== undefined) {
    input.employeeId = optionalString(payload.employeeId, 'Employee ID', 40)
  }

  if (!partial || payload.phone !== undefined) {
    input.phone = optionalString(payload.phone, 'Phone number', 30)
  }

  if (!partial || payload.department !== undefined) {
    input.department = optionalString(payload.department, 'Department', 80)
  }

  if (!partial || payload.designation !== undefined) {
    input.designation = optionalString(payload.designation, 'Designation', 80)
  }

  if (!partial || payload.profileImage !== undefined) {
    input.profileImage = optionalString(payload.profileImage, 'Player photo', 500)
  }

  if (partial && Object.keys(input).length === 0) {
    throw new AppError('No valid player fields were provided.', 400)
  }

  return input
}
