export function toPublicPlayer(player, { registrations = [] } = {}) {
  if (!player) {
    return null
  }

  return {
    id: String(player._id || player.id),
    name: player.name,
    employeeId: player.employeeId || '',
    phone: player.phone || '',
    department: player.department || '',
    designation: player.designation || '',
    profileImage: player.profileImage || '',
    isActive: player.isActive !== false,
    registrations,
    createdAt: player.createdAt,
    updatedAt: player.updatedAt,
  }
}
