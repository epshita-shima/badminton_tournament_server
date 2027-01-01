import { compareStandings } from './standingsCalculation.js'

export {
  downstreamNeedsProtection,
  participantFromSource,
  validateKnockoutFixtureGraph,
  validateStoredKnockoutMatches,
} from './knockoutProgression.js'

export function selectGroupASeeds(slot) {
  if (!slot || slot.key !== 'A') {
    throw new Error('Group A is not configured for this tournament.')
  }
  if (!slot.leagueComplete) {
    throw new Error(slot.message || 'Group A league matches are not complete.')
  }
  if (slot.tie || !slot.ready) {
    throw new Error('Group A qualification is unresolved because of a tie.')
  }

  const qualified = (slot.standings || []).filter((row) => row.qualificationReviewStatus === 'qualified')
  if (qualified.length !== 4) {
    throw new Error('Group A knockout requires exactly four qualified teams.')
  }

  const seeds = [...qualified].sort((left, right) => {
    if (left.position !== right.position) {
      return left.position - right.position
    }
    return compareStandings(left, right)
  })

  for (let index = 1; index < seeds.length; index += 1) {
    if (compareStandings(seeds[index - 1], seeds[index]) === 0) {
      throw new Error('Group A qualification positions are not uniquely determined.')
    }
  }

  return seeds.map((row, index) => ({
    position: index + 1,
    teamId: String(row.teamId),
    officialTeamId: row.officialTeamId || null,
    pairName: row.pairName || '',
    tournamentPoints: row.tournamentPoints,
    extra: row.extra,
  }))
}

