import { GAME_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { idsAreEqual } from '../utils/objectId.js'

function teamIdOf(team) {
  return team?._id || team
}

export function completedGames(games = []) {
  return games.filter((game) => game.status === GAME_STATUSES.COMPLETED)
}

export function setsWonByTeam(games, teamId) {
  return completedGames(games).filter((game) => idsAreEqual(game.winnerTeamId, teamId)).length
}

export function matchTournamentPoints(match, games, teamId) {
  if (!match || match.status !== MATCH_STATUSES.COMPLETED || !teamId) {
    return 0
  }

  return setsWonByTeam(games, teamId)
}

export function matchPointsForTeams(match, games = []) {
  return {
    teamA: matchTournamentPoints(match, games, teamIdOf(match?.teamA)),
    teamB: matchTournamentPoints(match, games, teamIdOf(match?.teamB)),
  }
}

export function matchTournamentPointsDisplay(match, games = []) {
  if (!match || match.status !== MATCH_STATUSES.COMPLETED) {
    const live = match?.status === MATCH_STATUSES.LIVE
    const cancelled = match?.status === MATCH_STATUSES.CANCELLED
    return {
      teamA: null,
      teamB: null,
      final: false,
      status: live ? 'live' : cancelled ? 'cancelled' : 'pending',
      label: live ? 'Live' : cancelled ? 'Cancelled' : 'Pending',
    }
  }

  const points = matchPointsForTeams(match, games)
  return {
    teamA: points.teamA,
    teamB: points.teamB,
    final: true,
    status: 'final',
    label: null,
  }
}

export function emptyStandingTotals() {
  return {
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

export function applyCompletedMatch(row, match, games, teamId) {
  const isTeamA = idsAreEqual(teamIdOf(match.teamA), teamId)
  row.matchesPlayed += 1
  if (idsAreEqual(match.winnerTeamId, teamId)) {
    row.matchesWon += 1
  } else {
    row.matchesLost += 1
  }

  for (const game of completedGames(games)) {
    if (isTeamA) {
      row.totalPointsScored += game.teamAScore || 0
      row.totalPointsConceded += game.teamBScore || 0
    } else {
      row.totalPointsScored += game.teamBScore || 0
      row.totalPointsConceded += game.teamAScore || 0
    }

    if (idsAreEqual(game.winnerTeamId, teamId)) {
      row.setsWon += 1
    } else if (game.winnerTeamId) {
      row.setsLost += 1
    }
  }
}

export function finalizeStanding(row) {
  row.setsPlayed = row.setsWon + row.setsLost
  row.totalScore = row.totalPointsScored
  row.extra = row.totalPointsScored - row.totalPointsConceded
  row.tournamentPoints = row.setsWon
  return row
}

function standingExtra(row) {
  return row.extra ?? (row.totalPointsScored || 0) - (row.totalPointsConceded || 0)
}

export function compareStandings(left, right) {
  if (right.tournamentPoints !== left.tournamentPoints) {
    return right.tournamentPoints - left.tournamentPoints
  }

  const leftExtra = standingExtra(left)
  const rightExtra = standingExtra(right)
  if (rightExtra !== leftExtra) {
    return rightExtra - leftExtra
  }

  return 0
}

export function rankStandings(rows) {
  const ranked = [...rows].sort(compareStandings).map((row) => ({ ...row }))

  for (let index = 0; index < ranked.length; index += 1) {
    const tiedWithPrevious = index > 0 && compareStandings(ranked[index - 1], ranked[index]) === 0
    ranked[index].position = tiedWithPrevious ? ranked[index - 1].position : index + 1
  }

  return ranked.map((row, index) => {
    const tiedWithPrevious = index > 0 && compareStandings(ranked[index - 1], row) === 0
    const tiedWithNext = index < ranked.length - 1 && compareStandings(row, ranked[index + 1]) === 0
    const rankingTied = tiedWithPrevious || tiedWithNext

    return {
      ...row,
      rankingTied,
      requiresAdminReview: rankingTied,
    }
  })
}
