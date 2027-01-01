import { compareStandings } from './standingsCalculation.js'

export const QUALIFICATION_REVIEW_STATUSES = Object.freeze({
  QUALIFIED: 'qualified',
  NOT_QUALIFIED: 'not_qualified',
  TIE_REVIEW: 'tie_review',
  LEAGUE_INCOMPLETE: 'league_incomplete',
})

/** Current official defaults only. They are suggestions, not system limits. */
export function suggestedQualifyCount(slot) {
  if (!slot) return null
  if (slot.key === 'A' || slot.prefix === 'A') return 4
  if (String(slot.key || '').startsWith('B') || String(slot.prefix || '').startsWith('B')) return 2
  return null
}

export function findBoundaryTie(standings = [], qualifyCount) {
  const slots = Number(qualifyCount)
  if (!Number.isInteger(slots) || slots <= 0 || standings.length <= slots) {
    return null
  }

  const cutoff = standings[slots - 1]
  const next = standings[slots]
  if (!cutoff || !next || compareStandings(cutoff, next) !== 0) {
    return null
  }

  const firstIndex = standings.findIndex((row) => compareStandings(row, cutoff) === 0)
  const cluster = standings.filter((row) => compareStandings(row, cutoff) === 0)

  return {
    teamIds: cluster.map((row) => String(row.teamId)),
    firstIndex,
    slotsRemaining: slots - firstIndex,
  }
}

export function resolutionMatchesTie(resolution, tie) {
  if (!resolution || !tie) return false
  const selected = [...new Set((resolution.teamIds || []).map((id) => String(id)))]
  if (selected.length !== tie.slotsRemaining) return false
  const allowed = new Set(tie.teamIds)
  return selected.every((id) => allowed.has(id))
}

export function applyQualificationReview(standings = [], qualifyCount, resolution, { leagueComplete = true } = {}) {
  if (!leagueComplete) {
    return {
      tie: null,
      resolvedTie: null,
      standings: standings.map((row) => ({
        ...row,
        qualificationReviewStatus: QUALIFICATION_REVIEW_STATUSES.LEAGUE_INCOMPLETE,
      })),
      qualifiedTeamIds: [],
    }
  }

  const slots = Number(qualifyCount)
  const tie = Number.isInteger(slots) ? findBoundaryTie(standings, slots) : null
  const resolved = resolutionMatchesTie(resolution, tie)
  const qualifiedIds = new Set()
  const tieIds = new Set()

  if (Number.isInteger(slots) && slots > 0) {
    if (!tie) {
      standings.slice(0, Math.min(slots, standings.length)).forEach((row) => qualifiedIds.add(String(row.teamId)))
    } else if (resolved) {
      standings.slice(0, tie.firstIndex).forEach((row) => qualifiedIds.add(String(row.teamId)))
      resolution.teamIds.forEach((id) => qualifiedIds.add(String(id)))
    } else {
      standings.slice(0, tie.firstIndex).forEach((row) => qualifiedIds.add(String(row.teamId)))
      tie.teamIds.forEach((id) => tieIds.add(String(id)))
    }
  }

  return {
    tie: tie && !resolved ? tie : null,
    resolvedTie: tie && resolved ? { ...tie, selectedTeamIds: [...new Set(resolution.teamIds.map(String))] } : null,
    standings: standings.map((row) => {
      const teamId = String(row.teamId)
      let qualificationReviewStatus = QUALIFICATION_REVIEW_STATUSES.NOT_QUALIFIED
      if (tieIds.has(teamId)) {
        qualificationReviewStatus = QUALIFICATION_REVIEW_STATUSES.TIE_REVIEW
      } else if (qualifiedIds.has(teamId)) {
        qualificationReviewStatus = QUALIFICATION_REVIEW_STATUSES.QUALIFIED
      }
      return { ...row, qualificationReviewStatus }
    }),
    qualifiedTeamIds: [...qualifiedIds],
  }
}
