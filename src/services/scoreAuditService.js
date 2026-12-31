import { SCORE_EVENT_TYPES } from '../constants/scoring.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'

const SCORING_EVENT_TYPES = new Set([SCORE_EVENT_TYPES.POINT, SCORE_EVENT_TYPES.CORRECTION])

function sortEvents(events) {
  return [...events].sort((left, right) => {
    const timeDifference = new Date(left.recordedAt) - new Date(right.recordedAt)
    if (timeDifference !== 0) {
      return timeDifference
    }

    return String(left._id).localeCompare(String(right._id))
  })
}

function isScoringEvent(event) {
  return SCORING_EVENT_TYPES.has(event?.eventType)
}

export function getActivePointEvents(events = []) {
  const activeById = new Map()

  for (const event of sortEvents(events)) {
    if (event.eventType === SCORE_EVENT_TYPES.POINT) {
      activeById.set(String(event._id), event)
      continue
    }

    if (event.eventType === SCORE_EVENT_TYPES.UNDO || event.eventType === SCORE_EVENT_TYPES.CORRECTION) {
      const relatedId = event.relatedEventId ? String(event.relatedEventId) : ''
      const relatedEvent = activeById.get(relatedId)

      if (!relatedEvent || !isScoringEvent(relatedEvent)) {
        continue
      }

      activeById.delete(relatedId)

      if (event.eventType === SCORE_EVENT_TYPES.CORRECTION) {
        activeById.set(String(event._id), event)
      }
    }
  }

  return [...activeById.values()]
}

export function derivePlayerPoints(events = [], playerId) {
  return getActivePointEvents(events).filter((event) => idsAreEqual(event.playerId, playerId)).length
}

export function deriveTeamScore(events = [], teamId) {
  return getActivePointEvents(events).filter((event) => idsAreEqual(event.teamId, teamId)).length
}

export function deriveScoreboard(events = []) {
  const activeEvents = getActivePointEvents(events)
  const playerPoints = {}
  const teamScores = {}

  for (const event of activeEvents) {
    const playerKey = String(event.playerId)
    const teamKey = String(event.teamId)
    playerPoints[playerKey] = (playerPoints[playerKey] || 0) + 1
    teamScores[teamKey] = (teamScores[teamKey] || 0) + 1
  }

  return {
    activeEvents,
    playerPoints,
    teamScores,
  }
}

export function assertReversalAgainstHistory({
  events = [],
  eventType,
  relatedEventId,
  matchId,
  gameId,
}) {
  if (eventType !== SCORE_EVENT_TYPES.UNDO && eventType !== SCORE_EVENT_TYPES.CORRECTION) {
    throw new AppError('Only undo and correction events can reverse scoring history.', 400)
  }

  if (!relatedEventId) {
    throw new AppError('Undo and correction events must reference the original event.', 400)
  }

  const relatedEvent = events.find((event) => idsAreEqual(event._id, relatedEventId))
  if (!relatedEvent) {
    throw new AppError('The referenced score event does not exist.', 400)
  }

  if (matchId && relatedEvent.matchId && !idsAreEqual(relatedEvent.matchId, matchId)) {
    throw new AppError('Cannot reverse a score event from a different match.', 400)
  }

  if (gameId && relatedEvent.gameId && !idsAreEqual(relatedEvent.gameId, gameId)) {
    throw new AppError('Cannot reverse a score event from a different game.', 400)
  }

  if (!isScoringEvent(relatedEvent)) {
    throw new AppError('Only an active point or correction event can be reversed.', 400)
  }

  const alreadyReversed = events.some(
    (event) =>
      (event.eventType === SCORE_EVENT_TYPES.UNDO || event.eventType === SCORE_EVENT_TYPES.CORRECTION) &&
      idsAreEqual(event.relatedEventId, relatedEventId),
  )

  if (alreadyReversed) {
    throw new AppError('A score event cannot be undone or corrected more than once.', 409)
  }

  const relatedIsActive = getActivePointEvents(events).some((event) => idsAreEqual(event._id, relatedEventId))
  if (!relatedIsActive) {
    throw new AppError('Only an active scoring event can be reversed.', 400)
  }
}
