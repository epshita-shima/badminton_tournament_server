import mongoose from 'mongoose'
import {
  TEAM_QUALIFICATION_STATUS_VALUES,
  TEAM_QUALIFICATION_STATUSES,
  TEAM_REGISTRATION_STATUS_VALUES,
  TEAM_REGISTRATION_STATUSES,
} from '../constants/statuses.js'

const teamSchema = new mongoose.Schema(
  {
    tournamentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tournament',
      required: [true, 'tournamentId is required.'],
    },
    name: {
      type: String,
      required: [true, 'Team name is required.'],
      trim: true,
      maxlength: 120,
    },
    shortName: {
      type: String,
      trim: true,
      maxlength: 40,
    },
    players: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Player',
          required: true,
        },
      ],
      validate: [
        {
          validator(players) {
            return Array.isArray(players) && players.length === 2
          },
          message: 'A team must contain exactly two players.',
        },
        {
          validator(players) {
            if (!Array.isArray(players) || players.length !== 2) {
              return true
            }

            return String(players[0]) !== String(players[1])
          },
          message: 'A team must contain two different players.',
        },
      ],
    },
    leaderPlayerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Player',
      default: null,
    },
    // Optional: ids of a group, and its sub-group, stored on this team's tournament.
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    subGroupId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    // Official league identifier such as A-1 or BA-3. Separate from the MongoDB _id.
    officialTeamId: {
      type: String,
      trim: true,
      maxlength: 8,
    },
    previousOfficialTeamIds: {
      type: [String],
      default: [],
    },
    registrationStatus: {
      type: String,
      enum: {
        values: TEAM_REGISTRATION_STATUS_VALUES,
        message: 'Invalid team registration status.',
      },
      default: TEAM_REGISTRATION_STATUSES.REGISTERED,
    },
    qualificationStatus: {
      type: String,
      enum: {
        values: TEAM_QUALIFICATION_STATUS_VALUES,
        message: 'Invalid team qualification status.',
      },
      default: TEAM_QUALIFICATION_STATUSES.PENDING,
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

teamSchema.pre('validate', function validateLeader() {
  if (!this.leaderPlayerId) {
    return
  }

  const roster = (this.players || []).map((player) => String(player))
  if (!roster.includes(String(this.leaderPlayerId))) {
    this.invalidate('leaderPlayerId', 'Team leader must be one of the two players on the team.')
  }
})

teamSchema.index({ tournamentId: 1 }, { name: 'team_tournamentId' })
teamSchema.index(
  { tournamentId: 1, officialTeamId: 1 },
  {
    unique: true,
    name: 'team_tournament_officialTeamId_unique',
    partialFilterExpression: { officialTeamId: { $type: 'string' } },
  },
)
teamSchema.index({ tournamentId: 1, qualificationStatus: 1 }, { name: 'team_tournament_qualification' })
teamSchema.index({ players: 1 }, { name: 'team_players' })
teamSchema.index(
  { tournamentId: 1, players: 1 },
  {
    unique: true,
    name: 'team_tournament_player_registered_unique',
    partialFilterExpression: { registrationStatus: 'registered' },
  },
)

export const Team = mongoose.models.Team || mongoose.model('Team', teamSchema)
