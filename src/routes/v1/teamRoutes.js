import { Router } from 'express'
import {
  deleteTeamHandler,
  getTeamHandler,
  listTeamsHandler,
  registerTeamPairHandler,
  registerTeamsHandler,
  updateTeamHandler,
} from '../../controllers/teamController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, rejectViewerWrites } from '../../middleware/authorize.js'
import { USER_ROLES } from '../../constants/roles.js'

const router = Router()
const managers = authorizeRoles(USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN)

router.use(authenticate)
router.get('/', listTeamsHandler)
router.post('/register', managers, rejectViewerWrites, registerTeamsHandler)
router.post('/register-pair', managers, rejectViewerWrites, registerTeamPairHandler)
router.get('/:teamId', getTeamHandler)
router.patch('/:teamId', managers, rejectViewerWrites, updateTeamHandler)
router.delete('/:teamId', managers, rejectViewerWrites, deleteTeamHandler)

export default router
