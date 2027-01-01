import { compareStandings } from './standingsCalculation.js'
import { GROUP_B_QF_SLOT_KEYS } from '../constants/groupBKnockout.js'

function slotLetter(slotKey) {
  return String(slotKey || '').replace(/^B/, '')
}

export function selectGroupBSeeds(review) {
  const configured = (review?.slots || []).filter((slot) => String(slot.key || '').startsWith('B'))
  if (configured.length === 0) {
    throw new Error('Group B is not configured for this tournament.')
  }

  const missing = GROUP_B_QF_SLOT_KEYS.filter((key) => !configured.some((slot) => slot.key === key))
  if (missing.length > 0) {
    throw new Error('The official Group B quarter-final structure needs the configured Sub-Groups A, B, C and D.')
  }

  const seeds = []
  for (const slotKey of GROUP_B_QF_SLOT_KEYS) {
    const slot = configured.find((item) => item.key === slotKey)
    if (!slot.leagueComplete) {
      throw new Error(slot.message || `${slot.groupTitle || slotKey} league matches are not complete.`)
    }
    if (slot.tie || !slot.ready) {
      throw new Error(`${slot.groupTitle || slotKey} qualification is unresolved because of a tie.`)
    }
    if (Number(slot.qualifyCount) !== 2) {
      throw new Error(`${slot.groupTitle || slotKey} must qualify exactly two teams for the Group B knockout.`)
    }

    const qualified = (slot.standings || [])
      .filter((row) => row.qualificationReviewStatus === 'qualified')
      .sort((left, right) => {
        if (left.position !== right.position) {
          return left.position - right.position
        }
        return compareStandings(left, right)
      })

    if (qualified.length !== 2) {
      throw new Error(`${slot.groupTitle || slotKey} knockout requires exactly two qualified teams.`)
    }
    if (compareStandings(qualified[0], qualified[1]) === 0) {
      throw new Error(`${slot.groupTitle || slotKey} qualification positions are not uniquely determined.`)
    }

    qualified.forEach((row, index) => {
      seeds.push({
        slotKey,
        subGroup: slotLetter(slotKey),
        position: index + 1,
        teamId: String(row.teamId),
        officialTeamId: row.officialTeamId || null,
        pairName: row.pairName || '',
        tournamentPoints: row.tournamentPoints,
        extra: row.extra,
        groupId: slot.groupId,
        subGroupId: slot.subGroupId,
      })
    })
  }

  if (seeds.length !== 8) {
    throw new Error('Group B knockout requires eight qualified teams.')
  }

  const uniqueTeams = new Set(seeds.map((seed) => seed.teamId))
  if (uniqueTeams.size !== 8) {
    throw new Error('Group B qualification produced a duplicate team.')
  }

  return seeds
}
