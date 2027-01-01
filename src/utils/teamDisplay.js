const PLAYER_UNAVAILABLE = 'Player unavailable'
export const PLAYERS_UNAVAILABLE = 'Players unavailable'

function playerName(player) {
  return typeof player?.name === 'string' ? player.name.trim() : ''
}

/**
 * Names a team by its two registered players, in registration order.
 * Expects `team.players` to be populated.
 */
export function pairDisplayName(team) {
  const players = Array.isArray(team?.players) ? team.players : []
  const names = [playerName(players[0]), playerName(players[1])]
  if (!names.some(Boolean)) {
    return PLAYERS_UNAVAILABLE
  }
  return names.map((name) => name || PLAYER_UNAVAILABLE).join(' & ')
}

/** Pair identity, prefixed with the official Team ID when one has been issued. */
export function pairIdentityLabel(team) {
  const pairName = pairDisplayName(team)
  const officialTeamId = typeof team?.officialTeamId === 'string' ? team.officialTeamId.trim() : ''
  return officialTeamId ? `${officialTeamId} — ${pairName}` : pairName
}

/** Populate options that load only what a team reference needs to be displayed. */
export function teamPairPopulate(path) {
  return { path, select: 'name players officialTeamId', populate: { path: 'players', select: 'name' } }
}
