import mongoose from 'mongoose'
import { DEFAULT_SCORING_CONFIG, SCORING_SYSTEMS } from '../constants/scoring.js'
import { TOURNAMENT_STATUS_VALUES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { validateScoringConfig } from '../services/scoringConfigService.js'

const scoringConfigSchema = new mongoose.Schema(
  {
    bestOf: {
      type: Number,
      default: DEFAULT_SCORING_CONFIG.bestOf,
      min: [1, 'bestOf must be at least 1.'],
    },
    pointsPerGame: {
      type: Number,
      default: DEFAULT_SCORING_CONFIG.pointsPerGame,
      min: [1, 'pointsPerGame must be at least 1.'],
    },
    winByTwo: {
      type: Boolean,
      default: DEFAULT_SCORING_CONFIG.winByTwo,
    },
    winBy: {
      type: Number,
      default: DEFAULT_SCORING_CONFIG.winBy,
      min: [1, 'winBy must be at least 1.'],
    },
    maximumPoints: {
      type: Number,
      default: DEFAULT_SCORING_CONFIG.maximumPoints,
      min: [1, 'maximumPoints must be at least 1.'],
    },
    scoringSystem: {
      type: String,
      default: DEFAULT_SCORING_CONFIG.scoringSystem,
      enum: {
        values: [SCORING_SYSTEMS.RALLY_POINT],
        message: 'scoringSystem must be rally_point.',
      },
    },
  },
  { _id: false },
)

const groupName = {
  type: String,
  required: [true, 'Group name is required.'],
  trim: true,
  maxlength: 60,
}

const tournamentGroupSchema = new mongoose.Schema({
  name: groupName,
  hasSubGroups: {
    type: Boolean,
    default: false,
  },
  subGroups: {
    type: [new mongoose.Schema({ name: groupName })],
    default: [],
  },
})

const tournamentSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Tournament name is required.'],
      trim: true,
      maxlength: 160,
    },
    shortName: {
      type: String,
      trim: true,
      maxlength: 40,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    logo: {
      type: String,
      trim: true,
    },
    bannerUrl: {
      type: String,
      trim: true,
    },
    startDate: {
      type: Date,
      required: [true, 'Start date is required.'],
    },
    endDate: {
      type: Date,
      validate: {
        validator(value) {
          return !value || !this.startDate || value >= this.startDate
        },
        message: 'End date cannot be earlier than start date.',
      },
    },
    // Historical only: no longer collected, shown, or used to open and close registration.
    registrationStartDate: {
      type: Date,
    },
    registrationEndDate: {
      type: Date,
    },
    venue: {
      type: String,
      required: [true, 'Venue is required.'],
      trim: true,
    },
    organizer: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: {
        values: TOURNAMENT_STATUS_VALUES,
        message: 'Invalid tournament status.',
      },
      default: TOURNAMENT_STATUSES.DRAFT,
      index: true,
    },
    scoringConfig: {
      type: scoringConfigSchema,
      default: () => ({ ...DEFAULT_SCORING_CONFIG }),
    },
    // Divisions such as "Group A". Teams and matches refer to them by groupId and subGroupId.
    groups: {
      type: [tournamentGroupSchema],
      default: [],
    },
    // Raised by every group change or assignment so that concurrent ones cannot overlap.
    groupRevision: {
      type: Number,
    },
    // Official Team IDs that must not be issued again after a move or removal.
    retiredOfficialTeamIds: {
      type: [String],
      default: [],
    },
    // Per-slot qualification counts. Empty means the current official defaults are used.
    qualificationRules: {
      type: [
        new mongoose.Schema(
          {
            groupId: { type: mongoose.Schema.Types.ObjectId, required: true },
            subGroupId: { type: mongoose.Schema.Types.ObjectId, default: null },
            qualifyCount: { type: Number, required: true, min: 0 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    qualificationTieResolutions: {
      type: [
        new mongoose.Schema(
          {
            groupId: { type: mongoose.Schema.Types.ObjectId, required: true },
            subGroupId: { type: mongoose.Schema.Types.ObjectId, default: null },
            teamIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
            reason: { type: String, trim: true, maxlength: 500, required: true },
            resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
            resolvedAt: { type: Date, default: Date.now },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    qualificationRevision: {
      type: Number,
      default: 0,
    },
    matchNumberStart: {
      type: Number,
      default: 1,
      min: [1, 'Match number start must be at least 1.'],
    },
    defaultMatchDurationMinutes: {
      type: Number,
      default: 45,
      min: [1, 'Default match duration must be at least 1 minute.'],
      max: [240, 'Default match duration cannot exceed 240 minutes.'],
    },
    assignedAdminIds: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
      ],
      default: [],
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

tournamentSchema.pre('validate', function validateTournament() {
  this.scoringConfig = { ...DEFAULT_SCORING_CONFIG }

  try {
    validateScoringConfig(this.scoringConfig)
  } catch (error) {
    this.invalidate('scoringConfig', error.message)
  }
})

tournamentSchema.index({ assignedAdminIds: 1 }, { name: 'tournament_assigned_admins' })
tournamentSchema.index({ name: 1 }, { name: 'tournament_name' })

export const Tournament = mongoose.models.Tournament || mongoose.model('Tournament', tournamentSchema)
