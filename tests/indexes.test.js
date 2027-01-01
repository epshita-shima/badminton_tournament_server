import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { getModelIndexes } from '../src/models/index.js'

function hasIndex(indexes, fields, options = {}) {
  return indexes.some(([indexFields, indexOptions]) => {
    const fieldsMatch = Object.entries(fields).every(([key, value]) => indexFields[key] === value)
    const optionsMatch = Object.entries(options).every(([key, value]) => indexOptions[key] === value)
    return fieldsMatch && optionsMatch
  })
}

describe('required indexes', () => {
  test('defines lookup and uniqueness indexes', () => {
    const indexes = getModelIndexes()

    assert.equal(hasIndex(indexes.User, { email: 1 }, { unique: true }), true)
    assert.equal(hasIndex(indexes.Player, { employeeId: 1 }, { unique: true, sparse: true }), true)
    assert.equal(hasIndex(indexes.Tournament, { status: 1 }), true)
    assert.equal(hasIndex(indexes.Team, { tournamentId: 1 }), true)
    assert.equal(hasIndex(indexes.Team, { tournamentId: 1, qualificationStatus: 1 }), true)
    assert.equal(hasIndex(indexes.QualificationEvent, { tournamentId: 1, teamId: 1, changedAt: -1 }), true)
    assert.equal(hasIndex(indexes.Team, { players: 1 }), true)
    assert.equal(
      hasIndex(indexes.Team, { tournamentId: 1, players: 1 }, { unique: true }),
      true,
    )
    assert.equal(hasIndex(indexes.Match, { tournamentId: 1, matchNumber: 1 }, { unique: true }), true)
    assert.equal(
      hasIndex(indexes.Match, { tournamentId: 1, bracketKey: 1, fixtureKey: 1 }, { unique: true }),
      true,
    )
    assert.equal(hasIndex(indexes.Match, { tournamentId: 1, status: 1 }), true)
    assert.equal(hasIndex(indexes.Match, { courtId: 1, status: 1 }, { sparse: true }), true)
    assert.equal(hasIndex(indexes.Series, { tournamentId: 1, seriesNumber: 1 }, { unique: true }), true)
    assert.equal(hasIndex(indexes.Series, { courtId: 1, status: 1 }), true)
    assert.equal(hasIndex(indexes.Court, { code: 1 }, { unique: true }), true)
    assert.equal(hasIndex(indexes.Game, { matchId: 1, gameNumber: 1 }, { unique: true }), true)
    assert.equal(hasIndex(indexes.ScoreEvent, { matchId: 1, gameId: 1, recordedAt: 1 }), true)
    assert.equal(hasIndex(indexes.ScoreEvent, { playerId: 1, tournamentId: 1 }), true)
    assert.equal(hasIndex(indexes.ScoreEvent, { relatedEventId: 1 }, { unique: true }), true)
    assert.equal(hasIndex(indexes.ScoreEvent, { matchId: 1, clientEventId: 1 }, { unique: true }), true)
  })
})
