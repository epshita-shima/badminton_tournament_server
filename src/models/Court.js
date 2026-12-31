import mongoose from 'mongoose'
import { COURT_STATUS_VALUES, COURT_STATUSES } from '../constants/statuses.js'

const courtSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Court name is required.'],
      trim: true,
      maxlength: [80, 'Court name cannot exceed 80 characters.'],
    },
    code: {
      type: String,
      required: [true, 'Court code is required.'],
      trim: true,
      uppercase: true,
      maxlength: [20, 'Court code cannot exceed 20 characters.'],
      match: [/^[A-Z0-9][A-Z0-9-]{0,19}$/, 'Court code must use letters, numbers, or hyphens.'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [300, 'Court description cannot exceed 300 characters.'],
      default: '',
    },
    status: {
      type: String,
      enum: {
        values: COURT_STATUS_VALUES,
        message: 'Invalid court status.',
      },
      default: COURT_STATUSES.ACTIVE,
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

courtSchema.index({ code: 1 }, { unique: true, name: 'court_code_unique' })
courtSchema.index({ status: 1, name: 1 }, { name: 'court_status_name' })

export const Court = mongoose.models.Court || mongoose.model('Court', courtSchema)
