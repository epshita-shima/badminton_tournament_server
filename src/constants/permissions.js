import { USER_ROLES } from './roles.js'

export const PERMISSIONS = Object.freeze({
  USER_MANAGE: 'user:manage',
  USER_ASSIGN_SUPER_ADMIN: 'user:assign_super_admin',
  TOURNAMENT_MANAGE: 'tournament:manage',
  MATCH_VIEW: 'match:view',
  MATCH_SCORE: 'match:score',
  ADMIN_OPERATIONS: 'admin:operations',
})

export const ROLE_PERMISSIONS = Object.freeze({
  [USER_ROLES.SUPER_ADMIN]: Object.freeze([
    PERMISSIONS.USER_MANAGE,
    PERMISSIONS.USER_ASSIGN_SUPER_ADMIN,
    PERMISSIONS.TOURNAMENT_MANAGE,
    PERMISSIONS.MATCH_VIEW,
    PERMISSIONS.MATCH_SCORE,
    PERMISSIONS.ADMIN_OPERATIONS,
  ]),
  [USER_ROLES.TOURNAMENT_ADMIN]: Object.freeze([
    PERMISSIONS.USER_MANAGE,
    PERMISSIONS.TOURNAMENT_MANAGE,
    PERMISSIONS.MATCH_VIEW,
    PERMISSIONS.MATCH_SCORE,
  ]),
  [USER_ROLES.SCOREKEEPER]: Object.freeze([PERMISSIONS.MATCH_VIEW, PERMISSIONS.MATCH_SCORE]),
  [USER_ROLES.VIEWER]: Object.freeze([PERMISSIONS.MATCH_VIEW]),
})

export function roleHasPermission(role, permission) {
  return Boolean(ROLE_PERMISSIONS[role]?.includes(permission))
}
