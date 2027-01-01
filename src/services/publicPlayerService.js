import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Player } from '../models/Player.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Team } from '../models/Team.js'
import { MATCH_STATUSES, TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { formatDateOnly } from '../utils/dateOnly.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { pairDisplayName, teamPairPopulate } from '../utils/teamDisplay.js'
import { toPublicDirectoryPlayer, toPublicPlayerProfile } from '../utils/sanitizePublicPlayer.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { deriveScoreboard } from './scoreAuditService.js'

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function uniqueIds(values) {
  return [...new Set(values.map((value) => String(value)))]
}

function teamTournament(team) {
  const tournament = team.tournamentId && typeof team.tournamentId === 'object' ? team.tournamentId : null
  return {
    id: String(tournament?._id || team.tournamentId),
    name: tournament?.name || '',
  }
}

function currentTeamFrom(teams) {
  const sorted = [...teams].sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0))
  const team = sorted[0]
  if (!team) {
    return null
  }

  const tournament = teamTournament(team)
  return {
    id: String(team._id),
    name: team.name,
    tournamentId: tournament.id,
    tournamentName: tournament.name,
    isLeader: false,
    leaderPlayerId: team.leaderPlayerId ? String(team.leaderPlayerId) : null,
  }
}

async function loadRegisteredTeams(filter = {}) {
  return Team.find({
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
    ...filter,
  })
    .populate('tournamentId', 'name status')
    .lean()
}

async function loadMatchesAndEvents(teamIds) {
  if (!teamIds.length) {
    return { matches: [], eventsByMatch: new Map(), gamesByMatch: new Map() }
  }

  const matches = await Match.find({
    $or: [{ teamA: { $in: teamIds } }, { teamB: { $in: teamIds } }],
  })
    .populate('tournamentId', 'name')
    .populate(teamPairPopulate('teamA'))
    .populate(teamPairPopulate('teamB'))
    .sort({ matchDate: -1, matchNumber: -1 })
    .lean()

  const matchIds = matches.map((match) => match._id)
  const [events, games] = matchIds.length
    ? await Promise.all([
        ScoreEvent.find({ matchId: { $in: matchIds } }).lean(),
        Game.find({ matchId: { $in: matchIds } }).sort({ gameNumber: 1 }).lean(),
      ])
    : [[], []]

  const eventsByMatch = new Map()
  events.forEach((event) => {
    const key = String(event.matchId)
    if (!eventsByMatch.has(key)) {
      eventsByMatch.set(key, [])
    }
    eventsByMatch.get(key).push(event)
  })

  const gamesByMatch = new Map()
  games.forEach((game) => {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  })

  return { matches, eventsByMatch, gamesByMatch }
}

function playerTeamIds(teams, playerId) {
  return teams
    .filter((team) => (team.players || []).some((id) => String(id) === String(playerId)))
    .map((team) => String(team._id))
}

function matchInvolvesTeam(match, teamIds) {
  const teamAId = String(match.teamA?._id || match.teamA)
  const teamBId = String(match.teamB?._id || match.teamB)
  return teamIds.includes(teamAId) || teamIds.includes(teamBId)
}

function playerMatchSide(match, teamIds) {
  const teamAId = String(match.teamA?._id || match.teamA)
  return teamIds.includes(teamAId) ? 'A' : 'B'
}

function completedResult(match, teamIds) {
  if (match.status !== MATCH_STATUSES.COMPLETED || !match.winnerTeamId) {
    return null
  }

  return teamIds.includes(String(match.winnerTeamId._id || match.winnerTeamId)) ? 'Win' : 'Loss'
}

function summarizePlayer(playerId, teams, matches, eventsByMatch, gamesByMatch = new Map()) {
  const teamIds = playerTeamIds(teams, playerId)
  const playerTeams = teams.filter((team) => teamIds.includes(String(team._id)))
  const currentTeam = currentTeamFrom(playerTeams)
  if (currentTeam) {
    currentTeam.isLeader = currentTeam.leaderPlayerId === String(playerId)
    delete currentTeam.leaderPlayerId
  }

  const tournaments = []
  const seenTournaments = new Set()
  playerTeams.forEach((team) => {
    const tournament = teamTournament(team)
    if (!seenTournaments.has(tournament.id)) {
      seenTournaments.add(tournament.id)
      tournaments.push(tournament)
    }
  })

  let totalPoints = 0
  let matchesPlayed = 0
  let matchesWon = 0
  let matchesLost = 0
  const matchHistory = []
  const tournamentStats = new Map(
    tournaments.map((tournament) => [
      tournament.id,
      { totalPoints: 0, matchesPlayed: 0, matchesWon: 0, matchesLost: 0 },
    ]),
  )

  matches.forEach((match) => {
    if (!matchInvolvesTeam(match, teamIds)) {
      return
    }

    const board = deriveScoreboard(eventsByMatch.get(String(match._id)) || [])
    const playerPoints = board.playerPoints[String(playerId)] || 0
    totalPoints += playerPoints

    const tournamentId = String(match.tournamentId?._id || match.tournamentId)
    const tournamentBucket = tournamentStats.get(tournamentId)
    if (tournamentBucket) {
      tournamentBucket.totalPoints += playerPoints
    }

    const result = completedResult(match, teamIds)
    if (match.status === MATCH_STATUSES.COMPLETED) {
      matchesPlayed += 1
      if (result === 'Win') matchesWon += 1
      if (result === 'Loss') matchesLost += 1
      if (tournamentBucket) {
        tournamentBucket.matchesPlayed += 1
        if (result === 'Win') tournamentBucket.matchesWon += 1
        if (result === 'Loss') tournamentBucket.matchesLost += 1
      }
    }

    const side = playerMatchSide(match, teamIds)
    const opponent = side === 'A' ? match.teamB : match.teamA
    matchHistory.push({
      matchId: String(match._id),
      matchNumber: formatMatchCode(match.matchNumber),
      matchCode: formatMatchCode(match.matchNumber),
      tournamentId,
      tournamentName: match.tournamentId?.name || '',
      opponentTeam: opponent?.name || '',
      opponentPairName: pairDisplayName(opponent),
      matchDate: formatDateOnly(match.matchDate) || formatDateOnly(match.scheduledAt),
      status: match.status,
      result,
      playerPoints,
      sets: (gamesByMatch.get(String(match._id)) || []).map((game) => ({
        gameNumber: game.gameNumber,
        teamAScore: game.teamAScore || 0,
        teamBScore: game.teamBScore || 0,
        status: game.status,
        winnerTeamId: game.winnerTeamId ? String(game.winnerTeamId) : null,
        autoAwarded: Boolean(game.autoAwarded),
      })),
    })
  })

  const tournamentHistory = playerTeams.map((team) => {
    const tournament = teamTournament(team)
    const stats = tournamentStats.get(tournament.id) || {
      totalPoints: 0,
      matchesPlayed: 0,
      matchesWon: 0,
      matchesLost: 0,
    }
    return {
      tournamentId: tournament.id,
      tournamentName: tournament.name,
      teamId: String(team._id),
      teamName: team.name,
      participationStatus: team.registrationStatus,
      isLeader: String(team.leaderPlayerId || '') === String(playerId),
      ...stats,
    }
  })

  return {
    currentTeam,
    tournaments,
    totalPoints,
    matchesPlayed,
    statistics: {
      totalPoints,
      matchesPlayed,
      matchesWon,
      matchesLost,
      winPercentage: matchesPlayed > 0 ? Math.round((matchesWon / matchesPlayed) * 100) : null,
      tournamentCount: tournaments.length,
    },
    matchHistory,
    tournamentHistory,
  }
}

async function loadFilterOptions() {
  const teams = await loadRegisteredTeams()
  const tournaments = []
  const seen = new Set()
  teams.forEach((team) => {
    const tournament = teamTournament(team)
    if (tournament.id && !seen.has(tournament.id)) {
      seen.add(tournament.id)
      tournaments.push(tournament)
    }
  })

  return {
    tournaments: tournaments.sort((left, right) => left.name.localeCompare(right.name)),
    teams: teams
      .map((team) => ({
        id: String(team._id),
        name: team.name,
        tournamentId: teamTournament(team).id,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  }
}

export async function listPublicPlayers(query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 12, 1), 50)

  if (query.tournamentId) {
    assertValidObjectId(query.tournamentId, 'tournamentId')
  }
  if (query.teamId) {
    assertValidObjectId(query.teamId, 'teamId')
  }

  const teamFilter = {}
  if (query.tournamentId) teamFilter.tournamentId = query.tournamentId
  if (query.teamId) teamFilter._id = query.teamId

  const teams = await loadRegisteredTeams(teamFilter)
  const playerIds = uniqueIds(teams.flatMap((team) => team.players || []))
  const playerFilter = {
    _id: { $in: playerIds },
    isActive: { $ne: false },
  }

  if (query.search && String(query.search).trim()) {
    playerFilter.name = { $regex: escapeRegex(String(query.search).trim()), $options: 'i' }
  }

  const [players, total, filters] = await Promise.all([
    Player.find(playerFilter)
      .select('name department profileImage isActive')
      .sort({ name: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Player.countDocuments(playerFilter),
    loadFilterOptions(),
  ])

  const pagePlayerIds = players.map((player) => player._id)
  const pageTeams = teams.filter((team) =>
    (team.players || []).some((playerId) => pagePlayerIds.some((id) => String(id) === String(playerId))),
  )
  const { matches, eventsByMatch, gamesByMatch } = await loadMatchesAndEvents(pageTeams.map((team) => team._id))

  return {
    items: players.map((player) => {
      const summary = summarizePlayer(player._id, pageTeams, matches, eventsByMatch, gamesByMatch)
      return toPublicDirectoryPlayer(player, summary)
    }),
    filters,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function getPublicPlayerProfile(playerId) {
  assertValidObjectId(playerId, 'playerId')
  const player = await Player.findById(playerId).select('name department profileImage isActive').lean()
  if (!player || player.isActive === false) {
    throw new AppError('Player not found.', 404)
  }

  const teams = await loadRegisteredTeams({ players: player._id })
  if (!teams.length) {
    throw new AppError('Player not found.', 404)
  }

  const { matches, eventsByMatch, gamesByMatch } = await loadMatchesAndEvents(teams.map((team) => team._id))
  const summary = summarizePlayer(player._id, teams, matches, eventsByMatch, gamesByMatch)

  return toPublicPlayerProfile(player, {
    ...summary,
    isLeader: Boolean(summary.currentTeam?.isLeader),
  })
}
