import { AppError } from '../utils/AppError.js'
import { isValidObjectId } from '../utils/objectId.js'

export function assertValidObjectId(value, fieldName = 'id') {
  if (!isValidObjectId(value)) {
    throw new AppError(`Invalid ${fieldName}.`, 400)
  }

  return value
}

export function validateObjectIdParam(paramName = 'id') {
  return (req, _res, next) => {
    try {
      assertValidObjectId(req.params[paramName], paramName)
      next()
    } catch (error) {
      next(error)
    }
  }
}
