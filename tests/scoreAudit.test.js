import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import mongoose from 'mongoose'
import {
  assertReversalAgainstHistory,
  derivePlayerPoints,
  deriveScoreboard,
  deriveTeamScore,
} from '../src/services/scoreAuditService.js'
import { assertExactlyTwoDifferentPlayers, teamOccupiesRoster } from '../src/services/teamValidationService.js'
import { assertTwoDifferentTeams } from '../src/services/matchValidationService.js'
import { buildPlayerSearchFilter } from '../src/services/playerQueryService.js'

const playerA = new mongoose.Types.ObjectId()
const playerB = new mongoose.Types.ObjectId()
const teamA = new mongoose.Types.ObjectId()
const teamB = new mongoose.Types.ObjectId()

describe('score audit', () => {
  test('derives one team point and one player point from a rally', () => {
    const pointId = new mongoose.Types.ObjectId()
    const events = [
      {
        _id: pointId,
        eventType: 'point',
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:00Z'),
      },
    ]

    assert.equal(derivePlayerPoints(events, playerA), 1)
    assert.equal(deriveTeamScore(events, teamA), 1)
    assert.equal(derivePlayerPoints(events, playerB), 0)
  })

  test('keeps the original event when an undo is recorded', () => {
    const pointId = new mongoose.Types.ObjectId()
    const events = [
      {
        _id: pointId,
        eventType: 'point',
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:00Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        eventType: 'undo',
        relatedEventId: pointId,
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:05Z'),
      },
    ]

    const scoreboard = deriveScoreboard(events)
    assert.equal(events.length, 2)
    assert.equal(scoreboard.activeEvents.length, 0)
    assert.equal(derivePlayerPoints(events, playerA), 0)
    assert.equal(deriveTeamScore(events, teamA), 0)
  })

  test('does not let a repeated undo corrupt the score', () => {
    const pointId = new mongoose.Types.ObjectId()
    const matchId = new mongoose.Types.ObjectId()
    const gameId = new mongoose.Types.ObjectId()
    const events = [
      {
        _id: pointId,
        eventType: 'point',
        matchId,
        gameId,
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:00Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        eventType: 'undo',
        relatedEventId: pointId,
        matchId,
        gameId,
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:05Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        eventType: 'undo',
        relatedEventId: pointId,
        matchId,
        gameId,
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:06Z'),
      },
    ]

    assert.equal(derivePlayerPoints(events, playerA), 0)
    assert.equal(deriveTeamScore(events, teamA), 0)
    assert.throws(
      () =>
        assertReversalAgainstHistory({
          events: events.slice(0, 2),
          eventType: 'undo',
          relatedEventId: pointId,
          matchId,
          gameId,
        }),
      /more than once/,
    )
  })

  test('rejects undo of an unrelated or already inactive event', () => {
    const pointId = new mongoose.Types.ObjectId()
    const otherPointId = new mongoose.Types.ObjectId()
    const matchId = new mongoose.Types.ObjectId()
    const gameId = new mongoose.Types.ObjectId()
    const events = [
      {
        _id: pointId,
        eventType: 'point',
        matchId,
        gameId,
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:00Z'),
      },
    ]

    assert.throws(
      () =>
        assertReversalAgainstHistory({
          events,
          eventType: 'undo',
          relatedEventId: otherPointId,
          matchId,
          gameId,
        }),
      /does not exist/,
    )
  })

  test('keeps correction history and applies the corrected player and team', () => {
    const pointId = new mongoose.Types.ObjectId()
    const correctionId = new mongoose.Types.ObjectId()
    const events = [
      {
        _id: pointId,
        eventType: 'point',
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:00Z'),
      },
      {
        _id: correctionId,
        eventType: 'correction',
        relatedEventId: pointId,
        correctionReason: 'Wrong player selected',
        playerId: playerB,
        teamId: teamB,
        recordedAt: new Date('2026-03-01T10:00:08Z'),
      },
    ]

    const scoreboard = deriveScoreboard(events)
    assert.equal(events.length, 2)
    assert.equal(scoreboard.activeEvents.length, 1)
    assert.equal(String(scoreboard.activeEvents[0]._id), String(correctionId))
    assert.equal(derivePlayerPoints(events, playerA), 0)
    assert.equal(derivePlayerPoints(events, playerB), 1)
    assert.equal(deriveTeamScore(events, teamA), 0)
    assert.equal(deriveTeamScore(events, teamB), 1)
  })

  test('ignores an undo recorded before its point when replaying history', () => {
    const pointId = new mongoose.Types.ObjectId()
    const events = [
      {
        _id: new mongoose.Types.ObjectId(),
        eventType: 'undo',
        relatedEventId: pointId,
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T09:59:00Z'),
      },
      {
        _id: pointId,
        eventType: 'point',
        playerId: playerA,
        teamId: teamA,
        recordedAt: new Date('2026-03-01T10:00:00Z'),
      },
    ]

    assert.equal(derivePlayerPoints(events, playerA), 1)
    assert.equal(deriveTeamScore(events, teamA), 1)
  })
})

describe('foundation validation helpers', () => {
  test('requires exactly two different players', () => {
    assert.throws(() => assertExactlyTwoDifferentPlayers([playerA]), /exactly two players/)
    assert.throws(() => assertExactlyTwoDifferentPlayers([playerA, playerA]), /two different players/)
    assert.doesNotThrow(() => assertExactlyTwoDifferentPlayers([playerA, playerB]))
  })

  test('requires two different teams', () => {
    assert.throws(() => assertTwoDifferentTeams(teamA, teamA), /cannot play against itself/)
    assert.doesNotThrow(() => assertTwoDifferentTeams(teamA, teamB))
  })

  test('builds a searchable player filter without making optional fields required', () => {
    const filter = buildPlayerSearchFilter({ search: 'ra.' })
    assert.equal(filter.$or[0].name.$regex, 'ra\\.')
  })

  test('treats only registered teams as occupying a tournament roster', () => {
    assert.equal(teamOccupiesRoster('registered'), true)
    assert.equal(teamOccupiesRoster('withdrawn'), false)
    assert.equal(teamOccupiesRoster('disqualified'), false)
  })
})
