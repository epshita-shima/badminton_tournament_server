import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES, MATCH_WIN_POINTS } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canAccessTournament } from './tournamentService.js'

async function loadTournamentForActor(actor, tournamentId) {
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  if (!canAccessTournament(actor, tournament)) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  return tournament
}

function emptyStanding(team) {
  return {
    teamId: String(team._id),
    teamName: team.name,
    matchesPlayed: 0,
    matchesWon: 0,
    matchesLost: 0,
    tournamentPoints: 0,
    setsPlayed: 0,
    setsWon: 0,
    setsLost: 0,
    totalPointsScored: 0,
    totalPointsConceded: 0,
    totalScore: 0,
    extra: 0,
  }
}

export function compareStandings(left, right) {
  if (right.tournamentPoints !== left.tournamentPoints) {
    return right.tournamentPoints - left.tournamentPoints
  }
  if (right.matchesWon !== left.matchesWon) {
    return right.matchesWon - left.matchesWon
  }
  if (right.setsWon !== left.setsWon) {
    return right.setsWon - left.setsWon
  }

  const leftExtra = left.extra ?? left.totalPointsScored - left.totalPointsConceded
  const rightExtra = right.extra ?? right.totalPointsScored - right.totalPointsConceded
  if (rightExtra !== leftExtra) {
    return rightExtra - leftExtra
  }

  const leftScore = left.totalScore ?? left.totalPointsScored
  const rightScore = right.totalScore ?? right.totalPointsScored
  if (rightScore !== leftScore) {
    return rightScore - leftScore
  }

  return left.teamName.localeCompare(right.teamName)
}

export async function buildTeamStandings(tournamentId) {
  const [teams, matches] = await Promise.all([
    Team.find({ tournamentId }).sort({ name: 1 }),
    Match.find({ tournamentId, status: MATCH_STATUSES.COMPLETED }),
  ])

  const matchIds = matches.map((match) => match._id)
  const games = matchIds.length
    ? await Game.find({ matchId: { $in: matchIds }, status: GAME_STATUSES.COMPLETED })
    : []

  const gamesByMatch = new Map()
  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }

  const standings = teams.map((team) => {
    const row = emptyStanding(team)
    const teamMatches = matches.filter(
      (match) => idsAreEqual(match.teamA, team._id) || idsAreEqual(match.teamB, team._id),
    )

    for (const match of teamMatches) {
      const isTeamA = idsAreEqual(match.teamA, team._id)
      row.matchesPlayed += 1
      if (idsAreEqual(match.winnerTeamId, team._id)) {
        row.matchesWon += 1
        row.tournamentPoints += MATCH_WIN_POINTS
      } else {
        row.matchesLost += 1
      }

      for (const game of gamesByMatch.get(String(match._id)) || []) {
        if (isTeamA) {
          row.totalPointsScored += game.teamAScore || 0
          row.totalPointsConceded += game.teamBScore || 0
        } else {
          row.totalPointsScored += game.teamBScore || 0
          row.totalPointsConceded += game.teamAScore || 0
        }

        if (idsAreEqual(game.winnerTeamId, team._id)) {
          row.setsWon += 1
        } else if (game.winnerTeamId) {
          row.setsLost += 1
        }
      }
    }

    row.setsPlayed = row.setsWon + row.setsLost
    row.totalScore = row.totalPointsScored
    row.extra = row.totalPointsScored - row.totalPointsConceded
    return row
  })

  standings.sort(compareStandings)
  return standings.map((row, index) => ({
    ...row,
    position: index + 1,
  }))
}

export async function getTournamentStandings(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const standings = await buildTeamStandings(tournament._id)

  return {
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      status: tournament.status,
    },
    standings,
  }
}
