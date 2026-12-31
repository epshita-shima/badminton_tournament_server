import { Router } from 'express'
import {
  assignSeriesHandler,
  createSeriesHandler,
  getSeriesHandler,
  listSeriesHandler,
} from '../../controllers/seriesController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, rejectViewerWrites } from '../../middleware/authorize.js'
import { USER_ROLES } from '../../constants/roles.js'

const router = Router()
const managers = authorizeRoles(USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN)

router.use(authenticate)
router.get('/', listSeriesHandler)
router.post('/', managers, rejectViewerWrites, createSeriesHandler)
router.get('/:seriesId', getSeriesHandler)
router.patch('/:seriesId/assignment', managers, rejectViewerWrites, assignSeriesHandler)

export default router
