import { Router } from 'express'
import {
  createTournamentHandler,
  deleteTournamentHandler,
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
  generateGroupAKnockoutBracketHandler,
  getGroupAKnockoutBracketHandler,
  resolveGroupAKnockoutConflictHandler,
} from '../../controllers/groupAKnockoutController.js'
import {
  generateGroupBKnockoutBracketHandler,
  getGroupBKnockoutBracketHandler,
  resolveGroupBKnockoutConflictHandler,
} from '../../controllers/groupBKnockoutController.js'
import {
  changeTeamQualificationHandler,
  getQualificationHistoryHandler,
  getTeamMatchHistoryHandler,
  getTournamentQualificationHandler,
  resolveQualificationTieHandler,
  restoreTeamQualificationHandler,
  saveQualificationRulesHandler,
} from '../../controllers/qualificationController.js'
import {
  createGroupHandler,
  createSubGroupHandler,
  deleteGroupHandler,
  deleteSubGroupHandler,
  getTournamentGroupsHandler,
  updateGroupHandler,
  updateSubGroupHandler,
} from '../../controllers/tournamentGroupController.js'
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
router.put('/:id/qualification/rules', tournamentManagers, rejectViewerWrites, saveQualificationRulesHandler)
router.post('/:id/qualification/ties', tournamentManagers, rejectViewerWrites, resolveQualificationTieHandler)
router.get('/:id/knockout/group-a', getGroupAKnockoutBracketHandler)
router.post('/:id/knockout/group-a/generate', tournamentManagers, rejectViewerWrites, generateGroupAKnockoutBracketHandler)
router.post(
  '/:id/knockout/group-a/matches/:matchId/resolve-conflict',
  tournamentManagers,
  rejectViewerWrites,
  resolveGroupAKnockoutConflictHandler,
)
router.get('/:id/knockout/group-b', getGroupBKnockoutBracketHandler)
router.post('/:id/knockout/group-b/generate', tournamentManagers, rejectViewerWrites, generateGroupBKnockoutBracketHandler)
router.post(
  '/:id/knockout/group-b/matches/:matchId/resolve-conflict',
  tournamentManagers,
  rejectViewerWrites,
  resolveGroupBKnockoutConflictHandler,
)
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
router.get('/:id/groups', getTournamentGroupsHandler)
router.post('/:id/groups', tournamentManagers, rejectViewerWrites, createGroupHandler)
router.patch('/:id/groups/:groupId', tournamentManagers, rejectViewerWrites, updateGroupHandler)
router.delete('/:id/groups/:groupId', tournamentManagers, rejectViewerWrites, deleteGroupHandler)
router.post('/:id/groups/:groupId/sub-groups', tournamentManagers, rejectViewerWrites, createSubGroupHandler)
router.patch('/:id/groups/:groupId/sub-groups/:subGroupId', tournamentManagers, rejectViewerWrites, updateSubGroupHandler)
router.delete('/:id/groups/:groupId/sub-groups/:subGroupId', tournamentManagers, rejectViewerWrites, deleteSubGroupHandler)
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
router.delete('/:id', tournamentManagers, rejectViewerWrites, deleteTournamentHandler)

export default router
