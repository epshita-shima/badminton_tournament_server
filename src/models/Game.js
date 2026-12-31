import mongoose from 'mongoose'
import { GAME_STATUS_VALUES, GAME_STATUSES } from '../constants/statuses.js'

const gameSchema = new mongoose.Schema(
  {
    matchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Match',
      required: [true, 'matchId is required.'],
    },
    gameNumber: {
      type: Number,
      required: [true, 'gameNumber is required.'],
      min: [1, 'gameNumber must be at least 1.'],
    },
    teamAScore: {
      type: Number,
      default: 0,
      min: [0, 'teamAScore cannot be negative.'],
    },
    teamBScore: {
      type: Number,
      default: 0,
      min: [0, 'teamBScore cannot be negative.'],
    },
    winnerTeamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
    },
    status: {
      type: String,
      enum: {
        values: GAME_STATUS_VALUES,
        message: 'Invalid game status.',
      },
      default: GAME_STATUSES.PENDING,
    },
    autoAwarded: {
      type: Boolean,
      default: false,
    },
    startedAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
)

gameSchema.index({ matchId: 1, gameNumber: 1 }, { unique: true, name: 'game_match_gameNumber_unique' })

export const Game = mongoose.models.Game || mongoose.model('Game', gameSchema)
