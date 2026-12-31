export function toPublicDirectoryPlayer(player, extras = {}) {
  if (!player) {
    return null
  }

  return {
    id: String(player._id || player.id),
    publicId: String(player._id || player.id),
    name: player.name || '',
    department: player.department || '',
    profileImage: player.profileImage || '',
    isActive: player.isActive !== false,
    currentTeam: extras.currentTeam || null,
    tournaments: extras.tournaments || [],
    totalPoints: extras.totalPoints || 0,
    matchesPlayed: extras.matchesPlayed || 0,
  }
}

export function toPublicPlayerProfile(player, extras = {}) {
  return {
    ...toPublicDirectoryPlayer(player, extras),
    isLeader: Boolean(extras.isLeader),
    statistics: extras.statistics || {
      totalPoints: 0,
      matchesPlayed: 0,
      matchesWon: 0,
      matchesLost: 0,
      winPercentage: null,
      tournamentCount: 0,
    },
    matchHistory: extras.matchHistory || [],
    tournamentHistory: extras.tournamentHistory || [],
  }
}
