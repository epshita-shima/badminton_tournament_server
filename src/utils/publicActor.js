import { USER_ROLES } from '../constants/roles.js'

export const PUBLIC_VIEWER = Object.freeze({
  role: USER_ROLES.VIEWER,
  isActive: true,
  isPublic: true,
  authorizedTournamentIds: [],
})
