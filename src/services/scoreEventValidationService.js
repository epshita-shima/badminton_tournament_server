import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Player } from '../models/Player.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Team } from '../models/Team.js'
import { SCORE_EVENT_TYPES } from '../constants/scoring.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { assertReversalAgainstHistory } from './scoreAuditService.js'

export async function assertScoreEventIntegrity({
  tournamentId,
  matchId,
  gameId,
  teamId,
  playerId,
  eventType,
}) {
  assertValidObjectId(tournamentId, 'tournamentId')
  assertValidObjectId(matchId, 'matchId')
  assertValidObjectId(gameId, 'gameId')
  assertValidObjectId(teamId, 'teamId')
  assertValidObjectId(playerId, 'playerId')

  const [match, game, team, player] = await Promise.all([
    Match.findById(matchId).lean(),
    Game.findById(gameId).lean(),
    Team.findById(teamId).lean(),
    Player.findById(playerId).lean(),
  ])

  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  if (!game) {
    throw new AppError('Game not found.', 404)
  }

  if (!team) {
    throw new AppError('Team not found.', 404)
  }

  if (!player) {
    throw new AppError('Player not found.', 404)
  }

  if (!idsAreEqual(match.tournamentId, tournamentId)) {
    throw new AppError('Score event tournament must match the match tournament.', 400)
  }

  if (!idsAreEqual(game.matchId, matchId)) {
    throw new AppError('Game must belong to the specified match.', 400)
  }

  if (!idsAreEqual(match.teamA, teamId) && !idsAreEqual(match.teamB, teamId)) {
    throw new AppError('The selected team must be one of the two teams in the match.', 400)
  }

  if (!idsAreEqual(team.tournamentId, match.tournamentId)) {
    throw new AppError('The scoring team must belong to the same tournament as the match.', 400)
  }

  const playerBelongsToTeam = team.players.some((teamPlayerId) => idsAreEqual(teamPlayerId, playerId))
  if (!playerBelongsToTeam) {
    throw new AppError('The selected player must belong to the team receiving the point.', 400)
  }

  if (eventType === SCORE_EVENT_TYPES.POINT) {
    return {
      pointsAwardedToTeam: 1,
      pointsAwardedToPlayer: 1,
    }
  }

  if (eventType === SCORE_EVENT_TYPES.CORRECTION) {
    return {
      pointsAwardedToTeam: 1,
      pointsAwardedToPlayer: 1,
    }
  }

  return {
    pointsAwardedToTeam: 0,
    pointsAwardedToPlayer: 0,
  }
}

export async function assertScoreEventReversal({
  matchId,
  gameId,
  eventType,
  relatedEventId,
}) {
  assertValidObjectId(matchId, 'matchId')
  assertValidObjectId(gameId, 'gameId')
  assertValidObjectId(relatedEventId, 'relatedEventId')

  const events = await ScoreEvent.find({ matchId, gameId }).lean()
  assertReversalAgainstHistory({
    events,
    eventType,
    relatedEventId,
    matchId,
    gameId,
  })
}
