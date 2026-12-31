import mongoose from 'mongoose'

const playerSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Player name is required.'],
      trim: true,
      maxlength: 120,
    },
    employeeId: {
      type: String,
      trim: true,
      set: (value) => (value === '' ? undefined : value),
    },
    department: {
      type: String,
      trim: true,
    },
    designation: {
      type: String,
      trim: true,
    },
    profileImage: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
)

playerSchema.index(
  { employeeId: 1 },
  {
    unique: true,
    sparse: true,
    name: 'player_employeeId_unique_sparse',
  },
)

playerSchema.index({ name: 1 }, { name: 'player_name_search' })

export const Player = mongoose.models.Player || mongoose.model('Player', playerSchema)
