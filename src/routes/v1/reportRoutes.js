import { Router } from 'express'
import {
  downloadMatchSchedulePdfHandler,
  downloadTeamReportPdfHandler,
  getMatchScheduleReportHandler,
  getTeamReportHandler,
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
router.get('/teams', getTeamReportHandler)
router.get('/teams/pdf', downloadTeamReportPdfHandler)

export default router
