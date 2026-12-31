import { Router } from 'express'
import { login, logout, me, refresh } from '../../controllers/authController.js'
import { authenticate } from '../../middleware/authenticate.js'
import { loginRateLimiter } from '../../middleware/rateLimit.js'

const router = Router()

router.post('/login', loginRateLimiter, login)
router.post('/refresh', refresh)
router.post('/logout', logout)
router.get('/me', authenticate, me)

export default router
