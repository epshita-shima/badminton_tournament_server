export function participantFromSource(match, outcome) {
  if (!match || match.status !== 'completed' || !match.winnerTeamId || !match.teamA || !match.teamB) {
    return null
  }

  const winnerId = String(match.winnerTeamId._id || match.winnerTeamId)
  const teamAId = String(match.teamA._id || match.teamA)
  const teamBId = String(match.teamB._id || match.teamB)
  if (winnerId !== teamAId && winnerId !== teamBId) {
    return null
  }

  if (outcome === 'winner') {
    return winnerId
  }
  if (outcome === 'loser') {
    return winnerId === teamAId ? teamBId : teamAId
  }
  return null
}

export function downstreamNeedsProtection(match) {
  return Boolean(match && (match.startedAt || ['live', 'completed'].includes(match.status)))
}

function sourceRef(side) {
  if (!side) return null
  if (side.type === 'source' || side.kind === 'winner' || side.kind === 'loser') {
    return {
      fixtureKey: side.fixtureKey,
      outcome: side.outcome || side.kind,
    }
  }
  return null
}

export function validateKnockoutFixtureGraph(fixtures = []) {
  const keys = new Set(fixtures.map((fixture) => fixture.fixtureKey))
  if (keys.size !== fixtures.length) {
    throw new Error('Duplicate knockout fixture keys are not allowed.')
  }

  const occupiedSides = new Set()
  const edges = []

  for (const fixture of fixtures) {
    for (const sideName of ['teamA', 'teamB']) {
      const source = sourceRef(fixture[sideName])
      if (!source) continue
      if (!source.fixtureKey || !keys.has(source.fixtureKey)) {
        throw new Error(`Invalid feeder relationship for ${fixture.fixtureKey}.`)
      }
      if (source.fixtureKey === fixture.fixtureKey) {
        throw new Error(`Circular progression is not allowed for ${fixture.fixtureKey}.`)
      }
      if (!['winner', 'loser'].includes(source.outcome)) {
        throw new Error(`Invalid feeder outcome for ${fixture.fixtureKey}.`)
      }
      const sideKey = `${fixture.fixtureKey}:${sideName}`
      if (occupiedSides.has(sideKey)) {
        throw new Error(`Duplicate progression relationship for ${fixture.fixtureKey}.`)
      }
      occupiedSides.add(sideKey)
      const feederKey = `${source.fixtureKey}:${source.outcome}`
      if (edges.some(([from, , outcome]) => `${from}:${outcome}` === feederKey)) {
        throw new Error(`Duplicate progression relationship from ${source.fixtureKey} ${source.outcome}.`)
      }
      edges.push([source.fixtureKey, fixture.fixtureKey, source.outcome])
    }

    for (const feed of fixture.feeds || []) {
      if (!keys.has(feed.fixtureKey)) {
        throw new Error(`Invalid feeder target ${feed.fixtureKey}.`)
      }
      const target = fixtures.find((item) => item.fixtureKey === feed.fixtureKey)
      const targetSide = sourceRef(target?.[feed.side])
      if (!targetSide || targetSide.fixtureKey !== fixture.fixtureKey || targetSide.outcome !== feed.outcome) {
        throw new Error(`Feeder ${fixture.fixtureKey} does not match ${feed.fixtureKey}.`)
      }
    }
  }

  const visiting = new Set()
  const visited = new Set()
  const adjacency = new Map(fixtures.map((fixture) => [fixture.fixtureKey, []]))
  for (const [from, to] of edges) {
    adjacency.get(from).push(to)
  }

  function walk(node) {
    if (visiting.has(node)) {
      throw new Error('Circular knockout progression is not allowed.')
    }
    if (visited.has(node)) return
    visiting.add(node)
    for (const next of adjacency.get(node) || []) {
      walk(next)
    }
    visiting.delete(node)
    visited.add(node)
  }

  for (const fixture of fixtures) {
    walk(fixture.fixtureKey)
  }

  return true
}

export function storedMatchToFixture(match) {
  function side(source) {
    if (!source) return null
    if (source.kind === 'seed') {
      return { type: 'seed', position: source.position, slotKey: source.slotKey }
    }
    if (source.kind === 'winner' || source.kind === 'loser') {
      return { type: 'source', fixtureKey: source.fixtureKey, outcome: source.kind }
    }
    return null
  }

  return {
    fixtureKey: match.fixtureKey,
    teamA: side(match.teamASource),
    teamB: side(match.teamBSource),
    feeds: [],
  }
}

export function validateStoredKnockoutMatches(matches = []) {
  const fixtures = (matches || [])
    .filter((match) => match?.fixtureKey)
    .map((match) => storedMatchToFixture(match))
  if (fixtures.length === 0) {
    return true
  }
  return validateKnockoutFixtureGraph(fixtures)
}
