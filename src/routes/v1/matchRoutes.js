import { Router } from 'express'
import { authorizeMatchScoring, getMatchAccess } from '../../controllers/matchAccessController.js'
import {
  assignMatchHandler,
  assignMatchScorekeeperHandler,
  cancelMatchHandler,
  createMatchHandler,
  deleteMatchHandler,
  getMatchHandler,
  downloadMatchSchedulePdfHandler,
  getMatchScheduleHandler,
  getNextMatchNumberHandler,
  listAssignableScorekeepersHandler,
  listEligibleTeamsHandler,
  listMatchesHandler,
  updateMatchAssignmentHandler,
  updateMatchHandler,
  updateMatchStatusHandler,
} from '../../controllers/matchController.js'
import {
  correctPointHandler,
  getMatchScoreboardHandler,
  listLiveMatchesHandler,
  recordPointHandler,
  startMatchScoringHandler,
  startNextGameHandler,
  undoLastPointHandler,
} from '../../controllers/liveScoringController.js'
import { listTournamentResultsHandler } from '../../controllers/resultsController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, rejectViewerWrites } from '../../middleware/authorize.js'
import { USER_ROLES } from '../../constants/roles.js'

const router = Router()
const managers = authorizeRoles(USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN)

router.use(authenticate)
router.get('/', listMatchesHandler)
router.post('/', managers, rejectViewerWrites, createMatchHandler)
router.get('/eligible-teams', listEligibleTeamsHandler)
router.get('/next-number', managers, getNextMatchNumberHandler)
router.get('/schedule', getMatchScheduleHandler)
router.get('/schedule/pdf', managers, downloadMatchSchedulePdfHandler)
router.get('/results', listTournamentResultsHandler)
router.get('/scorekeepers', managers, listAssignableScorekeepersHandler)
router.get('/live', listLiveMatchesHandler)
router.get('/:matchId/access', getMatchAccess)
router.get('/:matchId/scoreboard', getMatchScoreboardHandler)
router.post('/:matchId/scoring/start', rejectViewerWrites, startMatchScoringHandler)
router.post('/:matchId/scoring/next-game', rejectViewerWrites, startNextGameHandler)
router.post('/:matchId/scoring/points', rejectViewerWrites, recordPointHandler)
router.post('/:matchId/scoring/undo', rejectViewerWrites, undoLastPointHandler)
router.post('/:matchId/scoring/correct', managers, rejectViewerWrites, correctPointHandler)
router.post('/:matchId/score-authorization', rejectViewerWrites, authorizeMatchScoring)
router.post('/:matchId/assignment', managers, rejectViewerWrites, assignMatchHandler)
router.patch('/:matchId/assignment', managers, rejectViewerWrites, updateMatchAssignmentHandler)
router.patch('/:matchId/court', managers, rejectViewerWrites, updateMatchAssignmentHandler)
router.patch('/:matchId/scorekeeper', managers, rejectViewerWrites, assignMatchScorekeeperHandler)
router.get('/:matchId', getMatchHandler)
router.patch('/:matchId', managers, rejectViewerWrites, updateMatchHandler)
router.patch('/:matchId/status', managers, rejectViewerWrites, updateMatchStatusHandler)
router.post('/:matchId/cancel', managers, rejectViewerWrites, cancelMatchHandler)
router.delete('/:matchId', managers, rejectViewerWrites, deleteMatchHandler)

export default router
