import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { GROUP_A_FIXTURES } from '../src/constants/groupAKnockout.js'
import { GROUP_B_FIXTURES } from '../src/constants/groupBKnockout.js'
import {
  downstreamNeedsProtection,
  participantFromSource,
  validateKnockoutFixtureGraph,
  validateStoredKnockoutMatches,
} from '../src/services/knockoutProgression.js'

describe('phase 5.4 knockout progression helpers', () => {
  test('accepts the official Group A and Group B feeder graphs', () => {
    assert.equal(validateKnockoutFixtureGraph(GROUP_A_FIXTURES), true)
    assert.equal(validateKnockoutFixtureGraph(GROUP_B_FIXTURES), true)
  })

  test('recalculates winner and loser only from a completed valid result', () => {
    const completed = {
      status: 'completed',
      teamA: 't1',
      teamB: 't2',
      winnerTeamId: 't1',
    }
    const corrected = { ...completed, winnerTeamId: 't2' }
    const undone = { ...completed, status: 'live', winnerTeamId: null }

    assert.equal(participantFromSource(completed, 'winner'), 't1')
    assert.equal(participantFromSource(completed, 'loser'), 't2')
    assert.equal(participantFromSource(corrected, 'winner'), 't2')
    assert.equal(participantFromSource(corrected, 'loser'), 't1')
    assert.equal(participantFromSource(undone, 'winner'), null)
    assert.equal(participantFromSource(undone, 'loser'), null)
  })

  test('protects live and completed downstream matches and allows unstarted scheduled matches', () => {
    assert.equal(downstreamNeedsProtection({ status: 'scheduled' }), false)
    assert.equal(downstreamNeedsProtection({ status: 'ready' }), false)
    assert.equal(downstreamNeedsProtection({ status: 'live' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'completed' }), true)
    assert.equal(downstreamNeedsProtection({ status: 'scheduled', startedAt: new Date() }), true)
  })

  test('rejects circular progression relationships', () => {
    assert.throws(
      () =>
        validateKnockoutFixtureGraph([
          {
            fixtureKey: 'sf1',
            teamA: { type: 'source', fixtureKey: 'final', outcome: 'winner' },
            teamB: { type: 'seed', position: 1 },
            feeds: [],
          },
          {
            fixtureKey: 'final',
            teamA: { type: 'source', fixtureKey: 'sf1', outcome: 'winner' },
            teamB: { type: 'seed', position: 2 },
            feeds: [],
          },
        ]),
      /Circular knockout progression/,
    )
  })

  test('rejects duplicate and invalid feeder relationships', () => {
    assert.throws(
      () =>
        validateKnockoutFixtureGraph([
          {
            fixtureKey: 'qf1',
            teamA: { type: 'seed', position: 1 },
            teamB: { type: 'seed', position: 2 },
            feeds: [],
          },
          {
            fixtureKey: 'sf1',
            teamA: { type: 'source', fixtureKey: 'qf1', outcome: 'winner' },
            teamB: { type: 'source', fixtureKey: 'qf1', outcome: 'winner' },
            feeds: [],
          },
        ]),
      /Duplicate progression relationship/,
    )
    assert.throws(
      () =>
        validateKnockoutFixtureGraph([
          {
            fixtureKey: 'final',
            teamA: { type: 'source', fixtureKey: 'missing', outcome: 'winner' },
            teamB: { type: 'seed', position: 1 },
            feeds: [],
          },
        ]),
      /Invalid feeder relationship/,
    )
  })

  test('validates stored bracket source references', () => {
    assert.equal(
      validateStoredKnockoutMatches([
        {
          fixtureKey: 'qualifier-1',
          teamASource: { kind: 'seed', position: 1 },
          teamBSource: { kind: 'seed', position: 2 },
        },
        {
          fixtureKey: 'qualifier-2',
          teamASource: { kind: 'loser', fixtureKey: 'qualifier-1' },
          teamBSource: { kind: 'winner', fixtureKey: 'eliminator' },
        },
        {
          fixtureKey: 'eliminator',
          teamASource: { kind: 'seed', position: 3 },
          teamBSource: { kind: 'seed', position: 4 },
        },
      ]),
      true,
    )
    assert.throws(
      () =>
        validateStoredKnockoutMatches([
          {
            fixtureKey: 'sf1',
            teamASource: { kind: 'winner', fixtureKey: 'missing' },
            teamBSource: { kind: 'seed', position: 1 },
          },
        ]),
      /Invalid feeder relationship/,
    )
  })
})
