import { TEAM_REGISTRATION_STATUS_VALUES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { isValidObjectId } from '../utils/objectId.js'
import { validatePlayerInput } from './playerValidators.js'

function requiredTeamName(value, fieldName) {
  const name = String(value || '').trim()
  if (!name) {
    throw new AppError(`${fieldName} is required.`, 400)
  }
  if (name.length > 120) {
    throw new AppError(`${fieldName} cannot exceed 120 characters.`, 400)
  }
  return name
}

export function validatePlayerSlot(slot, label) {
  if (!slot || typeof slot !== 'object') {
    throw new AppError(`${label} is required.`, 400)
  }

  if (slot.playerId) {
    if (!isValidObjectId(slot.playerId)) {
      throw new AppError(`${label} has an invalid player identifier.`, 400)
    }
    return { playerId: String(slot.playerId) }
  }

  return validatePlayerInput(slot)
}

const MAX_TEAMS_PER_SUBMISSION = 64

function teamLabel(index) {
  if (index < 26) {
    return `Team ${String.fromCharCode(65 + index)}`
  }
  return `Team ${index + 1}`
}

function normalizeTeamsPayload(payload = {}) {
  if (Array.isArray(payload.teams)) {
    return payload.teams
  }

  if (payload.teamA || payload.teamB) {
    return [payload.teamA, payload.teamB]
  }

  return null
}

export function validateRegisterPairInput(payload = {}) {
  if (!isValidObjectId(payload.tournamentId)) {
    throw new AppError('A valid tournament is required.', 400)
  }

  const teams = normalizeTeamsPayload(payload)
  if (!Array.isArray(teams) || teams.length < 2) {
    throw new AppError('At least two teams are required.', 400)
  }

  if (teams.length > MAX_TEAMS_PER_SUBMISSION) {
    throw new AppError(`A single submission cannot register more than ${MAX_TEAMS_PER_SUBMISSION} teams.`, 400)
  }

  const seenNames = new Set()

  const normalizedTeams = teams.map((team, index) => {
    const label = teamLabel(index)
    const players = team?.players

    if (!Array.isArray(players) || players.length !== 2) {
      throw new AppError(`${label} must contain exactly two players.`, 400)
    }

    const name = requiredTeamName(team?.name, `${label} name`)
    const nameKey = name.toLowerCase()
    if (seenNames.has(nameKey)) {
      throw new AppError('Team names must be unique within the tournament.', 400)
    }
    seenNames.add(nameKey)

    const normalizedPlayers = [
      validatePlayerSlot(players[0], `${label} Player 1`),
      validatePlayerSlot(players[1], `${label} Player 2`),
    ]

    return {
      name,
      players: normalizedPlayers,
      ...validateTeamLeader(team, label, normalizedPlayers),
    }
  })

  return {
    tournamentId: String(payload.tournamentId),
    teams: normalizedTeams,
  }
}

export function validateTeamLeader(team = {}, label = 'Team', players = team.players || []) {
  const hasIndex = team.leaderIndex !== undefined && team.leaderIndex !== null && team.leaderIndex !== ''
  const hasPlayerId = team.leaderPlayerId !== undefined && team.leaderPlayerId !== null && team.leaderPlayerId !== ''

  if (!hasIndex && !hasPlayerId) {
    throw new AppError(`${label} must have exactly one team leader.`, 400)
  }

  let leaderIndex
  if (hasIndex) {
    leaderIndex = Number(team.leaderIndex)
    if (leaderIndex !== 0 && leaderIndex !== 1) {
      throw new AppError(`${label} team leader must be one of the two registered players.`, 400)
    }
  }

  let leaderPlayerId
  if (hasPlayerId) {
    if (!isValidObjectId(team.leaderPlayerId)) {
      throw new AppError(`${label} has an invalid team leader identifier.`, 400)
    }
    leaderPlayerId = String(team.leaderPlayerId)
    const existingIds = (players || [])
      .filter((slot) => slot?.playerId)
      .map((slot) => String(slot.playerId))
    if (existingIds.length === 2 && !existingIds.includes(leaderPlayerId)) {
      throw new AppError(`${label} team leader must be one of the two registered players.`, 400)
    }
    if (leaderIndex !== undefined && players[leaderIndex]?.playerId && String(players[leaderIndex].playerId) !== leaderPlayerId) {
      throw new AppError(`${label} team leader must be one of the two registered players.`, 400)
    }
  }

  return {
    ...(leaderIndex !== undefined ? { leaderIndex } : {}),
    ...(leaderPlayerId ? { leaderPlayerId } : {}),
  }
}

export function validateUpdateTeamInput(payload = {}) {
  const updates = {}

  if (payload.name !== undefined) {
    updates.name = requiredTeamName(payload.name, 'Team name')
  }

  if (payload.players !== undefined) {
    if (!Array.isArray(payload.players) || payload.players.length !== 2) {
      throw new AppError('A team must contain exactly two players.', 400)
    }
    updates.players = payload.players.map((slot, index) => validatePlayerSlot(slot, `Player ${index + 1}`))
  }

  if (payload.registrationStatus !== undefined) {
    const status = String(payload.registrationStatus || '').trim()
    if (!TEAM_REGISTRATION_STATUS_VALUES.includes(status)) {
      throw new AppError('Invalid team registration status.', 400)
    }
    updates.registrationStatus = status
  }

  if (payload.leaderIndex !== undefined || payload.leaderPlayerId !== undefined) {
    Object.assign(updates, validateTeamLeader(payload, 'Team', payload.players || []))
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid team fields were provided.', 400)
  }

  return updates
}
