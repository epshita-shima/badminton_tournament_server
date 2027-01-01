import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import {
  LEAGUE_PAIR_LIMIT,
  nextOfficialTeamId,
  officialLeagueSlot,
} from '../constants/leagueStructure.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'

function sessionOption(session) {
  return session ? { session } : {}
}

function issuedOfficialIds(teams, retiredIds = []) {
  const issued = new Set(retiredIds.filter(Boolean))
  for (const team of teams) {
    if (team.officialTeamId) {
      issued.add(team.officialTeamId)
    }
    for (const previous of team.previousOfficialTeamIds || []) {
      if (previous) {
        issued.add(previous)
      }
    }
  }
  return [...issued]
}

function slotTeams(teams, slot, excludeTeamId) {
  return teams.filter(
    (team) =>
      team.registrationStatus === TEAM_REGISTRATION_STATUSES.REGISTERED &&
      !idsAreEqual(team._id, excludeTeamId) &&
      idsAreEqual(team.groupId, slot.groupId) &&
      String(team.subGroupId || '') === String(slot.subGroupId || ''),
  )
}

export async function retireOfficialTeamId(tournamentId, officialTeamId, session) {
  if (!officialTeamId) {
    return
  }

  await Tournament.updateOne(
    { _id: tournamentId },
    { $addToSet: { retiredOfficialTeamIds: officialTeamId } },
    sessionOption(session),
  )
}

/**
 * Assigns the next unused official Team ID for each requested league slot.
 * Existing IDs are never reused, including IDs retired after a group move.
 */
export async function assignOfficialTeamIds(tournament, assignments, { excludeTeamId, session } = {}) {
  const teams = await Team.find({ tournamentId: tournament._id })
    .select('groupId subGroupId registrationStatus officialTeamId previousOfficialTeamIds')
    .session(session || null)
    .lean()
  const lockedTournament = await Tournament.findById(tournament._id)
    .select('retiredOfficialTeamIds groups')
    .session(session || null)
    .lean()
  const issued = issuedOfficialIds(teams, lockedTournament?.retiredOfficialTeamIds || [])
  const reservedBySlot = new Map()
  const assigned = []

  for (const assignment of assignments) {
    const slot = officialLeagueSlot(lockedTournament || tournament, assignment)
    if (!slot) {
      assigned.push(null)
      continue
    }

    const alreadyReserved = reservedBySlot.get(slot.key) || 0
    const occupied = slotTeams(teams, slot, excludeTeamId).length + alreadyReserved
    if (occupied >= LEAGUE_PAIR_LIMIT) {
      throw new AppError(`${slot.title.replace(' Points Table', '')} already has ${LEAGUE_PAIR_LIMIT} registered pairs.`, 409)
    }

    const officialTeamId = nextOfficialTeamId(slot.prefix, issued)
    if (!officialTeamId) {
      throw new AppError(
        `No unused official Team ID remains for ${slot.title.replace(' Points Table', '')}. Existing IDs are not reused.`,
        409,
      )
    }

    issued.push(officialTeamId)
    reservedBySlot.set(slot.key, alreadyReserved + 1)
    assigned.push(officialTeamId)
  }

  return assigned
}

export function officialIdChange(currentTeam, nextOfficialTeamId) {
  const currentId = currentTeam?.officialTeamId || null
  if (currentId === nextOfficialTeamId) {
    return { officialTeamId: currentId, retiredOfficialTeamId: null, previousOfficialTeamIds: currentTeam?.previousOfficialTeamIds || [] }
  }

  const previousOfficialTeamIds = [...(currentTeam?.previousOfficialTeamIds || [])]
  if (currentId && !previousOfficialTeamIds.includes(currentId)) {
    previousOfficialTeamIds.push(currentId)
  }

  return {
    officialTeamId: nextOfficialTeamId || null,
    retiredOfficialTeamId: currentId,
    previousOfficialTeamIds,
  }
}
