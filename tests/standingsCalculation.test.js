import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  applyCompletedMatch,
  compareStandings,
  emptyStandingTotals,
  finalizeStanding,
  matchPointsForTeams,
  matchTournamentPointsDisplay,
  rankStandings,
} from '../src/services/standingsCalculation.js'

function completedGame(gameNumber, teamAScore, teamBScore, winnerTeamId, autoAwarded = false) {
  return {
    gameNumber,
    status: 'completed',
    teamAScore,
    teamBScore,
    winnerTeamId,
    autoAwarded,
  }
}

describe('official standings calculation', () => {
  test('awards 3-0 tournament points after an automatic third set', () => {
    const match = { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-a' }
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 15, 12, 'team-a'),
      completedGame(3, 15, 0, 'team-a', true),
    ]

    assert.deepEqual(matchPointsForTeams(match, games), { teamA: 3, teamB: 0 })
  })

  test('awards 2-1 tournament points when all three sets are played', () => {
    const match = { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-a' }
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 15, 12, 'team-a'),
      completedGame(3, 10, 15, 'team-b'),
    ]

    assert.deepEqual(matchPointsForTeams(match, games), { teamA: 2, teamB: 1 })
  })

  test('counts an automatic third set in sets, total score, and extra', () => {
    const match = { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-a' }
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 15, 12, 'team-a'),
      completedGame(3, 15, 0, 'team-a', true),
    ]
    const winner = emptyStandingTotals()
    const loser = emptyStandingTotals()

    applyCompletedMatch(winner, match, games, 'team-a')
    applyCompletedMatch(loser, match, games, 'team-b')
    finalizeStanding(winner)
    finalizeStanding(loser)

    assert.equal(winner.setsPlayed, 3)
    assert.equal(winner.setsWon, 3)
    assert.equal(winner.setsLost, 0)
    assert.equal(winner.tournamentPoints, 3)
    assert.equal(winner.totalScore, 45)
    assert.equal(winner.extra, 23)
    assert.equal(loser.setsPlayed, 3)
    assert.equal(loser.setsWon, 0)
    assert.equal(loser.setsLost, 3)
    assert.equal(loser.tournamentPoints, 0)
    assert.equal(loser.totalScore, 22)
    assert.equal(loser.extra, -23)
  })

  test('calculates extra from a 2-1 result', () => {
    const match = { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-b' }
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 12, 15, 'team-b'),
      completedGame(3, 9, 15, 'team-b'),
    ]
    const teamA = emptyStandingTotals()
    const teamB = emptyStandingTotals()

    applyCompletedMatch(teamA, match, games, 'team-a')
    applyCompletedMatch(teamB, match, games, 'team-b')
    finalizeStanding(teamA)
    finalizeStanding(teamB)

    assert.equal(teamA.totalScore, 36)
    assert.equal(teamA.extra, -4)
    assert.equal(teamA.tournamentPoints, 1)
    assert.equal(teamB.totalScore, 40)
    assert.equal(teamB.extra, 4)
    assert.equal(teamB.tournamentPoints, 2)
  })

  test('ranks by tournament points first and extra second', () => {
    const ranked = rankStandings([
      { teamName: 'Low extra', tournamentPoints: 4, extra: 2, matchesWon: 8, setsWon: 8, totalScore: 90 },
      { teamName: 'Most points', tournamentPoints: 6, extra: -10, matchesWon: 1, setsWon: 1, totalScore: 20 },
      { teamName: 'High extra', tournamentPoints: 4, extra: 9, matchesWon: 1, setsWon: 1, totalScore: 30 },
    ])

    assert.deepEqual(
      ranked.map((row) => [row.teamName, row.position, row.rankingTied]),
      [
        ['Most points', 1, false],
        ['High extra', 2, false],
        ['Low extra', 3, false],
      ],
    )
  })

  test('leaves equal points and equal extra tied for admin review', () => {
    const ranked = rankStandings([
      { teamName: 'Zulu', tournamentPoints: 5, extra: 4, matchesWon: 9, setsWon: 2, totalScore: 10 },
      { teamName: 'Alpha', tournamentPoints: 5, extra: 4, matchesWon: 1, setsWon: 8, totalScore: 80 },
      { teamName: 'Bravo', tournamentPoints: 3, extra: 1, matchesWon: 1, setsWon: 1, totalScore: 40 },
    ])

    assert.equal(compareStandings(ranked[0], ranked[1]), 0)
    assert.deepEqual(
      ranked.map((row) => [row.position, row.rankingTied, row.requiresAdminReview]),
      [
        [1, true, true],
        [1, true, true],
        [3, false, false],
      ],
    )
  })

  test('does not award match points before the match is completed', () => {
    const match = { status: 'live', teamA: 'team-a', teamB: 'team-b', winnerTeamId: null }
    const games = [completedGame(1, 15, 10, 'team-a')]
    assert.deepEqual(matchPointsForTeams(match, games), { teamA: 0, teamB: 0 })
  })

  test('display helper hides final tournament points until the match is completed', () => {
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 15, 12, 'team-a'),
      completedGame(3, 15, 0, 'team-a', true),
    ]
    assert.deepEqual(
      matchTournamentPointsDisplay({ status: 'live', teamA: 'team-a', teamB: 'team-b' }, games),
      { teamA: null, teamB: null, final: false, status: 'live', label: 'Live' },
    )
    assert.deepEqual(
      matchTournamentPointsDisplay({ status: 'scheduled', teamA: 'team-a', teamB: 'team-b' }, []),
      { teamA: null, teamB: null, final: false, status: 'pending', label: 'Pending' },
    )
    assert.deepEqual(
      matchTournamentPointsDisplay(
        { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-a' },
        games,
      ),
      { teamA: 3, teamB: 0, final: true, status: 'final', label: null },
    )
  })
})
