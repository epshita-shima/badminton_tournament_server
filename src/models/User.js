import mongoose from 'mongoose'
import { USER_ROLE_VALUES } from '../constants/roles.js'

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required.'],
      trim: true,
      maxlength: 120,
    },
    email: {
      type: String,
      required: [true, 'Email is required.'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email must be valid.'],
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required.'],
      select: false,
    },
    role: {
      type: String,
      required: [true, 'Role is required.'],
      enum: {
        values: USER_ROLE_VALUES,
        message: 'Role must be one of: super_admin, tournament_admin, scorekeeper, viewer.',
      },
    },
    employeeId: {
      type: String,
      trim: true,
      set: (value) => (value === '' ? undefined : value),
    },
    profileImage: {
      type: String,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    lastLoginAt: {
      type: Date,
    },
    authorizedTournamentIds: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Tournament',
        },
      ],
      default: [],
    },
    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
)

userSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash
    return ret
  },
})

export const User = mongoose.models.User || mongoose.model('User', userSchema)
