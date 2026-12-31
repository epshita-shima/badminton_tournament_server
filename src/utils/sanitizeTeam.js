import { toPublicPlayer } from './sanitizePlayer.js'

export function toPublicTeam(team) {
  if (!team) {
    return null
  }

  const tournament = team.tournamentId && typeof team.tournamentId === 'object' ? team.tournamentId : null
  const players = (team.players || []).map((player) =>
    player && typeof player === 'object' && player.name ? toPublicPlayer(player) : { id: String(player) },
  )

  return {
    id: String(team._id || team.id),
    name: team.name,
    shortName: team.shortName || '',
    tournamentId: String(tournament?._id || team.tournamentId),
    tournamentName: tournament?.name || '',
    tournamentStatus: tournament?.status || '',
    players,
    leaderPlayerId: team.leaderPlayerId ? String(team.leaderPlayerId._id || team.leaderPlayerId) : null,
    registrationStatus: team.registrationStatus,
    qualificationStatus: team.qualificationStatus || 'pending',
    createdBy: team.createdBy
      ? {
          id: String(team.createdBy._id || team.createdBy),
          name: team.createdBy.name || null,
        }
      : null,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
  }
}
