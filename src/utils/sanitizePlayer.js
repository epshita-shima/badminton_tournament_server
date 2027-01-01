export function toPublicPlayer(player, { registrations = [], includePrivate = false } = {}) {
  if (!player) {
    return null
  }

  const publicPlayer = {
    id: String(player._id || player.id),
    name: player.name,
    department: player.department || '',
    profileImage: player.profileImage || '',
    isActive: player.isActive !== false,
    registrations,
    createdAt: player.createdAt,
    updatedAt: player.updatedAt,
  }

  if (!includePrivate) {
    return publicPlayer
  }

  return {
    ...publicPlayer,
    employeeId: player.employeeId || '',
    phone: player.phone || '',
    designation: player.designation || '',
  }
}
