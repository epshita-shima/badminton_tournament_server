export function toPublicUser(user) {
  if (!user) {
    return null
  }

  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    employeeId: user.employeeId || null,
    profileImage: user.profileImage || null,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt || null,
    authorizedTournamentIds: (user.authorizedTournamentIds || []).map((id) => String(id)),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }
}
