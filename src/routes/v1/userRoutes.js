import { Router } from 'express'
import {
  changeUserRoleHandler,
  changeUserStatusHandler,
  createUserHandler,
  getUserHandler,
  listUsersHandler,
  updateUserHandler,
} from '../../controllers/userController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { rejectViewerWrites, requireUserManagement } from '../../middleware/authorize.js'

const router = Router()

router.use(authenticate, requireUserManagement)
router.get('/', listUsersHandler)
router.post('/', rejectViewerWrites, createUserHandler)
router.get('/:userId', getUserHandler)
router.patch('/:userId', rejectViewerWrites, updateUserHandler)
router.patch('/:userId/role', rejectViewerWrites, changeUserRoleHandler)
router.patch('/:userId/status', rejectViewerWrites, changeUserStatusHandler)

export default router
