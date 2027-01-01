import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { GROUP_B_FIXTURES } from '../src/constants/groupBKnockout.js'
import { selectGroupBSeeds } from '../src/services/groupBKnockoutBracket.js'

function seedRow({ teamId, position, tournamentPoints, extra, status = 'qualified' }) {
  return {
    teamId,
    position,
    tournamentPoints,
    extra,
    officialTeamId: teamId.toUpperCase(),
    pairName: teamId,
    qualificationReviewStatus: status,
  }
}

function readySlot(key, teams) {
  return {
    key,
    groupTitle: `Group B - Sub-Group ${key.slice(1)}`,
    groupId: 'group-b',
    subGroupId: `sub-${key}`,
    qualifyCount: 2,
    leagueComplete: true,
    ready: true,
    tie: null,
    standings: teams,
  }
}

describe('group B knockout helpers', () => {
  test('defines the official quarter-final, semi-final and final pairings', () => {
    assert.deepEqual(
      GROUP_B_FIXTURES.map((fixture) => fixture.fixtureKey),
      ['qf1', 'qf2', 'qf3', 'qf4', 'sf1', 'sf2', 'final'],
    )
    assert.deepEqual(
      [GROUP_B_FIXTURES[0].teamA.slotKey, GROUP_B_FIXTURES[0].teamA.position, GROUP_B_FIXTURES[0].teamB.slotKey, GROUP_B_FIXTURES[0].teamB.position],
      ['BA', 1, 'BC', 2],
    )
    assert.deepEqual(
      [GROUP_B_FIXTURES[1].teamA.slotKey, GROUP_B_FIXTURES[1].teamA.position, GROUP_B_FIXTURES[1].teamB.slotKey, GROUP_B_FIXTURES[1].teamB.position],
      ['BA', 2, 'BC', 1],
    )
    assert.deepEqual(
      [GROUP_B_FIXTURES[2].teamA.slotKey, GROUP_B_FIXTURES[2].teamA.position, GROUP_B_FIXTURES[2].teamB.slotKey, GROUP_B_FIXTURES[2].teamB.position],
      ['BB', 1, 'BD', 2],
    )
    assert.deepEqual(
      [GROUP_B_FIXTURES[3].teamA.slotKey, GROUP_B_FIXTURES[3].teamA.position, GROUP_B_FIXTURES[3].teamB.slotKey, GROUP_B_FIXTURES[3].teamB.position],
      ['BB', 2, 'BD', 1],
    )
    assert.equal(GROUP_B_FIXTURES[4].teamA.placeholder, 'Winner QF1')
    assert.equal(GROUP_B_FIXTURES[4].teamB.placeholder, 'Winner QF4')
    assert.equal(GROUP_B_FIXTURES[5].teamA.placeholder, 'Winner QF2')
    assert.equal(GROUP_B_FIXTURES[5].teamB.placeholder, 'Winner QF3')
    assert.equal(GROUP_B_FIXTURES[6].teamA.placeholder, 'Winner SF1')
    assert.equal(GROUP_B_FIXTURES[6].teamB.placeholder, 'Winner SF2')
  })

  test('maps eight qualified Group B teams from configured sub-group rules', () => {
    const seeds = selectGroupBSeeds({
      slots: [
        readySlot('BA', [
          seedRow({ teamId: 'ba1', position: 1, tournamentPoints: 4, extra: 10 }),
          seedRow({ teamId: 'ba2', position: 2, tournamentPoints: 2, extra: 0 }),
        ]),
        readySlot('BB', [
          seedRow({ teamId: 'bb1', position: 1, tournamentPoints: 4, extra: 10 }),
          seedRow({ teamId: 'bb2', position: 2, tournamentPoints: 2, extra: 0 }),
        ]),
        readySlot('BC', [
          seedRow({ teamId: 'bc1', position: 1, tournamentPoints: 4, extra: 10 }),
          seedRow({ teamId: 'bc2', position: 2, tournamentPoints: 2, extra: 0 }),
        ]),
        readySlot('BD', [
          seedRow({ teamId: 'bd1', position: 1, tournamentPoints: 4, extra: 10 }),
          seedRow({ teamId: 'bd2', position: 2, tournamentPoints: 2, extra: 0 }),
        ]),
      ],
    })
    assert.equal(seeds.length, 8)
    assert.deepEqual(
      seeds.map((seed) => `${seed.slotKey}-${seed.position}:${seed.teamId}`),
      ['BA-1:ba1', 'BA-2:ba2', 'BB-1:bb1', 'BB-2:bb2', 'BC-1:bc1', 'BC-2:bc2', 'BD-1:bd1', 'BD-2:bd2'],
    )
  })

  test('refuses incomplete qualification and unresolved ties', () => {
    assert.throws(
      () =>
        selectGroupBSeeds({
          slots: [
            { ...readySlot('BA', []), leagueComplete: false, ready: false, message: 'Sub-Group A still has unfinished league matches.' },
            readySlot('BB', []),
            readySlot('BC', []),
            readySlot('BD', []),
          ],
        }),
      /unfinished league matches/,
    )
    assert.throws(
      () =>
        selectGroupBSeeds({
          slots: [
            readySlot('BA', [
              seedRow({ teamId: 'ba1', position: 1, tournamentPoints: 4, extra: 10 }),
              seedRow({ teamId: 'ba2', position: 2, tournamentPoints: 2, extra: 0 }),
            ]),
            {
              ...readySlot('BB', [
                seedRow({ teamId: 'bb1', position: 1, tournamentPoints: 4, extra: 10 }),
                seedRow({ teamId: 'bb2', position: 2, tournamentPoints: 2, extra: 0, status: 'tie_review' }),
                seedRow({ teamId: 'bb3', position: 2, tournamentPoints: 2, extra: 0, status: 'tie_review' }),
              ]),
              ready: false,
              tie: { teamIds: ['bb2', 'bb3'] },
            },
            readySlot('BC', [
              seedRow({ teamId: 'bc1', position: 1, tournamentPoints: 4, extra: 10 }),
              seedRow({ teamId: 'bc2', position: 2, tournamentPoints: 2, extra: 0 }),
            ]),
            readySlot('BD', [
              seedRow({ teamId: 'bd1', position: 1, tournamentPoints: 4, extra: 10 }),
              seedRow({ teamId: 'bd2', position: 2, tournamentPoints: 2, extra: 0 }),
            ]),
          ],
        }),
      /unresolved because of a tie/,
    )
  })

  test('reads configured Group B structure instead of inventing missing sub-groups', () => {
    assert.throws(
      () =>
        selectGroupBSeeds({
          slots: [
            readySlot('BA', [
              seedRow({ teamId: 'ba1', position: 1, tournamentPoints: 4, extra: 10 }),
              seedRow({ teamId: 'ba2', position: 2, tournamentPoints: 2, extra: 0 }),
            ]),
          ],
        }),
      /configured Sub-Groups A, B, C and D/,
    )
  })
})
