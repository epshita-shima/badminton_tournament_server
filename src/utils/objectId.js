import mongoose from 'mongoose'

export function isValidObjectId(value) {
  return mongoose.Types.ObjectId.isValid(value) && String(new mongoose.Types.ObjectId(value)) === String(value)
}

export function toObjectId(value) {
  return new mongoose.Types.ObjectId(value)
}

export function idsAreEqual(left, right) {
  if (!left || !right) {
    return false
  }

  return String(left) === String(right)
}
