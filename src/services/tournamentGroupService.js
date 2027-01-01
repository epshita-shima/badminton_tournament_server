import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import {
  isGroupAName,
  isGroupBName,
  officialSubGroupLetter,
} from '../constants/leagueStructure.js'
import { TEAM_REGISTRATION_STATUSES, TOURNAMENT_READ_ONLY_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import {
  validateCreateGroupInput,
  validateGroupName,
  validateUpdateGroupInput,
} from '../validators/groupValidators.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canManageTournaments } from './permissionService.js'
import { assertCanWrite, assertWritable, canAccessTournament, loadTournament } from './tournamentService.js'
import { withSafeTransaction } from './transactionService.js'

const MAX_GROUPS = 50

function sessionOption(session) {
  return session ? { session } : {}
}

/**
 * Loads the tournament and makes other group changes in the same tournament wait or retry.
 * Must be the first operation of a transaction that relies on the groups staying as they are.
 */
export async function lockTournamentGroups(tournamentId, session) {
  const tournament = await Tournament.findOneAndUpdate(
    { _id: tournamentId },
    { $inc: { groupRevision: 1 } },
    { returnDocument: 'after', timestamps: false, ...sessionOption(session) },
  )
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  assertWritable(tournament)
  return tournament
}

// ---------- Group management ----------

function findGroup(tournament, groupId) {
  assertValidObjectId(groupId, 'groupId')
  const group = tournament.groups.id(groupId)
  if (!group) {
    throw new AppError('Group not found in this tournament.', 404)
  }
  return group
}

function findSubGroup(group, subGroupId) {
  assertValidObjectId(subGroupId, 'subGroupId')
  const subGroup = group.subGroups.id(subGroupId)
  if (!subGroup) {
    throw new AppError('Sub-group not found in this group.', 404)
  }
  return subGroup
}

function assertNameAvailable(items, name, message, currentId) {
  const key = name.toLowerCase()
  if (items.some((item) => item.name.toLowerCase() === key && !idsAreEqual(item._id, currentId))) {
    throw new AppError(message, 409)
  }
}

function assertRoomForAnother(items, label) {
  if (items.length >= MAX_GROUPS) {
    throw new AppError(`No more than ${MAX_GROUPS} ${label} are allowed.`, 400)
  }
}

function assertOfficialGroupShape(tournament, { name, hasSubGroups }, currentId) {
  if (isGroupAName(name)) {
    if (hasSubGroups) {
      throw new AppError('Group A does not use sub-groups.', 400)
    }
    const duplicate = tournament.groups.find((group) => isGroupAName(group.name) && !idsAreEqual(group._id, currentId))
    if (duplicate) {
      throw new AppError('This tournament already has Group A.', 409)
    }
  }

  if (isGroupBName(name)) {
    if (!hasSubGroups) {
      throw new AppError('Group B must use sub-groups A, B, C, and D.', 400)
    }
    const duplicate = tournament.groups.find((group) => isGroupBName(group.name) && !idsAreEqual(group._id, currentId))
    if (duplicate) {
      throw new AppError('This tournament already has Group B.', 409)
    }
  }
}

function assertOfficialSubGroupName(group, name) {
  if (!isGroupBName(group.name)) {
    return
  }
  if (!officialSubGroupLetter(name)) {
    throw new AppError('Group B sub-groups must be A, B, C, or D.', 400)
  }
}

async function assertNotInUse(filter, name, session) {
  const team = await Team.findOne(filter).select('_id').session(session || null).lean()
  if (team) {
    throw new AppError(`${name} cannot be deleted because teams are assigned to it. Move those teams first.`, 409)
  }
  const match = await Match.findOne(filter).select('_id').session(session || null).lean()
  if (match) {
    throw new AppError(`${name} cannot be deleted because matches are linked to it.`, 409)
  }
}

async function assertCanChangeSubGroupUse(tournament, group, hasSubGroups, session) {
  if (!hasSubGroups && group.subGroups.length > 0) {
    throw new AppError(`Remove the sub-groups of ${group.name} before turning sub-groups off.`, 409)
  }
  if (hasSubGroups) {
    const team = await Team.findOne({ tournamentId: tournament._id, groupId: group._id })
      .select('_id')
      .session(session || null)
      .lean()
    if (team) {
      throw new AppError(`Move the teams out of ${group.name} before turning sub-groups on.`, 409)
    }
  }
}

export async function getTournamentGroups(actor, tournamentId) {
  const tournament = await loadTournament(tournamentId)
  if (!canAccessTournament(actor, tournament)) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  const teams = await Team.find({
    tournamentId: tournament._id,
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
  })
    .select('groupId subGroupId')
    .lean()

  return {
    groups: tournament.groups.map((group) => ({
      id: String(group._id),
      name: group.name,
      hasSubGroups: group.hasSubGroups,
      teamCount: teams.filter((team) => idsAreEqual(team.groupId, group._id)).length,
      subGroups: group.subGroups.map((subGroup) => ({
        id: String(subGroup._id),
        name: subGroup.name,
        teamCount: teams.filter((team) => idsAreEqual(team.subGroupId, subGroup._id)).length,
      })),
    })),
    ungroupedTeamCount: teams.filter((team) => !team.groupId).length,
    permissions: {
      canManage:
        canManageTournaments(actor) &&
        canAccessTournament(actor, tournament, { write: true }) &&
        !TOURNAMENT_READ_ONLY_STATUSES.includes(tournament.status),
    },
  }
}

async function changeGroups(actor, tournamentId, change) {
  assertCanWrite(actor, await loadTournament(tournamentId))

  await withSafeTransaction(async (session) => {
    const tournament = await lockTournamentGroups(tournamentId, session)
    await change(tournament, session)
    await tournament.save(sessionOption(session))
  })

  return getTournamentGroups(actor, tournamentId)
}

const DUPLICATE_GROUP_MESSAGE = 'A group with this name already exists in this tournament.'
const DUPLICATE_SUB_GROUP_MESSAGE = 'A sub-group with this name already exists in this group.'

export async function createGroup(actor, tournamentId, payload) {
  return changeGroups(actor, tournamentId, (tournament) => {
    const input = validateCreateGroupInput(payload)
    assertRoomForAnother(tournament.groups, 'groups')
    assertNameAvailable(tournament.groups, input.name, DUPLICATE_GROUP_MESSAGE)
    assertOfficialGroupShape(tournament, input)
    tournament.groups.push(input)
  })
}

export async function updateGroup(actor, tournamentId, groupId, payload) {
  return changeGroups(actor, tournamentId, async (tournament, session) => {
    const updates = validateUpdateGroupInput(payload)
    const group = findGroup(tournament, groupId)
    if (updates.name) {
      assertNameAvailable(tournament.groups, updates.name, DUPLICATE_GROUP_MESSAGE, group._id)
    }
    assertOfficialGroupShape(
      tournament,
      {
        name: updates.name || group.name,
        hasSubGroups: updates.hasSubGroups === undefined ? group.hasSubGroups : updates.hasSubGroups,
      },
      group._id,
    )
    if (updates.hasSubGroups !== undefined && updates.hasSubGroups !== group.hasSubGroups) {
      await assertCanChangeSubGroupUse(tournament, group, updates.hasSubGroups, session)
    }
    group.set(updates)
  })
}

export async function deleteGroup(actor, tournamentId, groupId) {
  return changeGroups(actor, tournamentId, async (tournament, session) => {
    const group = findGroup(tournament, groupId)
    await assertNotInUse({ tournamentId: tournament._id, groupId: group._id }, group.name, session)
    tournament.groups.pull(group._id)
  })
}

export async function createSubGroup(actor, tournamentId, groupId, payload) {
  return changeGroups(actor, tournamentId, (tournament) => {
    const name = validateGroupName(payload?.name, 'Sub-group name')
    const group = findGroup(tournament, groupId)
    if (!group.hasSubGroups) {
      throw new AppError(`Turn on sub-groups for ${group.name} before adding one.`, 409)
    }
    assertRoomForAnother(group.subGroups, 'sub-groups')
    assertNameAvailable(group.subGroups, name, DUPLICATE_SUB_GROUP_MESSAGE)
    assertOfficialSubGroupName(group, name)
    group.subGroups.push({ name })
  })
}

export async function updateSubGroup(actor, tournamentId, groupId, subGroupId, payload) {
  return changeGroups(actor, tournamentId, (tournament) => {
    const name = validateGroupName(payload?.name, 'Sub-group name')
    const group = findGroup(tournament, groupId)
    const subGroup = findSubGroup(group, subGroupId)
    assertNameAvailable(group.subGroups, name, DUPLICATE_SUB_GROUP_MESSAGE, subGroup._id)
    assertOfficialSubGroupName(group, name)
    subGroup.name = name
  })
}

export async function deleteSubGroup(actor, tournamentId, groupId, subGroupId) {
  return changeGroups(actor, tournamentId, async (tournament, session) => {
    const group = findGroup(tournament, groupId)
    const subGroup = findSubGroup(group, subGroupId)
    await assertNotInUse({ tournamentId: tournament._id, subGroupId: subGroup._id }, subGroup.name, session)
    group.subGroups.pull(subGroup._id)
  })
}

// ---------- Assigning teams and matches ----------

function resolveAssignment(tournament, { groupId, subGroupId }, { requireSubGroup }) {
  if (!groupId) {
    if (subGroupId) {
      throw new AppError('Select a group before selecting a sub-group.', 400)
    }
    return { groupId: null, subGroupId: null }
  }

  // Groups live on the tournament, so another tournament's group can never be found here.
  const group = tournament.groups.id(groupId)
  if (!group) {
    throw new AppError('The selected group does not belong to this tournament.', 400)
  }

  if (!subGroupId) {
    if (group.hasSubGroups && requireSubGroup) {
      throw new AppError(
        group.subGroups.length
          ? `Select a sub-group for ${group.name}.`
          : `Add a sub-group to ${group.name} before assigning teams to it.`,
        400,
      )
    }
    return { groupId: group._id, subGroupId: null }
  }

  if (!group.hasSubGroups) {
    throw new AppError(`${group.name} does not use sub-groups.`, 400)
  }
  const subGroup = group.subGroups.id(subGroupId)
  if (!subGroup) {
    throw new AppError(`The selected sub-group does not belong to ${group.name}.`, 400)
  }
  return { groupId: group._id, subGroupId: subGroup._id }
}

export function resolveTeamGroup(tournament, assignment) {
  return resolveAssignment(tournament, assignment, { requireSubGroup: true })
}

/** A team keeps its group while matches linked to that group still include the team. */
export async function resolveTeamGroupChange(tournament, { teamId, current, assignment }, session) {
  const next = resolveTeamGroup(tournament, assignment)
  const sameGroup = String(current.groupId || '') === String(next.groupId || '')
  const sameSubGroup = String(current.subGroupId || '') === String(next.subGroupId || '')

  if (current.groupId && !(sameGroup && sameSubGroup)) {
    const linkedMatch = await Match.findOne({
      tournamentId: tournament._id,
      ...(sameGroup ? { subGroupId: current.subGroupId } : { groupId: current.groupId }),
      $or: [{ teamA: teamId }, { teamB: teamId }],
    })
      .select('_id')
      .session(session || null)
      .lean()
    if (linkedMatch) {
      throw new AppError('This team cannot change group because it has matches linked to its current group.', 409)
    }
  }
  return next
}

/** The sub-group stays optional for matches, because one group can play across its sub-groups. */
export async function resolveMatchGroup(tournament, { teamA, teamB, assignment }, session) {
  const next = resolveAssignment(tournament, assignment, { requireSubGroup: false })
  if (!next.groupId) {
    return next
  }

  const teams = await Team.find({ _id: { $in: [teamA, teamB] } })
    .select('groupId subGroupId')
    .session(session || null)
    .lean()
  const bothBelong = teams.every(
    (team) =>
      idsAreEqual(team.groupId, next.groupId) && (!next.subGroupId || idsAreEqual(team.subGroupId, next.subGroupId)),
  )
  if (!bothBelong) {
    throw new AppError('Both teams must be assigned to the group selected for this match.', 400)
  }
  return next
}

/** Saves a team or match together with its group, using groups that cannot change meanwhile. */
export async function saveWithGroup(document, resolveGroup) {
  const changedPaths = document.directModifiedPaths()

  await withSafeTransaction(async (session) => {
    const tournament = await lockTournamentGroups(document.tournamentId, session)
    const resolved = await resolveGroup(tournament, session)
    document.set(resolved)
    const trackedPaths = ['groupId', 'subGroupId']
    if (resolved && Object.prototype.hasOwnProperty.call(resolved, 'officialTeamId')) {
      trackedPaths.push('officialTeamId', 'previousOfficialTeamIds')
    }
    // A retried transaction must write every change again, even after an earlier save().
    for (const path of new Set([...changedPaths, ...trackedPaths])) {
      document.markModified(path)
    }
    await document.save(sessionOption(session))
  })
}
