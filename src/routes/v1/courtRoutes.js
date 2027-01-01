import { Router } from 'express'
import {
  createCourtHandler,
  deleteCourtHandler,
  getCourtHandler,
  getCourtOverviewHandler,
  listCourtsHandler,
  updateCourtHandler,
  updateCourtStatusHandler,
} from '../../controllers/courtController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, rejectViewerWrites } from '../../middleware/authorize.js'
import { USER_ROLES } from '../../constants/roles.js'

const router = Router()
const managers = authorizeRoles(USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN)

router.use(authenticate)
router.get('/', listCourtsHandler)
router.get('/overview', getCourtOverviewHandler)
router.post('/', managers, rejectViewerWrites, createCourtHandler)
router.get('/:courtId', getCourtHandler)
router.patch('/:courtId', managers, rejectViewerWrites, updateCourtHandler)
router.patch('/:courtId/status', managers, rejectViewerWrites, updateCourtStatusHandler)
router.delete('/:courtId', managers, rejectViewerWrites, deleteCourtHandler)

export default router
