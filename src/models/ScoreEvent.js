import mongoose from 'mongoose'
import {
  SCORE_EVENT_ACTION_VALUES,
  SCORE_EVENT_TYPE_VALUES,
  SCORE_EVENT_TYPES,
} from '../constants/scoring.js'

const scoreEventSchema = new mongoose.Schema(
  {
    tournamentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tournament',
      required: [true, 'tournamentId is required.'],
    },
    matchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Match',
      required: [true, 'matchId is required.'],
    },
    gameId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Game',
      required: [true, 'gameId is required.'],
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      required: [true, 'teamId is required.'],
    },
    playerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Player',
      required: [true, 'playerId is required.'],
    },
    pointNumber: {
      type: Number,
      required: [true, 'pointNumber is required.'],
      min: [1, 'pointNumber must be at least 1.'],
    },
    eventType: {
      type: String,
      required: [true, 'eventType is required.'],
      enum: {
        values: SCORE_EVENT_TYPE_VALUES,
        message: 'eventType must be point, undo, or correction.',
      },
    },
    action: {
      type: String,
      required: [true, 'action is required.'],
      enum: {
        values: SCORE_EVENT_ACTION_VALUES,
        message: 'Invalid score event action.',
      },
      validate: {
        validator(value) {
          const expectedActions = {
            [SCORE_EVENT_TYPES.POINT]: 'point_awarded',
            [SCORE_EVENT_TYPES.UNDO]: 'point_undone',
            [SCORE_EVENT_TYPES.CORRECTION]: 'point_corrected',
          }

          return !this.eventType || expectedActions[this.eventType] === value
        },
        message: 'Score event action must match the event type.',
      },
    },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'recordedBy is required.'],
    },
    recordedAt: {
      type: Date,
      default: Date.now,
    },
    correctionReason: {
      type: String,
      trim: true,
      maxlength: 500,
      required: [
        function requiredCorrectionReason() {
          return this.eventType === SCORE_EVENT_TYPES.CORRECTION
        },
        'Correction events require a correction reason.',
      ],
    },
    relatedEventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ScoreEvent',
      required: [
        function requiredRelatedEvent() {
          return this.eventType === SCORE_EVENT_TYPES.UNDO || this.eventType === SCORE_EVENT_TYPES.CORRECTION
        },
        'Undo and correction events must reference the original event.',
      ],
      validate: {
        validator(value) {
          if (this.eventType === SCORE_EVENT_TYPES.POINT) {
            return !value
          }

          return true
        },
        message: 'Point events cannot reference another score event.',
      },
    },
    clientEventId: {
      type: String,
      trim: true,
      maxlength: 80,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
)

scoreEventSchema.index(
  { matchId: 1, gameId: 1, recordedAt: 1 },
  { name: 'scoreEvent_match_game_recordedAt' },
)
scoreEventSchema.index({ playerId: 1, tournamentId: 1 }, { name: 'scoreEvent_player_tournament' })
scoreEventSchema.index(
  { relatedEventId: 1 },
  {
    unique: true,
    name: 'scoreEvent_relatedEvent_reversal_unique',
    partialFilterExpression: { eventType: { $in: ['undo', 'correction'] } },
  },
)
scoreEventSchema.index(
  { matchId: 1, clientEventId: 1 },
  {
    unique: true,
    name: 'scoreEvent_match_clientEvent_unique',
    partialFilterExpression: { clientEventId: { $type: 'string' } },
  },
)

export const ScoreEvent = mongoose.models.ScoreEvent || mongoose.model('ScoreEvent', scoreEventSchema)
