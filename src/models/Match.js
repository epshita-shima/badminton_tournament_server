import mongoose from 'mongoose'
import { MATCH_STATUS_VALUES, MATCH_STATUSES } from '../constants/statuses.js'

const matchSchema = new mongoose.Schema(
  {
    tournamentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tournament',
      required: [true, 'tournamentId is required.'],
    },
    // Optional: ids of a group, and its sub-group, stored on this match's tournament.
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    subGroupId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    matchNumber: {
      type: String,
      required: [true, 'matchNumber is required.'],
      trim: true,
      validate: {
        validator(value) {
          const matchNumber = String(value ?? '').trim()
          return Boolean(matchNumber) && /^[A-Za-z0-9 -]+$/.test(matchNumber)
        },
        message: 'matchNumber may contain letters, numbers, spaces, and hyphens only.',
      },
    },
    roundName: {
      type: String,
      trim: true,
    },
    matchType: {
      type: String,
      trim: true,
    },
    stage: {
      type: String,
      enum: {
        values: ['league', 'knockout'],
        message: 'Match stage must be league or knockout.',
      },
    },
    durationMinutes: {
      type: Number,
      min: [1, 'Match duration must be at least 1 minute.'],
      max: [240, 'Match duration cannot exceed 240 minutes.'],
    },
    teamAPlaceholder: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    teamBPlaceholder: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    bracketKey: {
      type: String,
      trim: true,
    },
    fixtureKey: {
      type: String,
      trim: true,
    },
    teamASource: {
      kind: {
        type: String,
        enum: ['seed', 'winner', 'loser'],
      },
      position: Number,
      slotKey: String,
      fixtureKey: String,
    },
    teamBSource: {
      kind: {
        type: String,
        enum: ['seed', 'winner', 'loser'],
      },
      position: Number,
      slotKey: String,
      fixtureKey: String,
    },
    progressionConflict: {
      type: Boolean,
      default: false,
    },
    progressionConflictMessage: {
      type: String,
      trim: true,
      maxlength: 300,
      default: '',
    },
    courtId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Court',
    },
    teamA: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
    },
    teamB: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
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

matchSchema.pre('validate', function validateParticipants() {
  const knockout = this.stage === 'knockout'
  if (!this.teamA && !(knockout && this.teamAPlaceholder)) {
    this.invalidate('teamA', 'Team-1 is required.')
  }
  if (!this.teamB && !(knockout && this.teamBPlaceholder)) {
    this.invalidate('teamB', 'Team-2 is required.')
  }
})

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
matchSchema.index(
  { tournamentId: 1, bracketKey: 1, fixtureKey: 1 },
  {
    unique: true,
    name: 'match_tournament_bracket_fixture_unique',
    partialFilterExpression: { bracketKey: { $type: 'string' }, fixtureKey: { $type: 'string' } },
  },
)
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
