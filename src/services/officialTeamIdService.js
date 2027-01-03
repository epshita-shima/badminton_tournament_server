
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import {
  nextOfficialTeamId,
  officialLeagueSlot,
} from '../constants/leagueStructure.js'
import { AppError } from '../utils/AppError.js'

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

export async function retireOfficialTeamId(
  tournamentId,
  officialTeamId,
  session,
) {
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
 * Assigns unlimited sequential official Team IDs for each league slot.
 * Existing and retired IDs are never reused.
 */
export async function assignOfficialTeamIds(
  tournament,
  assignments,
  { session } = {},
) {
  const teams = await Team.find({
    tournamentId: tournament._id,
  })
    .select(
      'groupId subGroupId registrationStatus officialTeamId previousOfficialTeamIds',
    )
    .session(session || null)
    .lean()

  const lockedTournament = await Tournament.findById(tournament._id)
    .select('retiredOfficialTeamIds groups')
    .session(session || null)
    .lean()

  const issued = issuedOfficialIds(
    teams,
    lockedTournament?.retiredOfficialTeamIds || [],
  )

  const assigned = []

  for (const assignment of assignments) {
    const slot = officialLeagueSlot(
      lockedTournament || tournament,
      assignment,
    )

    if (!slot) {
      assigned.push(null)
      continue
    }

    const officialTeamId = nextOfficialTeamId(
      slot.prefix,
      issued,
    )

    if (!officialTeamId) {
      throw new AppError(
        `Unable to generate an official Team ID for ${slot.title.replace(' Points Table', '')}.`,
        409,
      )
    }

    issued.push(officialTeamId)
    assigned.push(officialTeamId)
  }

  return assigned
}

export function officialIdChange(
  currentTeam,
  nextOfficialTeamId,
) {
  const currentId = currentTeam?.officialTeamId || null

  if (currentId === nextOfficialTeamId) {
    return {
      officialTeamId: currentId,
      retiredOfficialTeamId: null,
      previousOfficialTeamIds:
        currentTeam?.previousOfficialTeamIds || [],
    }
  }

  const previousOfficialTeamIds = [
    ...(currentTeam?.previousOfficialTeamIds || []),
  ]

  if (
    currentId &&
    !previousOfficialTeamIds.includes(currentId)
  ) {
    previousOfficialTeamIds.push(currentId)
  }

  return {
    officialTeamId: nextOfficialTeamId || null,
    retiredOfficialTeamId: currentId,
    previousOfficialTeamIds,
  }
}
