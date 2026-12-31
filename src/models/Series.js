import mongoose from 'mongoose'
import { SERIES_STATUS_VALUES, SERIES_STATUSES } from '../constants/statuses.js'

const seriesSchema = new mongoose.Schema(
  {
    tournamentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tournament',
      required: [true, 'tournamentId is required.'],
    },
    seriesNumber: {
      type: Number,
      required: [true, 'seriesNumber is required.'],
      min: [1, 'seriesNumber must be at least 1.'],
    },
    courtId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Court',
      required: [true, 'courtId is required.'],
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
    matchIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Match' }],
      validate: {
        validator(value) {
          return !value || value.length === 0 || value.length === 3
        },
        message: 'A series must contain exactly three matches.',
      },
      default: [],
    },
    status: {
      type: String,
      enum: {
        values: SERIES_STATUS_VALUES,
        message: 'Invalid series status.',
      },
      default: SERIES_STATUSES.SCHEDULED,
    },
    teamAMatchWins: {
      type: Number,
      default: 0,
      min: [0, 'teamAMatchWins cannot be negative.'],
    },
    teamBMatchWins: {
      type: Number,
      default: 0,
      min: [0, 'teamBMatchWins cannot be negative.'],
    },
    winnerTeamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
    },
    teamATournamentPoints: {
      type: Number,
      default: 0,
      min: [0, 'teamATournamentPoints cannot be negative.'],
    },
    teamBTournamentPoints: {
      type: Number,
      default: 0,
      min: [0, 'teamBTournamentPoints cannot be negative.'],
    },
    assignedScorekeeperId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    matchDate: {
      type: Date,
    },
    startTime: {
      type: String,
      trim: true,
      match: [/^([01]\d|2[0-3]):[0-5]\d$/, 'startTime must use HH:mm format.'],
    },
    startedAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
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

seriesSchema.path('winnerTeamId').validate(function validateWinner(value) {
  if (!value || !this.teamA || !this.teamB) {
    return true
  }

  const teamAId = this.teamA._id || this.teamA
  const teamBId = this.teamB._id || this.teamB
  return String(value) === String(teamAId) || String(value) === String(teamBId)
}, 'Winner must be one of the two teams in the series.')

seriesSchema.index({ tournamentId: 1, seriesNumber: 1 }, { unique: true, name: 'series_tournament_seriesNumber_unique' })
seriesSchema.index({ tournamentId: 1, status: 1 }, { name: 'series_tournament_status' })
seriesSchema.index({ courtId: 1, status: 1 }, { name: 'series_court_status' })
seriesSchema.index({ teamA: 1, teamB: 1, status: 1 }, { name: 'series_teams_status' })

export const Series = mongoose.models.Series || mongoose.model('Series', seriesSchema)
