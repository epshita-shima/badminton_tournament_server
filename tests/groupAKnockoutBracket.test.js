import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { GROUP_A_FIXTURES } from '../src/constants/groupAKnockout.js'
import {
  downstreamNeedsProtection,
  participantFromSource,
  selectGroupASeeds,
} from '../src/services/groupAKnockoutBracket.js'

function seedRow({ teamId, position, tournamentPoints, extra, status = 'qualified' }) {
  return {
    teamId,
    position,
    tournamentPoints,
    extra,
    officialTeamId: `A-${position}`,
    pairName: `Pair ${position}`,
    qualificationReviewStatus: status,
  }
}

describe('group A knockout helpers', () => {
  test('defines the four required fixtures and feeder relationships', () => {
    assert.deepEqual(
      GROUP_A_FIXTURES.map((fixture) => fixture.fixtureKey),
      ['qualifier-1', 'eliminator', 'qualifier-2', 'final'],
    )
    assert.equal(GROUP_A_FIXTURES[0].teamA.position, 1)
    assert.equal(GROUP_A_FIXTURES[0].teamB.position, 2)
    assert.equal(GROUP_A_FIXTURES[1].teamA.position, 3)
    assert.equal(GROUP_A_FIXTURES[1].teamB.position, 4)
    assert.equal(GROUP_A_FIXTURES[2].teamA.placeholder, 'Loser Qualifier 1')
    assert.equal(GROUP_A_FIXTURES[2].teamB.placeholder, 'Winner Eliminator')
    assert.equal(GROUP_A_FIXTURES[3].teamA.placeholder, 'Winner Qualifier 1')
    assert.equal(GROUP_A_FIXTURES[3].teamB.placeholder, 'Winner Qualifier 2')
  })

  test('maps unique Group A positions to the four seeds', () => {
    const seeds = selectGroupASeeds({
      key: 'A',
      leagueComplete: true,
      ready: true,
      tie: null,
      standings: [
        seedRow({ teamId: 't1', position: 1, tournamentPoints: 9, extra: 20 }),
        seedRow({ teamId: 't2', position: 2, tournamentPoints: 6, extra: 10 }),
        seedRow({ teamId: 't3', position: 3, tournamentPoints: 3, extra: 0 }),
        seedRow({ teamId: 't4', position: 4, tournamentPoints: 0, extra: -30 }),
      ],
    })
    assert.deepEqual(
      seeds.map((seed) => [seed.position, seed.teamId]),
      [
        [1, 't1'],
        [2, 't2'],
        [3, 't3'],
        [4, 't4'],
      ],
    )
  })

  test('refuses incomplete qualification and unresolved ties', () => {
    assert.throws(
      () =>
        selectGroupASeeds({
          key: 'A',
          leagueComplete: false,
          ready: false,
          tie: null,
          message: 'Group A still has unfinished league matches.',
          standings: [],
        }),
      /unfinished league matches/,
    )
    assert.throws(
      () =>
        selectGroupASeeds({
          key: 'A',
          leagueComplete: true,
          ready: false,
          tie: { teamIds: ['t3', 't4'] },
          standings: [
            seedRow({ teamId: 't1', position: 1, tournamentPoints: 9, extra: 20 }),
            seedRow({ teamId: 't2', position: 2, tournamentPoints: 6, extra: 10 }),
            seedRow({ teamId: 't3', position: 3, tournamentPoints: 3, extra: 0, status: 'tie_review' }),
            seedRow({ teamId: 't4', position: 3, tournamentPoints: 3, extra: 0, status: 'tie_review' }),
          ],
        }),
      /unresolved because of a tie/,
    )
  })

  test('refuses qualified teams that still share points and extra', () => {
    assert.throws(
      () =>
        selectGroupASeeds({
          key: 'A',
          leagueComplete: true,
          ready: true,
          tie: null,
          standings: [
            seedRow({ teamId: 't1', position: 1, tournamentPoints: 6, extra: 8 }),
            seedRow({ teamId: 't2', position: 1, tournamentPoints: 6, extra: 8 }),
            seedRow({ teamId: 't3', position: 3, tournamentPoints: 3, extra: 0 }),
            seedRow({ teamId: 't4', position: 4, tournamentPoints: 0, extra: -10 }),
          ],
        }),
      /not uniquely determined/,
    )
  })

  test('advances a winner or loser only from a completed valid result', () => {
    const live = {
      status: 'live',
      teamA: 't1',
      teamB: 't2',
      winnerTeamId: 't1',
    }
    const completed = {
      status: 'completed',
      teamA: 't1',
      teamB: 't2',
      winnerTeamId: 't2',
    }
    assert.equal(participantFromSource(live, 'winner'), null)
    assert.equal(participantFromSource(completed, 'winner'), 't2')
    assert.equal(participantFromSource(completed, 'loser'), 't1')
  })

  test('protects started and completed downstream matches', () => {
    assert.equal(downstreamNeedsProtection({ status: 'scheduled' }), false)
    assert.equal(downstreamNeedsProtection({ status: 'live' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'completed' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'scheduled', startedAt: new Date() }), true)
  })
})
