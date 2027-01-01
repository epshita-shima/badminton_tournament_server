import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { parseDateOnly } from '../utils/dateOnly.js'
import { toPublicMatch } from '../utils/sanitizeMatch.js'
import { applyCompetitionFilter } from '../utils/competitionLabel.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canAccessTournament } from './tournamentService.js'
import { withSafeTransaction } from './transactionService.js'
import { syncGroupAKnockoutProgression } from './groupAKnockoutService.js'
import { syncGroupBKnockoutProgression } from './groupBKnockoutService.js'

const MATCH_POPULATE = [
  { path: 'tournamentId', select: 'name status assignedAdminIds groups' },
  { path: 'teamA', populate: { path: 'players' } },
  { path: 'teamB', populate: { path: 'players' } },
  { path: 'courtId', select: 'name code status description' },
  { path: 'winnerTeamId', populate: { path: 'players' } },
  { path: 'assignedScorekeeperId', select: 'name email role employeeId' },
]

async function loadTournamentForActor(actor, tournamentId) {
  if (!tournamentId) {
    throw new AppError('Tournament is required.', 400)
  }
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  if (!canAccessTournament(actor, tournament)) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }
  return tournament
}

function setScoresFromGames(games) {
  return (games || [])
    .filter((game) => game.status === GAME_STATUSES.COMPLETED || game.status === GAME_STATUSES.LIVE)
    .sort((left, right) => left.gameNumber - right.gameNumber)
    .map((game) => ({
      gameNumber: game.gameNumber,
      teamAScore: game.teamAScore ?? 0,
      teamBScore: game.teamBScore ?? 0,
      autoAwarded: Boolean(game.autoAwarded),
      status: game.status,
    }))
}

export async function listTournamentResults(actor, query = {}) {
  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  await withSafeTransaction(async (session) => {
    await syncGroupAKnockoutProgression(tournament._id, session)
    await syncGroupBKnockoutProgression(tournament._id, session)
  })

  const filter = { tournamentId: tournament._id }
  const status = query.status || MATCH_STATUSES.COMPLETED
  if (status !== 'all') {
    if (!Object.values(MATCH_STATUSES).includes(status)) {
      throw new AppError('Invalid match status.', 400)
    }
    filter.status = status
  }

  try {
    applyCompetitionFilter(filter, query.competition || query.stage)
  } catch {
    throw new AppError('Competition must be league, knockout, group-a, or group-b.', 400)
  }

  if (query.groupId) {
    assertValidObjectId(query.groupId, 'groupId')
    filter.groupId = query.groupId
  }
  if (query.dateFrom || query.dateTo) {
    filter.matchDate = {}
    if (query.dateFrom) filter.matchDate.$gte = parseDateOnly(query.dateFrom, 'dateFrom')
    if (query.dateTo) {
      const end = parseDateOnly(query.dateTo, 'dateTo')
      end.setUTCHours(23, 59, 59, 999)
      filter.matchDate.$lte = end
    }
  }

  const matches = await Match.find(filter).populate(MATCH_POPULATE).sort({ completedAt: -1, matchDate: -1, matchNumber: -1 })
  const games = matches.length
    ? await Game.find({ matchId: { $in: matches.map((match) => match._id) } })
        .select('status winnerTeamId matchId gameNumber teamAScore teamBScore autoAwarded')
        .lean()
    : []

  return {
    tournament: { id: String(tournament._id), name: tournament.name, status: tournament.status },
    items: matches.map((match) => {
      const publicMatch = toPublicMatch(
        match,
        games.filter((game) => String(game.matchId) === String(match._id)),
      )
      publicMatch.sets = setScoresFromGames(games.filter((game) => String(game.matchId) === String(match._id)))
      return publicMatch
    }),
  }
}
