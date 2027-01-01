import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SCORING_CONFIG } from '../src/constants/scoring.js'
import { GROUP_A_FIXTURES } from '../src/constants/groupAKnockout.js'
import { GROUP_B_FIXTURES } from '../src/constants/groupBKnockout.js'
import { formatDateOnly, parseDateOnly, weekdayInDhaka } from '../src/utils/dateOnly.js'
import { gamesNeededToWin, isGameComplete } from '../src/services/scoringRules.js'
import {
  applyCompletedMatch,
  emptyStandingTotals,
  finalizeStanding,
  matchPointsForTeams,
  rankStandings,
} from '../src/services/standingsCalculation.js'
import { applyQualificationReview, findBoundaryTie, suggestedQualifyCount } from '../src/services/qualificationCalculation.js'
import { selectGroupASeeds } from '../src/services/groupAKnockoutBracket.js'
import { selectGroupBSeeds } from '../src/services/groupBKnockoutBracket.js'
import {
  downstreamNeedsProtection,
  participantFromSource,
  validateKnockoutFixtureGraph,
} from '../src/services/knockoutProgression.js'
import { rangesOverlap, timeToMinutes } from '../src/services/scheduleValidationService.js'
import { toPublicMatch } from '../src/utils/sanitizeMatch.js'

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

describe('phase 5.6 official scoring and standings', () => {
  test('locks the official first-to-15, best-of-3 rules', () => {
    assert.equal(DEFAULT_SCORING_CONFIG.bestOf, 3)
    assert.equal(DEFAULT_SCORING_CONFIG.pointsPerGame, 15)
    assert.equal(DEFAULT_SCORING_CONFIG.winByTwo, false)
    assert.equal(DEFAULT_SCORING_CONFIG.maximumPoints, 15)
    assert.equal(gamesNeededToWin(3), 2)
    assert.equal(isGameComplete(15, 14), true)
    assert.equal(isGameComplete(14, 14), false)
  })

  test('records 3-0 tournament points after an automatic third set', () => {
    const match = { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-a' }
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 15, 12, 'team-a'),
      completedGame(3, 15, 0, 'team-a', true),
    ]
    assert.deepEqual(matchPointsForTeams(match, games), { teamA: 3, teamB: 0 })

    const winner = emptyStandingTotals()
    applyCompletedMatch(winner, match, games, 'team-a')
    finalizeStanding(winner)
    assert.equal(winner.tournamentPoints, 3)
    assert.equal(winner.extra, 23)
  })

  test('records 2-1 tournament points when the third set is played', () => {
    const match = { status: 'completed', teamA: 'team-a', teamB: 'team-b', winnerTeamId: 'team-a' }
    const games = [
      completedGame(1, 15, 10, 'team-a'),
      completedGame(2, 12, 15, 'team-b'),
      completedGame(3, 15, 11, 'team-a'),
    ]
    assert.deepEqual(matchPointsForTeams(match, games), { teamA: 2, teamB: 1 })
  })

  test('ranks by tournament points, then extra, and leaves equal rows tied', () => {
    const ranked = rankStandings([
      { teamId: 'b', teamName: 'B', tournamentPoints: 4, extra: 2 },
      { teamId: 'a', teamName: 'A', tournamentPoints: 6, extra: -4 },
      { teamId: 'c', teamName: 'C', tournamentPoints: 4, extra: 8 },
      { teamId: 'd', teamName: 'D', tournamentPoints: 4, extra: 8 },
    ])
    assert.deepEqual(
      ranked.map((row) => [row.teamId, row.position, row.requiresAdminReview]),
      [
        ['a', 1, false],
        ['c', 2, true],
        ['d', 2, true],
        ['b', 4, false],
      ],
    )
  })
})

describe('phase 5.6 qualification and brackets', () => {
  test('uses official qualify counts and does not silently decide a boundary tie', () => {
    assert.equal(suggestedQualifyCount({ key: 'A' }), 4)
    assert.equal(suggestedQualifyCount({ key: 'BA' }), 2)

    const standings = [
      { teamId: '1', position: 1, tournamentPoints: 9, extra: 10 },
      { teamId: '2', position: 2, tournamentPoints: 6, extra: 4 },
      { teamId: '3', position: 3, tournamentPoints: 3, extra: 1 },
      { teamId: '4', position: 4, tournamentPoints: 3, extra: 1 },
      { teamId: '5', position: 5, tournamentPoints: 0, extra: -8 },
    ]
    const tie = findBoundaryTie(standings, 4)
    assert.deepEqual(tie.teamIds, ['3', '4'])
    const review = applyQualificationReview(standings, 4, null, { leagueComplete: true })
    assert.equal(review.tie.slotsRemaining, 2)
    assert.deepEqual(
      review.standings.filter((row) => row.qualificationReviewStatus === 'qualified').map((row) => row.teamId),
      ['1', '2'],
    )
  })

  test('keeps the official Group A and Group B fixture graphs', () => {
    validateKnockoutFixtureGraph(GROUP_A_FIXTURES)
    validateKnockoutFixtureGraph(GROUP_B_FIXTURES)

    assert.deepEqual(
      GROUP_A_FIXTURES.map((fixture) => [fixture.fixtureKey, fixture.teamA, fixture.teamB]),
      [
        ['qualifier-1', { type: 'seed', position: 1 }, { type: 'seed', position: 2 }],
        ['eliminator', { type: 'seed', position: 3 }, { type: 'seed', position: 4 }],
        [
          'qualifier-2',
          { type: 'source', fixtureKey: 'qualifier-1', outcome: 'loser', placeholder: 'Loser Qualifier 1' },
          { type: 'source', fixtureKey: 'eliminator', outcome: 'winner', placeholder: 'Winner Eliminator' },
        ],
        [
          'final',
          { type: 'source', fixtureKey: 'qualifier-1', outcome: 'winner', placeholder: 'Winner Qualifier 1' },
          { type: 'source', fixtureKey: 'qualifier-2', outcome: 'winner', placeholder: 'Winner Qualifier 2' },
        ],
      ],
    )

    assert.deepEqual(
      GROUP_B_FIXTURES.map((fixture) => fixture.fixtureKey),
      ['qf1', 'qf2', 'qf3', 'qf4', 'sf1', 'sf2', 'final'],
    )
    assert.equal(GROUP_B_FIXTURES[0].teamA.slotKey, 'BA')
    assert.equal(GROUP_B_FIXTURES[0].teamA.position, 1)
    assert.equal(GROUP_B_FIXTURES[0].teamB.slotKey, 'BC')
    assert.equal(GROUP_B_FIXTURES[0].teamB.position, 2)
    assert.equal(GROUP_B_FIXTURES[1].teamA.slotKey, 'BA')
    assert.equal(GROUP_B_FIXTURES[1].teamB.slotKey, 'BC')
    assert.equal(GROUP_B_FIXTURES[2].teamA.slotKey, 'BB')
    assert.equal(GROUP_B_FIXTURES[2].teamB.slotKey, 'BD')
    assert.equal(GROUP_B_FIXTURES[3].teamA.slotKey, 'BB')
    assert.equal(GROUP_B_FIXTURES[3].teamB.slotKey, 'BD')
    assert.equal(GROUP_B_FIXTURES[4].teamA.fixtureKey, 'qf1')
    assert.equal(GROUP_B_FIXTURES[4].teamB.fixtureKey, 'qf4')
    assert.equal(GROUP_B_FIXTURES[5].teamA.fixtureKey, 'qf2')
    assert.equal(GROUP_B_FIXTURES[5].teamB.fixtureKey, 'qf3')
  })

  test('blocks Group A and Group B generation while qualification is unresolved', () => {
    assert.throws(
      () =>
        selectGroupASeeds({
          key: 'A',
          leagueComplete: true,
          ready: false,
          tie: { teamIds: ['3', '4'] },
          standings: [],
        }),
      /unresolved because of a tie/,
    )

    assert.throws(
      () =>
        selectGroupBSeeds({
          slots: [
            { key: 'BA', leagueComplete: true, ready: false, tie: { teamIds: ['a', 'b'] }, qualifyCount: 2, standings: [] },
            { key: 'BB', leagueComplete: true, ready: true, qualifyCount: 2, standings: [] },
            { key: 'BC', leagueComplete: true, ready: true, qualifyCount: 2, standings: [] },
            { key: 'BD', leagueComplete: true, ready: true, qualifyCount: 2, standings: [] },
          ],
        }),
      /unresolved because of a tie/,
    )
  })

  test('protects started or completed downstream matches and resolves winner or loser', () => {
    const completed = {
      status: 'completed',
      winnerTeamId: 'winner',
      teamA: 'winner',
      teamB: 'loser',
    }
    assert.equal(participantFromSource(completed, 'winner'), 'winner')
    assert.equal(participantFromSource(completed, 'loser'), 'loser')
    assert.equal(downstreamNeedsProtection({ startedAt: new Date(), status: 'scheduled' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'live' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'completed' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'scheduled' }), false)
  })
})

describe('phase 5.6 schedule, timezone, and match payloads', () => {
  test('keeps YYYY-MM-DD dates and Dhaka weekdays from shifting', () => {
    const stored = parseDateOnly('2027-01-02')
    assert.equal(formatDateOnly(stored), '2027-01-02')
    assert.equal(formatDateOnly(parseDateOnly('2027-01-02T00:00:00.000Z')), '2027-01-02')
    assert.equal(weekdayInDhaka(stored), 'Saturday')
  })

  test('detects overlapping windows by duration and allows back-to-back matches', () => {
    assert.equal(timeToMinutes('10:00'), 600)
    assert.equal(rangesOverlap(600, 45, 630, 45), true)
    assert.equal(rangesOverlap(600, 45, 645, 45), false)
  })

  test('hides scorekeeper email and employee ID from public match payloads', () => {
    const payload = toPublicMatch({
      _id: 'match-1',
      tournamentId: 'tournament-1',
      matchNumber: 1,
      status: 'scheduled',
      assignedScorekeeperId: {
        _id: 'user-1',
        name: 'Court Official',
        email: 'scorekeeper@example.com',
        role: 'scorekeeper',
        employeeId: 'SK-1',
      },
    })
    assert.equal(payload.assignedScorekeeper.name, 'Court Official')
    assert.equal(payload.assignedScorekeeper.role, 'scorekeeper')
    assert.equal('email' in payload.assignedScorekeeper, false)
    assert.equal('employeeId' in payload.assignedScorekeeper, false)
  })
})
