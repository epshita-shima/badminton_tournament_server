import mongoose from 'mongoose'
import { TEAM_QUALIFICATION_STATUS_VALUES } from '../constants/statuses.js'

const qualificationEventSchema = new mongoose.Schema(
  {
    tournamentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tournament',
      required: [true, 'tournamentId is required.'],
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      required: [true, 'teamId is required.'],
    },
    previousStatus: {
      type: String,
      enum: {
        values: TEAM_QUALIFICATION_STATUS_VALUES,
        message: 'Invalid previous qualification status.',
      },
      required: [true, 'previousStatus is required.'],
    },
    newStatus: {
      type: String,
      enum: {
        values: TEAM_QUALIFICATION_STATUS_VALUES,
        message: 'Invalid new qualification status.',
      },
      required: [true, 'newStatus is required.'],
    },
    action: {
      type: String,
      enum: {
        values: ['status_changed', 'status_restored'],
        message: 'Invalid qualification action.',
      },
      required: [true, 'action is required.'],
    },
    reason: {
      type: String,
      trim: true,
      maxlength: [500, 'Reason cannot exceed 500 characters.'],
      default: '',
    },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'changedBy is required.'],
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
)

qualificationEventSchema.index(
  { tournamentId: 1, teamId: 1, changedAt: -1 },
  { name: 'qualification_tournament_team_changedAt' },
)
qualificationEventSchema.index({ tournamentId: 1, changedAt: -1 }, { name: 'qualification_tournament_changedAt' })

export const QualificationEvent =
  mongoose.models.QualificationEvent || mongoose.model('QualificationEvent', qualificationEventSchema)
