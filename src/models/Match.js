import mongoose from 'mongoose'
import { MATCH_STATUS_VALUES, MATCH_STATUSES } from '../constants/statuses.js'

const matchSchema = new mongoose.Schema(
  {
    tournamentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tournament',
      required: [true, 'tournamentId is required.'],
    },
    matchNumber: {
      type: Number,
      required: [true, 'matchNumber is required.'],
      min: [1, 'matchNumber must be at least 1.'],
    },
    roundName: {
      type: String,
      trim: true,
    },
    matchType: {
      type: String,
      trim: true,
    },
    courtId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Court',
    },
    teamA: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      required: [true, 'teamA is required.'],
    },
    teamB: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      required: [true, 'teamB is required.'],
      validate: {
        validator(value) {
          return !this.teamA || !value || String(this.teamA) !== String(value)
        },
        message: 'A team cannot play against itself.',
      },
    },
    status: {
      type: String,
      enum: {
        values: MATCH_STATUS_VALUES,
        message: 'Invalid match status.',
      },
      default: MATCH_STATUSES.SCHEDULED,
    },
    winnerTeamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
    },
    matchDate: {
      type: Date,
    },
    startTime: {
      type: String,
      trim: true,
      match: [/^([01]\d|2[0-3]):[0-5]\d$/, 'startTime must use HH:mm format.'],
    },
    notes: {
      type: String,
      trim: true,
      maxlength: [500, 'Match notes cannot exceed 500 characters.'],
      default: '',
    },
    scheduledAt: {
      type: Date,
    },
    startedAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
    assignedScorekeeperId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    assignmentHistory: {
      type: [
        {
          courtId: { type: mongoose.Schema.Types.ObjectId, ref: 'Court' },
          assignedScorekeeperId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          assignedAt: { type: Date, default: Date.now },
          action: {
            type: String,
            enum: ['assigned', 'changed'],
            default: 'assigned',
          },
        },
      ],
      default: [],
    },
    seriesId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Series',
    },
    seriesMatchNumber: {
      type: Number,
      min: [1, 'seriesMatchNumber must be at least 1.'],
      max: [3, 'seriesMatchNumber cannot exceed 3.'],
    },
    teamATotalPoints: {
      type: Number,
      default: 0,
      min: [0, 'teamATotalPoints cannot be negative.'],
    },
    teamBTotalPoints: {
      type: Number,
      default: 0,
      min: [0, 'teamBTotalPoints cannot be negative.'],
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'createdBy is required.'],
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
)

matchSchema.path('winnerTeamId').validate(function validateWinner(value) {
  if (!value || !this.teamA || !this.teamB) {
    return true
  }

  const teamAId = this.teamA._id || this.teamA
  const teamBId = this.teamB._id || this.teamB
  return String(value) === String(teamAId) || String(value) === String(teamBId)
}, 'Winner must be one of the two teams in the match.')

matchSchema.index({ assignedScorekeeperId: 1, status: 1 }, { name: 'match_scorekeeper_status', sparse: true })
matchSchema.index({ tournamentId: 1, matchNumber: 1 }, { unique: true, name: 'match_tournament_matchNumber_unique' })
matchSchema.index({ tournamentId: 1, status: 1 }, { name: 'match_tournament_status' })
matchSchema.index({ tournamentId: 1, matchDate: 1, startTime: 1 }, { name: 'match_tournament_schedule' })
matchSchema.index(
  { courtId: 1, status: 1 },
  {
    name: 'match_court_status',
    sparse: true,
  },
)
matchSchema.index(
  { seriesId: 1, seriesMatchNumber: 1 },
  {
    unique: true,
    name: 'match_series_matchNumber_unique',
    partialFilterExpression: { seriesId: { $type: 'objectId' } },
  },
)

export const Match = mongoose.models.Match || mongoose.model('Match', matchSchema)
