import { Player } from '../models/Player.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'

export function assertExactlyTwoDifferentPlayers(players) {
  if (!Array.isArray(players) || players.length !== 2) {
    throw new AppError('A team must contain exactly two players.', 400)
  }

  if (idsAreEqual(players[0], players[1])) {
    throw new AppError('A team must contain two different players.', 400)
  }
}

export function teamOccupiesRoster(registrationStatus = TEAM_REGISTRATION_STATUSES.REGISTERED) {
  return registrationStatus === TEAM_REGISTRATION_STATUSES.REGISTERED
}

export async function assertTeamRegistrationIntegrity({
  tournamentId,
  players,
  excludeTeamId,
  registrationStatus = TEAM_REGISTRATION_STATUSES.REGISTERED,
  session = null,
}) {
  assertValidObjectId(tournamentId, 'tournamentId')
  assertExactlyTwoDifferentPlayers(players)
  players.forEach((playerId, index) => assertValidObjectId(playerId, `players[${index}]`))

  const tournament = await Tournament.findById(tournamentId).session(session).lean()
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  const existingPlayers = await Player.find({ _id: { $in: players } }).session(session).lean()
  if (existingPlayers.length !== 2) {
    throw new AppError('Both players must exist in the Players collection.', 400)
  }

  if (!teamOccupiesRoster(registrationStatus)) {
    return
  }

  const overlappingTeamQuery = {
    tournamentId,
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
    players: { $in: players },
  }

  if (excludeTeamId) {
    overlappingTeamQuery._id = { $ne: excludeTeamId }
  }

  const overlappingTeam = await Team.findOne(overlappingTeamQuery).session(session).lean()
  if (overlappingTeam) {
    throw new AppError('A player cannot be registered in multiple teams in the same tournament.', 409)
  }
}
