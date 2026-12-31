import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SCORING_CONFIG } from '../src/constants/scoring.js'
import {
  assertPointAllowed,
  gamesNeededToWin,
  getGameWinnerSide,
  isGameComplete,
  resolveScoringConfig,
} from '../src/services/scoringRules.js'

describe('scoring rules', () => {
  test('uses the official first-to-15 scoring configuration', () => {
    const config = resolveScoringConfig({
      bestOf: 5,
      pointsPerGame: 21,
      winByTwo: true,
      maximumPoints: 30,
    })
    assert.equal(config.bestOf, DEFAULT_SCORING_CONFIG.bestOf)
    assert.equal(config.pointsPerGame, 15)
    assert.equal(config.winBy, 1)
    assert.equal(config.maximumPoints, 15)
    assert.equal(gamesNeededToWin(config.bestOf), 2)
  })

  test('completes a set as soon as either team reaches 15', () => {
    const config = resolveScoringConfig()
    assert.equal(isGameComplete(15, 0, config), true)
    assert.equal(isGameComplete(15, 10, config), true)
    assert.equal(isGameComplete(15, 14, config), true)
    assert.equal(isGameComplete(14, 15, config), true)
    assert.equal(isGameComplete(14, 14, config), false)
    assert.equal(getGameWinnerSide(15, 14, config), 'A')
    assert.equal(getGameWinnerSide(14, 15, config), 'B')
  })

  test('rejects scoring after a set reaches 15', () => {
    const config = resolveScoringConfig()
    assert.throws(() => assertPointAllowed(15, 14, config), /already complete/)
    assert.throws(() => assertPointAllowed(15, 15, config), /cannot exceed 15|already complete/)
  })
})
