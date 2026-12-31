import { Router } from 'express'
import {
  createTournamentHandler,
  getTournamentAdminsHandler,
  getTournamentHandler,
  listTournamentsHandler,
  updateTournamentAdminsHandler,
  updateTournamentHandler,
  updateTournamentScoringConfigHandler,
  updateTournamentStatusHandler,
} from '../../controllers/tournamentController.js'
import {
  getManOfTheTournamentHandler,
  getTournamentPlayerStatsHandler,
} from '../../controllers/liveScoringController.js'
import { getTournamentStandingsHandler } from '../../controllers/standingsController.js'
import {
  changeTeamQualificationHandler,
  getQualificationHistoryHandler,
  getTeamMatchHistoryHandler,
  getTournamentQualificationHandler,
  restoreTeamQualificationHandler,
} from '../../controllers/qualificationController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, rejectViewerWrites } from '../../middleware/authorize.js'
import { uploadTournamentBanner } from '../../middleware/uploadTournamentBanner.js'
import { USER_ROLES } from '../../constants/roles.js'

const router = Router()
const tournamentManagers = authorizeRoles(USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN)

router.use(authenticate)
router.get('/', listTournamentsHandler)
router.post('/', tournamentManagers, rejectViewerWrites, uploadTournamentBanner, createTournamentHandler)
router.get('/:id/admins', getTournamentAdminsHandler)
router.get('/:id/player-stats', getTournamentPlayerStatsHandler)
router.get('/:id/man-of-the-tournament', getManOfTheTournamentHandler)
router.get('/:id/standings', getTournamentStandingsHandler)
router.get('/:id/qualification', getTournamentQualificationHandler)
router.get('/:id/qualification/history', getQualificationHistoryHandler)
router.get('/:id/teams/:teamId/matches', getTeamMatchHistoryHandler)
router.post(
  '/:id/teams/:teamId/qualification',
  tournamentManagers,
  rejectViewerWrites,
  changeTeamQualificationHandler,
)
router.post(
  '/:id/teams/:teamId/qualification/restore',
  tournamentManagers,
  rejectViewerWrites,
  restoreTeamQualificationHandler,
)
router.patch('/:id/admins', tournamentManagers, rejectViewerWrites, updateTournamentAdminsHandler)
router.patch('/:id/status', tournamentManagers, rejectViewerWrites, updateTournamentStatusHandler)
router.patch(
  '/:id/scoring-config',
  tournamentManagers,
  rejectViewerWrites,
  updateTournamentScoringConfigHandler,
)
router.get('/:id', getTournamentHandler)
router.patch('/:id', tournamentManagers, rejectViewerWrites, uploadTournamentBanner, updateTournamentHandler)

export default router
