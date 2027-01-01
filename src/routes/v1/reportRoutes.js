import { Router } from 'express'
import {
  downloadDetailedMatchPdfHandler,
  downloadMatchSchedulePdfHandler,
  downloadTeamReportPdfHandler,
  getDetailedMatchReportHandler,
  getMatchScheduleReportHandler,
  getTeamReportHandler,
  getTournamentOperationsReportHandler,
  downloadTournamentOperationsPdfHandler,
  listReportTeamsHandler,
  listReportTournamentsHandler,
} from '../../controllers/reportController.js'
import { authenticate } from '../../middleware/authenticate.js'

const router = Router()

router.use(authenticate)
router.get('/tournaments', listReportTournamentsHandler)
router.get('/team-options', listReportTeamsHandler)
router.get('/matches', getMatchScheduleReportHandler)
router.get('/matches/pdf', downloadMatchSchedulePdfHandler)
router.get('/matches/detailed', getDetailedMatchReportHandler)
router.get('/matches/detailed/pdf', downloadDetailedMatchPdfHandler)
router.get('/teams', getTeamReportHandler)
router.get('/teams/pdf', downloadTeamReportPdfHandler)
router.get('/operations', getTournamentOperationsReportHandler)
router.get('/operations/pdf', downloadTournamentOperationsPdfHandler)

export default router
