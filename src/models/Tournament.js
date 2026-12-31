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

  if (
    this.registrationStartDate &&
    this.registrationEndDate &&
    this.registrationStartDate > this.registrationEndDate
  ) {
    this.invalidate('registrationEndDate', 'Registration start date must not be after registration end date.')
  }

  if (this.registrationEndDate && this.startDate && this.registrationEndDate > this.startDate) {
    this.invalidate('registrationEndDate', 'Registration end date must not be after the tournament date.')
  }
})

tournamentSchema.index({ assignedAdminIds: 1 }, { name: 'tournament_assigned_admins' })
tournamentSchema.index({ name: 1 }, { name: 'tournament_name' })

export const Tournament = mongoose.models.Tournament || mongoose.model('Tournament', tournamentSchema)
