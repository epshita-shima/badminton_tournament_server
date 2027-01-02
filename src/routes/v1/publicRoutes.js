import { Router } from 'express'
import {
  getPublicDashboardManOfTheTournamentHandler,
  getPublicMatchScoreboardHandler,
  listPublicLiveMatchesHandler,
} from '../../controllers/liveScoringController.js'
import { getPublicPlayerHandler, listPublicPlayersHandler } from '../../controllers/publicPlayerController.js'
import {
  downloadPublicDetailedMatchPdfHandler,
  downloadPublicMatchSchedulePdfHandler,
  downloadPublicTeamReportPdfHandler,
  downloadPublicTournamentOperationsPdfHandler,
  getPublicDashboardSummaryHandler,
  getPublicDetailedMatchReportHandler,
  getPublicMatchScheduleReportHandler,
  getPublicTeamReportHandler,
  getPublicTournamentGroupsHandler,
  getPublicTournamentOperationsReportHandler,
  getPublicTournamentStandingsHandler,
  listPublicMatchResultsHandler,
  listPublicReportTeamsHandler,
  listPublicReportTournamentsHandler,
  listPublicTournamentsHandler,
} from '../../controllers/publicAccessController.js'
import { validateObjectIdParam } from '../../validators/objectId.js'

const router = Router()

router.get('/matches/live', listPublicLiveMatchesHandler)
router.get('/matches/:matchId/scoreboard', getPublicMatchScoreboardHandler)
router.get('/dashboard/man-of-the-tournament', getPublicDashboardManOfTheTournamentHandler)
router.get('/dashboard/summary', getPublicDashboardSummaryHandler)
router.get('/players', listPublicPlayersHandler)
router.get('/players/:playerId', validateObjectIdParam('playerId'), getPublicPlayerHandler)
router.get('/tournaments', listPublicTournamentsHandler)
router.get(
  '/tournaments/:tournamentId/standings',
  validateObjectIdParam('tournamentId'),
  getPublicTournamentStandingsHandler,
)
router.get(
  '/tournaments/:tournamentId/groups',
  validateObjectIdParam('tournamentId'),
  getPublicTournamentGroupsHandler,
)
router.get('/matches/results', listPublicMatchResultsHandler)
router.get('/reports/tournaments', listPublicReportTournamentsHandler)
router.get('/reports/team-options', listPublicReportTeamsHandler)
router.get('/reports/matches', getPublicMatchScheduleReportHandler)
router.get('/reports/matches/pdf', downloadPublicMatchSchedulePdfHandler)
router.get('/reports/matches/detailed', getPublicDetailedMatchReportHandler)
router.get('/reports/matches/detailed/pdf', downloadPublicDetailedMatchPdfHandler)
router.get('/reports/teams', getPublicTeamReportHandler)
router.get('/reports/teams/pdf', downloadPublicTeamReportPdfHandler)
router.get('/reports/operations', getPublicTournamentOperationsReportHandler)
router.get('/reports/operations/pdf', downloadPublicTournamentOperationsPdfHandler)

export default router
