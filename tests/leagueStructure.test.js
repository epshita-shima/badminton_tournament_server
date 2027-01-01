import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  nextOfficialTeamId,
  officialLeagueSlot,
  officialLeagueSlots,
  officialSubGroupLetter,
} from '../src/constants/leagueStructure.js'

const tournament = {
  groups: [
    { _id: 'group-a', name: 'Group A', hasSubGroups: false, subGroups: [] },
    {
      _id: 'group-b',
      name: 'Group B',
      hasSubGroups: true,
      subGroups: [
        { _id: 'sub-a', name: 'A' },
        { _id: 'sub-b', name: 'Sub-Group B' },
        { _id: 'sub-c', name: 'C' },
        { _id: 'sub-d', name: 'D' },
      ],
    },
  ],
}

describe('official league structure', () => {
  test('keeps Group A separate from Group B Sub-Group A', () => {
    const groupA = officialLeagueSlot(tournament, { groupId: 'group-a' })
    const subGroupA = officialLeagueSlot(tournament, { groupId: 'group-b', subGroupId: 'sub-a' })

    assert.equal(groupA.prefix, 'A')
    assert.equal(subGroupA.prefix, 'BA')
    assert.notEqual(groupA.key, subGroupA.key)
    assert.equal(officialSubGroupLetter('Sub-Group A'), 'A')
  })

  test('builds table slots only from configured groups and sub-groups', () => {
    assert.deepEqual(
      officialLeagueSlots(tournament).map((slot) => [slot.key, slot.configured, slot.prefix]),
      [
        ['A', true, 'A'],
        ['BA', true, 'BA'],
        ['BB', true, 'BB'],
        ['BC', true, 'BC'],
        ['BD', true, 'BD'],
      ],
    )
    assert.deepEqual(officialLeagueSlots({ groups: [] }), [])
    assert.deepEqual(
      officialLeagueSlots({
        groups: [{ _id: 'group-b', name: 'Group B', hasSubGroups: true, subGroups: [] }],
      }),
      [],
    )
    assert.deepEqual(
      officialLeagueSlots({
        groups: [
          {
            _id: 'group-b',
            name: 'Group B',
            hasSubGroups: true,
            subGroups: [{ _id: 'sub-a', name: 'A' }],
          },
        ],
      }).map((slot) => slot.key),
      ['BA'],
    )
  })

  test('issues the next unused Team ID and does not fill a retired gap', () => {
    assert.equal(nextOfficialTeamId('A', []), 'A-1')
    assert.equal(nextOfficialTeamId('BA', ['BA-1', 'BA-2']), 'BA-3')
    assert.equal(nextOfficialTeamId('A', ['A-1', 'A-3']), 'A-4')
    assert.equal(nextOfficialTeamId('BD', ['BD-1', 'BD-2', 'BD-3', 'BD-4', 'BD-5', 'BD-6']), null)
  })

  test('does not treat an unknown group as an official league slot', () => {
    assert.equal(officialLeagueSlot(tournament, { groupId: 'missing' }), null)
    assert.equal(officialLeagueSlot({ groups: [{ _id: 'x', name: 'Group C', hasSubGroups: false, subGroups: [] }] }, { groupId: 'x' }), null)
  })
})
