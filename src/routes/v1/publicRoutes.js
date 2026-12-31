import { Router } from 'express'
import {
  getPublicDashboardManOfTheTournamentHandler,
  getPublicMatchScoreboardHandler,
} from '../../controllers/liveScoringController.js'
import { getPublicPlayerHandler, listPublicPlayersHandler } from '../../controllers/publicPlayerController.js'
import { validateObjectIdParam } from '../../validators/objectId.js'

const router = Router()

router.get('/matches/:matchId/scoreboard', getPublicMatchScoreboardHandler)
router.get('/dashboard/man-of-the-tournament', getPublicDashboardManOfTheTournamentHandler)
router.get('/players', listPublicPlayersHandler)
router.get('/players/:playerId', validateObjectIdParam('playerId'), getPublicPlayerHandler)

export default router
