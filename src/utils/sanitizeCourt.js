export function toPublicCourt(court) {
  if (!court) {
    return null
  }

  return {
    id: String(court._id || court.id),
    name: court.name,
    code: court.code,
    description: court.description || '',
    status: court.status,
    createdBy: court.createdBy
      ? {
          id: String(court.createdBy._id || court.createdBy),
          name: court.createdBy.name || null,
        }
      : null,
    createdAt: court.createdAt,
    updatedAt: court.updatedAt,
  }
}
