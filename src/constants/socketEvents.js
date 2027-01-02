/**
 * Socket.IO event names reserved for future live scoring.
 * Step 02 defines the convention only. No room or scoring handlers are registered yet.
 *
 * Naming: <domain>:<action>
 */
export const SOCKET_EVENTS = Object.freeze({
  CONNECTION: 'connection',
  DISCONNECT: 'disconnect',
  MATCH_SUBSCRIBE: 'match:subscribe',
  MATCH_UNSUBSCRIBE: 'match:unsubscribe',
  MATCH_SCORE_UPDATED: 'match:scoreUpdated',
  MATCH_STATUS_UPDATED: 'match:statusUpdated',
  LIVE_SUBSCRIBE: 'live:subscribe',
  LIVE_UNSUBSCRIBE: 'live:unsubscribe',
  TOURNAMENT_UPDATED: 'tournament:updated',
})
