export function competitionKey(match) {
  if (match?.bracketKey === 'group-a') return 'group-a'
  if (match?.bracketKey === 'group-b') return 'group-b'
  if (match?.stage === 'knockout') return 'knockout'
  return 'league'
}

export function competitionLabel(match) {
  const key = competitionKey(match)
  if (key === 'group-a') return 'Group A Knockout'
  if (key === 'group-b') return 'Group B Knockout'
  if (key === 'knockout') return 'Knockout'
  return 'League'
}

function mergeCompetitionClause(filter, clause) {
  if (clause.$or) {
    if (filter.$or) {
      filter.$and = [...(filter.$and || []), { $or: filter.$or }, { $or: clause.$or }]
      delete filter.$or
      return
    }
    if (filter.$and) {
      filter.$and = [...filter.$and, { $or: clause.$or }]
      return
    }
  }
  Object.assign(filter, clause)
}

export function applyCompetitionFilter(filter, competition) {
  if (!competition) return
  if (competition === 'league') {
    mergeCompetitionClause(filter, {
      $or: [{ stage: 'league' }, { stage: { $exists: false } }, { stage: null }, { stage: '' }],
    })
    return
  }
  if (competition === 'knockout') {
    filter.stage = 'knockout'
    return
  }
  if (competition === 'group-a' || competition === 'group-b') {
    filter.bracketKey = competition
    return
  }
  throw new Error('Competition must be league, knockout, group-a, or group-b.')
}
