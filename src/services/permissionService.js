import { USER_ROLES } from '../constants/roles.js'
import { PERMISSIONS, roleHasPermission } from '../constants/permissions.js'
import { idsAreEqual } from '../utils/objectId.js'

export function isAdministrator(user) {
  return user?.role === USER_ROLES.SUPER_ADMIN || user?.role === USER_ROLES.TOURNAMENT_ADMIN
}

export function canManageUsers(user) {
  return roleHasPermission(user?.role, PERMISSIONS.USER_MANAGE)
}

export function canManageTournamentAccess(user) {
  return user?.role === USER_ROLES.SUPER_ADMIN
}

export function canViewStaffPlayerDetails(user) {
  return isAdministrator(user)
}

export function isScorekeeperAssignedToMatch(user, match) {
  if (!user || !match?.assignedScorekeeperId) {
    return false
  }

  const assignedId = match.assignedScorekeeperId._id || match.assignedScorekeeperId
  return idsAreEqual(assignedId, user._id || user.id)
}

export function canAssignRole(actor, nextRole, currentRole = undefined) {
  if (!actor || !nextRole) {
    return false
  }

  if (actor.role === USER_ROLES.SUPER_ADMIN) {
    return true
  }

  if (actor.role !== USER_ROLES.TOURNAMENT_ADMIN) {
    return false
  }

  if (nextRole === USER_ROLES.SUPER_ADMIN || currentRole === USER_ROLES.SUPER_ADMIN) {
    return false
  }

  return true
}

export function isAuthorizedForTournament(user, tournamentId) {
  if (!user) {
    return false
  }

  if (user.role === USER_ROLES.SUPER_ADMIN) {
    return true
  }

  if (user.role !== USER_ROLES.TOURNAMENT_ADMIN) {
    return false
  }

  const authorizedIds = user.authorizedTournamentIds || []
  return authorizedIds.some((id) => idsAreEqual(id, tournamentId))
}

export function canManageTournaments(user) {
  return roleHasPermission(user?.role, PERMISSIONS.TOURNAMENT_MANAGE)
}

export function canReadTournaments(user) {
  return Boolean(user?.isActive) && Boolean(user?.role)
}

export function canAccessMatch(user, match, { write = false } = {}) {
  if (!user || !match || !user.isActive) {
    return false
  }

  if (user.role === USER_ROLES.SUPER_ADMIN) {
    return true
  }

  if (user.role === USER_ROLES.TOURNAMENT_ADMIN) {
    return isAuthorizedForTournament(user, match.tournamentId)
  }

  if (user.role === USER_ROLES.SCOREKEEPER) {
    return write ? isScorekeeperAssignedToMatch(user, match) : true
  }

  if (user.role === USER_ROLES.VIEWER) {
    return !write
  }

  return false
}

export function canWriteApplicationData(user) {
  return Boolean(user?.isActive) && user.role !== USER_ROLES.VIEWER
}
