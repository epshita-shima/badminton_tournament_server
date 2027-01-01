import { Player } from '../models/Player.js'

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildPlayerSearchFilter({ search, isActive, includePrivate = true } = {}) {
  const filter = {}

  if (typeof isActive === 'boolean') {
    filter.isActive = isActive
  }

  if (search && String(search).trim()) {
    const term = escapeRegex(String(search).trim())
    filter.$or = [
      { name: { $regex: term, $options: 'i' } },
      { department: { $regex: term, $options: 'i' } },
      ...(includePrivate
        ? [{ employeeId: { $regex: term, $options: 'i' } }, { phone: { $regex: term, $options: 'i' } }]
        : []),
    ]
  }

  return filter
}

export async function searchPlayers(criteria = {}) {
  return Player.find(buildPlayerSearchFilter(criteria)).sort({ name: 1 }).lean()
}
