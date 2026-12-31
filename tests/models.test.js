import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import mongoose from 'mongoose'
import { USER_ROLES } from '../src/constants/roles.js'
import { DEFAULT_SCORING_CONFIG } from '../src/constants/scoring.js'
import { registerModels } from '../src/models/index.js'

async function getValidationError(document) {
  try {
    await document.validate()
    return undefined
  } catch (error) {
    return error
  }
}

const { User, Tournament, Player, Team, Match, Series, Game, ScoreEvent, QualificationEvent } = registerModels()

const userId = new mongoose.Types.ObjectId()
const tournamentId = new mongoose.Types.ObjectId()
const playerA = new mongoose.Types.ObjectId()
const playerB = new mongoose.Types.ObjectId()
const teamA = new mongoose.Types.ObjectId()
const teamB = new mongoose.Types.ObjectId()
const matchId = new mongoose.Types.ObjectId()
const gameId = new mongoose.Types.ObjectId()

describe('model registration', () => {
  test('loads every collection model', () => {
    assert.equal(User.modelName, 'User')
    assert.equal(Tournament.modelName, 'Tournament')
    assert.equal(Player.modelName, 'Player')
    assert.equal(Team.modelName, 'Team')
    assert.equal(Match.modelName, 'Match')
    assert.equal(Series.modelName, 'Series')
    assert.equal(Game.modelName, 'Game')
    assert.equal(ScoreEvent.modelName, 'ScoreEvent')
    assert.equal(QualificationEvent.modelName, 'QualificationEvent')
  })

  test('does not store a plain-text password field', () => {
    assert.equal(User.schema.path('password'), undefined)
    assert.ok(User.schema.path('passwordHash'))
    assert.equal(User.schema.path('passwordHash').options.select, false)
  })
})

describe('schema validation', () => {
  test('rejects an invalid user role', async () => {
    const user = new User({
      name: 'Admin',
      email: 'admin@example.com',
      passwordHash: 'salt:hash',
      role: 'owner',
    })

    const error = await getValidationError(user)
    assert.ok(error)
    assert.match(error.message, /Role must be one of/)
  })

  test('accepts a valid user without optional fields', async () => {
    const user = new User({
      name: 'Admin',
      email: 'admin@example.com',
      passwordHash: 'salt:hash',
      role: USER_ROLES.TOURNAMENT_ADMIN,
    })

    await user.validate()
  })

  test('applies tournament scoring defaults', async () => {
    const tournament = new Tournament({
      name: 'Club Open',
      startDate: new Date('2026-03-01'),
      endDate: new Date('2026-03-02'),
      venue: 'Main Hall',
      organizer: 'MNR',
      createdBy: userId,
    })

    await tournament.validate()
    assert.deepEqual(tournament.scoringConfig.toObject(), DEFAULT_SCORING_CONFIG)
  })

  test('rejects a tournament that ends before it starts', async () => {
    const tournament = new Tournament({
      name: 'Club Open',
      startDate: new Date('2026-03-02'),
      endDate: new Date('2026-03-01'),
      venue: 'Main Hall',
      organizer: 'MNR',
      createdBy: userId,
    })

    const error = await getValidationError(tournament)
    assert.ok(error)
    assert.match(error.message, /End date cannot be earlier/)
  })

  test('allows a player without optional identity fields', async () => {
    const player = new Player({ name: 'Asha Rao' })
    await player.validate()
    assert.equal(player.employeeId, undefined)
  })

  test('requires exactly two different players on a team', async () => {
    const missingPlayer = new Team({
      tournamentId,
      name: 'Court One',
      players: [playerA],
      createdBy: userId,
    })
    assert.match((await getValidationError(missingPlayer)).message, /exactly two players/)

    const samePlayer = new Team({
      tournamentId,
      name: 'Court One',
      players: [playerA, playerA],
      createdBy: userId,
    })
    assert.match((await getValidationError(samePlayer)).message, /two different players/)

    const validTeam = new Team({
      tournamentId,
      name: 'Court One',
      players: [playerA, playerB],
      createdBy: userId,
    })
    await validTeam.validate()

    const invalidLeader = new Team({
      tournamentId,
      name: 'Court One',
      players: [playerA, playerB],
      leaderPlayerId: userId,
      createdBy: userId,
    })
    assert.match((await getValidationError(invalidLeader)).message, /Team leader must be one of the two players/)
  })

  test('prevents a team from playing against itself', async () => {
    const match = new Match({
      tournamentId,
      matchNumber: 1,
      teamA,
      teamB: teamA,
      createdBy: userId,
    })

    assert.match((await getValidationError(match)).message, /cannot play against itself/)
  })

  test('accepts two different teams in a match', async () => {
    const match = new Match({
      tournamentId,
      matchNumber: 1,
      teamA,
      teamB,
      createdBy: userId,
    })

    await match.validate()
    assert.equal(match.courtId, undefined)
  })

  test('stores the official tournament scoring configuration', async () => {
    const tournament = new Tournament({
      name: 'Club Open',
      startDate: new Date('2026-03-01'),
      endDate: new Date('2026-03-02'),
      venue: 'Main Hall',
      organizer: 'MNR',
      createdBy: userId,
      scoringConfig: {
        bestOf: 5,
        pointsPerGame: 21,
        winByTwo: true,
        maximumPoints: 30,
      },
    })

    await tournament.validate()
    assert.equal(tournament.scoringConfig.bestOf, 3)
    assert.equal(tournament.scoringConfig.pointsPerGame, 15)
    assert.equal(tournament.scoringConfig.maximumPoints, 15)
  })

  test('does not store an independent player point total', () => {
    assert.equal(Player.schema.path('points'), undefined)
    assert.equal(Player.schema.path('totalPoints'), undefined)
    assert.equal(Player.schema.path('individualPoints'), undefined)
  })

  test('prevents a duplicate game number at the schema index level', () => {
    const indexes = Game.schema.indexes()
    const uniqueGameIndex = indexes.find(([, options]) => options.name === 'game_match_gameNumber_unique')

    assert.deepEqual(uniqueGameIndex[0], { matchId: 1, gameNumber: 1 })
    assert.equal(uniqueGameIndex[1].unique, true)
  })

  test('requires undo and correction events to stay auditable', async () => {
    const undo = new ScoreEvent({
      tournamentId,
      matchId,
      gameId,
      teamId: teamA,
      playerId: playerA,
      pointNumber: 1,
      eventType: 'undo',
      action: 'point_undone',
      recordedBy: userId,
    })

    assert.match((await getValidationError(undo)).message, /reference the original event/)

    const correction = new ScoreEvent({
      tournamentId,
      matchId,
      gameId,
      teamId: teamA,
      playerId: playerA,
      pointNumber: 1,
      eventType: 'correction',
      action: 'point_corrected',
      relatedEventId: new mongoose.Types.ObjectId(),
      recordedBy: userId,
    })

    assert.match((await getValidationError(correction)).message, /correction reason/)

    const mismatchedAction = new ScoreEvent({
      tournamentId,
      matchId,
      gameId,
      teamId: teamA,
      playerId: playerA,
      pointNumber: 1,
      eventType: 'point',
      action: 'point_undone',
      recordedBy: userId,
    })

    assert.match((await getValidationError(mismatchedAction)).message, /action must match/)
  })
})
