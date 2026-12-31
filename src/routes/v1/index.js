import { Router } from 'express'
import healthRoutes from '../healthRoutes.js'
import authRoutes from './authRoutes.js'
import userRoutes from './userRoutes.js'
import matchRoutes from './matchRoutes.js'
import seriesRoutes from './seriesRoutes.js'
import courtRoutes from './courtRoutes.js'
import tournamentRoutes from './tournamentRoutes.js'
import playerRoutes from './playerRoutes.js'
import teamRoutes from './teamRoutes.js'
import publicRoutes from './publicRoutes.js'
import dashboardRoutes from './dashboardRoutes.js'
import reportRoutes from './reportRoutes.js'

const router = Router()

router.use('/health', healthRoutes)
router.use('/auth', authRoutes)
router.use('/users', userRoutes)
router.use('/matches', matchRoutes)
router.use('/series', seriesRoutes)
router.use('/courts', courtRoutes)
router.use('/tournaments', tournamentRoutes)
router.use('/players', playerRoutes)
router.use('/teams', teamRoutes)
router.use('/public', publicRoutes)
router.use('/dashboard', dashboardRoutes)
router.use('/reports', reportRoutes)

export default router
