import { Router } from 'express'
import {
  createPlayerHandler,
  deletePlayerHandler,
  getPlayerHandler,
  listPlayersHandler,
  updatePlayerHandler,
  uploadPlayerPhotoHandler,
} from '../../controllers/playerController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, rejectViewerWrites } from '../../middleware/authorize.js'
import { uploadPlayerPhoto } from '../../middleware/uploadPlayerPhoto.js'
import { USER_ROLES } from '../../constants/roles.js'

const router = Router()
const managers = authorizeRoles(USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN)

router.use(authenticate)
router.get('/', listPlayersHandler)
router.post('/photo', managers, rejectViewerWrites, uploadPlayerPhoto, uploadPlayerPhotoHandler)
router.post('/', managers, rejectViewerWrites, createPlayerHandler)
router.get('/:playerId', getPlayerHandler)
router.patch('/:playerId', managers, rejectViewerWrites, updatePlayerHandler)
router.delete('/:playerId', managers, rejectViewerWrites, deletePlayerHandler)

export default router
