
export const LEAGUE_PAIR_LIMIT = Infinity

export const OFFICIAL_LEAGUE_TABLES = Object.freeze([
  { key: 'A', prefix: 'A', title: 'Group A Points Table' },
  { key: 'BA', prefix: 'BA', title: 'Group B - Sub-Group A Points Table' },
  { key: 'BB', prefix: 'BB', title: 'Group B - Sub-Group B Points Table' },
  { key: 'BC', prefix: 'BC', title: 'Group B - Sub-Group C Points Table' },
  { key: 'BD', prefix: 'BD', title: 'Group B - Sub-Group D Points Table' },
])

export function normalizeLeagueName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
}

export function isGroupAName(name) {
  const normalized = normalizeLeagueName(name)
  return normalized === 'group a' || normalized === 'a'
}

export function isGroupBName(name) {
  const normalized = normalizeLeagueName(name)
  return normalized === 'group b' || normalized === 'b'
}

export function officialSubGroupLetter(name) {
  const normalized = normalizeLeagueName(name)
  const match = normalized.match(
    /^(?:sub group |subgroup |group b sub group )?([abcd])$/
  )

  return match ? match[1].toUpperCase() : null
}

export function officialTeamIdPattern(prefix) {
  return new RegExp(`^${prefix}-([1-9]\\d*)$`)
}

/**
 * Generates the next unused official Team ID.
 * No pair limit is applied.
 *
 * Examples:
 * A-1, A-2, A-3 ... A-7, A-8 ...
 * BA-1, BA-2, BA-3 ...
 */
export function nextOfficialTeamId(prefix, issuedIds = []) {
  const pattern = officialTeamIdPattern(prefix)

  const issuedNumbers = issuedIds
    .map((id) => pattern.exec(String(id || '')))
    .filter(Boolean)
    .map((match) => Number(match[1]))

  const nextNumber =
    (issuedNumbers.length ? Math.max(...issuedNumbers) : 0) + 1

  return `${prefix}-${nextNumber}`
}

function groupIdOf(group) {
  return group?._id || group?.id || null
}

function findGroup(tournament, groupId) {
  if (!groupId) {
    return null
  }

  return (
    (tournament?.groups || []).find(
      (group) => String(groupIdOf(group)) === String(groupId)
    ) || null
  )
}

function findSubGroup(group, subGroupId) {
  if (!group || !subGroupId) {
    return null
  }

  return (
    (group.subGroups || []).find(
      (subGroup) => String(groupIdOf(subGroup)) === String(subGroupId)
    ) || null
  )
}

/**
 * Maps a stored group record to one official league table.
 * Group A and Group B Sub-Group A stay separate
 * because the parent group decides the prefix.
 */
export function officialLeagueSlot(tournament, assignment = {}) {
  const group = findGroup(tournament, assignment.groupId)

  if (!group) {
    return null
  }

  if (isGroupAName(group.name)) {
    if (group.hasSubGroups || assignment.subGroupId) {
      return null
    }

    return {
      ...OFFICIAL_LEAGUE_TABLES[0],
      groupId: String(groupIdOf(group)),
      subGroupId: null,
    }
  }

  if (!isGroupBName(group.name) || !assignment.subGroupId) {
    return null
  }

  const subGroup = findSubGroup(group, assignment.subGroupId)
  const letter = officialSubGroupLetter(subGroup?.name)

  const table = OFFICIAL_LEAGUE_TABLES.find(
    (item) => item.key === `B${letter}`
  )

  if (!table) {
    return null
  }

  return {
    ...table,
    groupId: String(groupIdOf(group)),
    subGroupId: String(groupIdOf(subGroup)),
  }
}

/**
 * Builds standings tables only from group and sub-group
 * records that already exist.
 */
export function officialLeagueSlots(tournament) {
  const slots = []

  for (const group of tournament?.groups || []) {
    if (isGroupAName(group.name)) {
      const slot = officialLeagueSlot(tournament, {
        groupId: groupIdOf(group),
      })

      if (slot) {
        slots.push({ ...slot, configured: true })
      }

      continue
    }

    if (!isGroupBName(group.name)) {
      continue
    }

    for (const subGroup of group.subGroups || []) {
      const slot = officialLeagueSlot(tournament, {
        groupId: groupIdOf(group),
        subGroupId: groupIdOf(subGroup),
      })

      if (slot) {
        slots.push({ ...slot, configured: true })
      }
    }
  }

  return slots
}

export function leagueSetupFromTournament(tournament) {
  const groups = tournament?.groups || []

  const groupB =
    groups.find((group) => isGroupBName(group.name)) || null

  return {
    groupCount: groups.length,

    groupB: groupB
      ? {
          id: String(groupIdOf(groupB)),
          name: groupB.name,
          subGroupCount: (groupB.subGroups || []).length,
        }
      : null,
  }
}

export function sameLeagueSlot(left, right) {
  return Boolean(
    left &&
      right &&
      left.key === right.key &&
      left.groupId &&
      left.groupId === right.groupId
  )
}
