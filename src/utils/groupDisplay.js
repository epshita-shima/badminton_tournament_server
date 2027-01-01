function findById(items, id) {
  return id ? (items || []).find((item) => String(item._id) === String(id)) : undefined
}

/**
 * Group ids of a team or match, with names when its tournament was loaded with `groups`.
 */
export function publicGroupFields(record, tournament) {
  const group = findById(tournament?.groups, record.groupId)
  return {
    groupId: record.groupId ? String(record.groupId) : null,
    groupName: group?.name || '',
    subGroupId: record.subGroupId ? String(record.subGroupId) : null,
    subGroupName: findById(group?.subGroups, record.subGroupId)?.name || '',
  }
}
