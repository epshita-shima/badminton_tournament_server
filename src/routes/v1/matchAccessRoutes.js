import { Router } from 'express'
import { authorizeMatchScoring, getMatchAccess } from '../../controllers/matchAccessController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { rejectViewerWrites } from '../../middleware/authorize.js'

const router = Router()

router.get('/:matchId/access', authenticate, getMatchAccess)
router.post('/:matchId/score-authorization', authenticate, rejectViewerWrites, authorizeMatchScoring)

export default router
