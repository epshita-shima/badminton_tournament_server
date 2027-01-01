import { Court } from '../models/Court.js'
import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Series } from '../models/Series.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { User } from '../models/User.js'
import {
  COURT_STATUSES,
  GAME_STATUSES,
  MATCH_STATUSES,
  SERIES_MATCH_COUNT,
  SERIES_STATUSES,
  MATCH_WIN_POINTS,
  SERIES_WIN_POINTS,
  TOURNAMENT_STATUSES,
} from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { toPublicSeries } from '../utils/sanitizeSeries.js'
import { nextNumericMatchNumber } from '../utils/matchNumber.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { validateCreateSeriesInput, validateSeriesAssignmentInput } from '../validators/seriesValidators.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { assertMatchIntegrity } from './matchValidationService.js'
import { ensureMatchSetSlots } from './matchSetService.js'
import { resolveScoringConfig } from './scoringRules.js'
import { withSafeTransaction } from './transactionService.js'

const ACTIVE_MATCH_STATUSES = [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE]
const ACTIVE_SERIES_STATUSES = [SERIES_STATUSES.SCHEDULED, SERIES_STATUSES.IN_PROGRESS]

const SERIES_POPULATE = [
  { path: 'tournamentId', select: 'name status assignedAdminIds' },
  { path: 'teamA', populate: { path: 'players' } },
  { path: 'teamB', populate: { path: 'players' } },
  { path: 'courtId', select: 'name code status description' },
  { path: 'assignedScorekeeperId', select: 'name email role employeeId' },
]

function sessionOption(session) {
  return session ? { session } : {}
}

function queryWithSession(query, session) {
  return session ? query.session(session) : query
}

function toScheduledAt(matchDate, startTime) {
  const [hours, minutes] = String(startTime).split(':').map(Number)
  return new Date(
    Date.UTC(matchDate.getUTCFullYear(), matchDate.getUTCMonth(), matchDate.getUTCDate(), hours, minutes, 0),
  )
}

async function loadTournamentForActor(actor, tournamentId, { write = false } = {}) {
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  if (!canAccessTournament(actor, tournament, { write })) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }
  return tournament
}

async function nextSeriesNumber(tournamentId, session) {
  const latest = await queryWithSession(
    Series.findOne({ tournamentId }).sort({ seriesNumber: -1 }).select('seriesNumber').lean(),
    session,
  )
  return (latest?.seriesNumber || 0) + 1
}

async function nextMatchNumber(tournament, session) {
  const matches = await queryWithSession(
    Match.find({ tournamentId: tournament._id }).select('matchNumber').lean(),
    session,
  )
  return nextNumericMatchNumber(tournament, matches)
}

export async function courtHasActiveOccupancy(courtId, { excludeSeriesId, excludeMatchId, session } = {}) {
  const seriesFilter = {
    courtId,
    status: { $in: ACTIVE_SERIES_STATUSES },
    ...(excludeSeriesId ? { _id: { $ne: excludeSeriesId } } : {}),
  }
  const matchFilter = {
    courtId,
    status: { $in: ACTIVE_MATCH_STATUSES },
    ...(excludeMatchId ? { _id: { $ne: excludeMatchId } } : {}),
    ...(excludeSeriesId ? { seriesId: { $ne: excludeSeriesId } } : {}),
  }

  const [series, match] = await Promise.all([
    queryWithSession(Series.findOne(seriesFilter).select('_id').lean(), session),
    queryWithSession(Match.findOne(matchFilter).select('_id').lean(), session),
  ])

  return Boolean(series || match)
}

export async function assertCourtAvailableForSeries(courtId, options = {}) {
  const occupied = await courtHasActiveOccupancy(courtId, options)
  if (occupied) {
    throw new AppError('This court is already occupied by an active match or series.', 409)
  }
}

async function loadActiveCourt(courtId) {
  assertValidObjectId(courtId, 'courtId')
  const court = await Court.findById(courtId)
  if (!court) {
    throw new AppError('Court not found.', 404)
  }
  if (court.status !== COURT_STATUSES.ACTIVE) {
    throw new AppError('Inactive courts cannot receive a new series assignment.', 409)
  }
  return court
}

async function loadScorekeeper(scorekeeperId) {
  if (!scorekeeperId) {
    return null
  }
  assertValidObjectId(scorekeeperId, 'assignedScorekeeperId')
  const user = await User.findById(scorekeeperId)
  if (!user || !user.isActive) {
    throw new AppError('Scorekeeper not found.', 404)
  }
  if (user.role !== USER_ROLES.SCOREKEEPER) {
    throw new AppError('Assigned user must have the scorekeeper role.', 400)
  }
  return user
}

function canViewSeries(actor, series) {
  if (!series?.tournamentId || !canAccessTournament(actor, series.tournamentId)) {
    return false
  }
  return true
}

async function serializeSeries(seriesId, session) {
  const series = await queryWithSession(Series.findById(seriesId).populate(SERIES_POPULATE), session)
  const matches = await queryWithSession(
    Match.find({ seriesId }).sort({ seriesMatchNumber: 1 }),
    session,
  )
  return toPublicSeries(series, matches)
}

export async function rebuildSeriesState(seriesId, session = null) {
  if (!seriesId) {
    return null
  }

  const series = await queryWithSession(Series.findById(seriesId), session)
  if (!series) {
    return null
  }

  const matches = await queryWithSession(
    Match.find({ seriesId: series._id }).sort({ seriesMatchNumber: 1 }),
    session,
  )
  const teamAId = series.teamA._id || series.teamA
  const teamBId = series.teamB._id || series.teamB
  let teamAMatchWins = 0
  let teamBMatchWins = 0
  let completedCount = 0

  for (const match of matches) {
    if (match.status === MATCH_STATUSES.COMPLETED && match.winnerTeamId) {
      completedCount += 1
      if (idsAreEqual(match.winnerTeamId, teamAId)) {
        teamAMatchWins += 1
      } else if (idsAreEqual(match.winnerTeamId, teamBId)) {
        teamBMatchWins += 1
      }
    }
  }

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]
    if ([MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED, MATCH_STATUSES.CANCELLED].includes(match.status)) {
      continue
    }

    const previous = index === 0 ? null : matches[index - 1]
    const previousComplete = !previous || previous.status === MATCH_STATUSES.COMPLETED
    const nextStatus = previousComplete ? MATCH_STATUSES.READY : MATCH_STATUSES.SCHEDULED
    if (match.status !== nextStatus) {
      match.status = nextStatus
      await match.save(sessionOption(session))
    }
  }

  const started = matches.some(
    (match) =>
      match.startedAt ||
      [MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED].includes(match.status),
  )

  series.teamAMatchWins = teamAMatchWins
  series.teamBMatchWins = teamBMatchWins

  if (completedCount === SERIES_MATCH_COUNT) {
    series.status = SERIES_STATUSES.COMPLETED
    series.winnerTeamId = teamAMatchWins > teamBMatchWins ? teamAId : teamBId
    series.teamATournamentPoints = idsAreEqual(series.winnerTeamId, teamAId) ? SERIES_WIN_POINTS : 0
    series.teamBTournamentPoints = idsAreEqual(series.winnerTeamId, teamBId) ? SERIES_WIN_POINTS : 0
    series.completedAt = series.completedAt || new Date()
    series.startedAt = series.startedAt || new Date()
  } else {
    series.status = started ? SERIES_STATUSES.IN_PROGRESS : SERIES_STATUSES.SCHEDULED
    series.winnerTeamId = undefined
    series.teamATournamentPoints = 0
    series.teamBTournamentPoints = 0
    series.completedAt = undefined
    if (started) {
      series.startedAt = series.startedAt || new Date()
    }
  }

  await series.save(sessionOption(session))
  return series
}

export async function buildSeriesSummary(seriesId, session = null) {
  if (!seriesId) {
    return null
  }

  await rebuildSeriesState(seriesId, session)
  const series = await queryWithSession(Series.findById(seriesId).populate(SERIES_POPULATE), session)
  if (!series) {
    return null
  }

  const matches = await queryWithSession(
    Match.find({ seriesId }).sort({ seriesMatchNumber: 1 }),
    session,
  )
  const games = await queryWithSession(
    Game.find({ matchId: { $in: matches.map((match) => match._id) } }).sort({ gameNumber: 1 }),
    session,
  )
  const gamesByMatch = new Map()
  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }

  for (const match of matches) {
    if (match.status !== MATCH_STATUSES.COMPLETED) {
      continue
    }
    const matchGames = gamesByMatch.get(String(match._id)) || []
    const teamAId = series.teamA._id || series.teamA
    const teamBId = series.teamB._id || series.teamB
    const gamesWonA = matchGames.filter((game) => idsAreEqual(game.winnerTeamId, teamAId)).length
    const gamesWonB = matchGames.filter((game) => idsAreEqual(game.winnerTeamId, teamBId)).length
    if (gamesWonA < 2 && gamesWonB < 2) {
      continue
    }
    for (const game of matchGames) {
      if (game.status !== GAME_STATUSES.COMPLETED && game.status !== GAME_STATUSES.NOT_REQUIRED) {
        game.status = GAME_STATUSES.NOT_REQUIRED
        game.winnerTeamId = undefined
        game.completedAt = undefined
        await game.save(sessionOption(session))
      }
    }
  }

  const currentMatch =
    matches.find((match) => match.status === MATCH_STATUSES.LIVE) ||
    matches.find((match) => match.status === MATCH_STATUSES.READY) ||
    matches.find((match) => match.status === MATCH_STATUSES.SCHEDULED) ||
    matches.at(-1) ||
    null
  const nextMatch = matches.find((match) => match.status === MATCH_STATUSES.READY) || null

  return {
    ...toPublicSeries(series, matches),
    currentMatchId: currentMatch ? String(currentMatch._id) : null,
    currentMatchNumber: currentMatch?.seriesMatchNumber || null,
    currentMatchStatus: currentMatch?.status || null,
    nextMatchId: nextMatch ? String(nextMatch._id) : null,
    nextMatchNumber: nextMatch?.seriesMatchNumber || null,
    nextMatchStatus: nextMatch?.status || null,
    matchResults: matches.map((match) => {
      const matchGames = gamesByMatch.get(String(match._id)) || []
      return {
        id: String(match._id),
        matchNumber: formatMatchCode(match.matchNumber),
        seriesMatchNumber: match.seriesMatchNumber,
        status: match.status,
        winnerTeamId: match.winnerTeamId ? String(match.winnerTeamId) : null,
        matchWinner: match.winnerTeamId ? String(match.winnerTeamId) : null,
        teamATotalPoints: match.teamATotalPoints || 0,
        teamBTotalPoints: match.teamBTotalPoints || 0,
        totalRallyPoints: {
          teamA: match.teamATotalPoints || 0,
          teamB: match.teamBTotalPoints || 0,
        },
        teamAMatchPoints:
          match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, series.teamA._id || series.teamA)
            ? MATCH_WIN_POINTS
            : 0,
        teamBMatchPoints:
          match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, series.teamB._id || series.teamB)
            ? MATCH_WIN_POINTS
            : 0,
        matchPoints: {
          teamA:
            match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, series.teamA._id || series.teamA)
              ? MATCH_WIN_POINTS
              : 0,
          teamB:
            match.status === MATCH_STATUSES.COMPLETED && idsAreEqual(match.winnerTeamId, series.teamB._id || series.teamB)
              ? MATCH_WIN_POINTS
              : 0,
        },
        teamASetsWon: matchGames.filter((game) => idsAreEqual(game.winnerTeamId, series.teamA._id || series.teamA)).length,
        teamBSetsWon: matchGames.filter((game) => idsAreEqual(game.winnerTeamId, series.teamB._id || series.teamB)).length,
        sets: matchGames.map((game) => ({
          gameNumber: game.gameNumber,
          status: game.status,
          teamAScore: game.teamAScore,
          teamBScore: game.teamBScore,
          winnerTeamId: game.winnerTeamId ? String(game.winnerTeamId) : null,
        })),
      }
    }),
  }
}

export async function createSeries() {
  throw new AppError('Series are no longer used. Create matches directly.', 410)
}

async function createSeriesLegacy(actor, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to create series.', 403)
  }

  const input = validateCreateSeriesInput(payload)
  const tournament = await loadTournamentForActor(actor, input.tournamentId, { write: true })
  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED || tournament.status === TOURNAMENT_STATUSES.COMPLETED) {
    throw new AppError('Series cannot be created for a completed or cancelled tournament.', 409)
  }

  await assertMatchIntegrity({
    tournamentId: input.tournamentId,
    teamA: input.teamA,
    teamB: input.teamB,
  })
  await loadActiveCourt(input.courtId)
  if (input.assignedScorekeeperId) {
    await loadScorekeeper(input.assignedScorekeeperId)
  }

  const existingSeries = await Series.findOne({
    tournamentId: input.tournamentId,
    status: { $in: ACTIVE_SERIES_STATUSES },
    $or: [
      { teamA: { $in: [input.teamA, input.teamB] } },
      { teamB: { $in: [input.teamA, input.teamB] } },
      { courtId: input.courtId },
    ],
  }).lean()
  if (existingSeries) {
    throw new AppError('An active series already exists for these teams or this court.', 409)
  }

  await assertCourtAvailableForSeries(input.courtId)

  const created = await withSafeTransaction(async (session) => {
    const seriesNumber = await nextSeriesNumber(input.tournamentId, session)
    const firstMatchNumber = await nextMatchNumber(tournament, session)
    const scoringConfig = resolveScoringConfig(tournament.scoringConfig)
    const scheduledAt = toScheduledAt(input.matchDate, input.startTime)

    const [series] = await Series.create(
      [
        {
          tournamentId: input.tournamentId,
          seriesNumber,
          courtId: input.courtId,
          teamA: input.teamA,
          teamB: input.teamB,
          status: SERIES_STATUSES.SCHEDULED,
          assignedScorekeeperId: input.assignedScorekeeperId || undefined,
          matchDate: input.matchDate,
          startTime: input.startTime,
          createdBy: actor._id,
        },
      ],
      sessionOption(session),
    )

    const matchDocs = []
    for (let seriesMatchNumber = 1; seriesMatchNumber <= SERIES_MATCH_COUNT; seriesMatchNumber += 1) {
      matchDocs.push({
        tournamentId: input.tournamentId,
        matchNumber: firstMatchNumber + seriesMatchNumber - 1,
        teamA: input.teamA,
        teamB: input.teamB,
        status: seriesMatchNumber === 1 ? MATCH_STATUSES.READY : MATCH_STATUSES.SCHEDULED,
        matchDate: input.matchDate,
        startTime: input.startTime,
        scheduledAt,
        courtId: input.courtId,
        assignedScorekeeperId: input.assignedScorekeeperId || undefined,
        seriesId: series._id,
        seriesMatchNumber,
        createdBy: actor._id,
        assignmentHistory: [
          {
            courtId: input.courtId,
            assignedScorekeeperId: input.assignedScorekeeperId || null,
            assignedBy: actor._id,
            assignedAt: new Date(),
            action: 'assigned',
          },
        ],
      })
    }

    const matches = await Match.create(matchDocs, { ...sessionOption(session), ordered: true })
    series.matchIds = matches.map((match) => match._id)
    await series.save(sessionOption(session))

    for (const match of matches) {
      await ensureMatchSetSlots(match._id, scoringConfig.bestOf, session)
    }

    return series
  })

  return serializeSeries(created._id)
}

export async function listSeries(actor, query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50)
  const filter = {}

  if (query.tournamentId) {
    await loadTournamentForActor(actor, query.tournamentId)
    filter.tournamentId = query.tournamentId
  } else if (actor.role === USER_ROLES.TOURNAMENT_ADMIN) {
    const tournaments = await Tournament.find({
      $or: [{ assignedAdminIds: actor._id }, { _id: { $in: actor.authorizedTournamentIds || [] } }],
    }).select('_id')
    filter.tournamentId = { $in: tournaments.map((item) => item._id) }
  }

  if (query.status) {
    if (!Object.values(SERIES_STATUSES).includes(query.status)) {
      throw new AppError('Invalid series status.', 400)
    }
    filter.status = query.status
  }

  const [items, total] = await Promise.all([
    Series.find(filter)
      .populate(SERIES_POPULATE)
      .sort({ matchDate: 1, startTime: 1, seriesNumber: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Series.countDocuments(filter),
  ])

  const visible = []
  for (const series of items) {
    if (canViewSeries(actor, series)) {
      const matches = await Match.find({ seriesId: series._id }).sort({ seriesMatchNumber: 1 })
      visible.push(toPublicSeries(series, matches))
    }
  }

  return {
    items: visible,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function getSeriesById(actor, seriesId) {
  assertValidObjectId(seriesId, 'seriesId')
  const series = await Series.findById(seriesId).populate(SERIES_POPULATE)
  if (!series) {
    throw new AppError('Series not found.', 404)
  }
  if (!canViewSeries(actor, series)) {
    throw new AppError('You are not allowed to access this series.', 403)
  }
  return buildSeriesSummary(series._id)
}

export async function assignSeries() {
  throw new AppError('Series are no longer used. Assign courts on the match instead.', 410)
}

async function assignSeriesLegacy(actor, seriesId, payload) {
  if (!canManageTournaments(actor)) {
    throw new AppError('You are not allowed to assign series.', 403)
  }

  assertValidObjectId(seriesId, 'seriesId')
  const series = await Series.findById(seriesId)
  if (!series) {
    throw new AppError('Series not found.', 404)
  }
  await loadTournamentForActor(actor, series.tournamentId, { write: true })

  if (series.status === SERIES_STATUSES.COMPLETED) {
    throw new AppError('A completed series cannot be reassigned.', 409)
  }

  const matches = await Match.find({ seriesId: series._id }).sort({ seriesMatchNumber: 1 })
  const started = matches.some(
    (match) => match.startedAt || [MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED].includes(match.status),
  )
  const updates = validateSeriesAssignmentInput(payload)

  if (updates.courtId) {
    if (started) {
      throw new AppError('Court assignment can only be changed before the series starts.', 409)
    }
    await loadActiveCourt(updates.courtId)
    await assertCourtAvailableForSeries(updates.courtId, { excludeSeriesId: series._id })
    series.courtId = updates.courtId
  }

  if (updates.assignedScorekeeperId !== undefined) {
    if (updates.assignedScorekeeperId) {
      await loadScorekeeper(updates.assignedScorekeeperId)
    }
    series.assignedScorekeeperId = updates.assignedScorekeeperId
  }

  await series.save()

  for (const match of matches) {
    if (updates.courtId) {
      match.courtId = updates.courtId
    }
    if (updates.assignedScorekeeperId !== undefined) {
      match.assignedScorekeeperId = updates.assignedScorekeeperId
    }
    match.assignmentHistory.push({
      courtId: match.courtId || null,
      assignedScorekeeperId: match.assignedScorekeeperId || null,
      assignedBy: actor._id,
      assignedAt: new Date(),
      action: 'changed',
    })
    await match.save()
  }

  return serializeSeries(series._id)
}

export async function getTournamentStandings(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const [teams, seriesList, matches, games] = await Promise.all([
    Team.find({ tournamentId: tournament._id }).sort({ name: 1 }),
    Series.find({ tournamentId: tournament._id, status: SERIES_STATUSES.COMPLETED }),
    Match.find({ tournamentId: tournament._id, status: MATCH_STATUSES.COMPLETED }),
    Game.find({ status: GAME_STATUSES.COMPLETED }),
  ])

  const completedMatchIds = new Set(matches.map((match) => String(match._id)))
  const completedGames = games.filter((game) => completedMatchIds.has(String(game.matchId)))
  const gamesByMatch = new Map()
  for (const game of completedGames) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }

  const standings = teams.map((team) => {
    const teamId = String(team._id)
    const teamSeries = seriesList.filter(
      (series) => idsAreEqual(series.teamA, team._id) || idsAreEqual(series.teamB, team._id),
    )
    const teamMatches = matches.filter(
      (match) => idsAreEqual(match.teamA, team._id) || idsAreEqual(match.teamB, team._id),
    )

    let totalSetsWon = 0
    let totalSetsLost = 0
    let totalPointsScored = 0
    let totalPointsConceded = 0

    for (const match of teamMatches) {
      const isTeamA = idsAreEqual(match.teamA, team._id)
      for (const game of gamesByMatch.get(String(match._id)) || []) {
        if (isTeamA) {
          totalPointsScored += game.teamAScore || 0
          totalPointsConceded += game.teamBScore || 0
        } else {
          totalPointsScored += game.teamBScore || 0
          totalPointsConceded += game.teamAScore || 0
        }
        if (idsAreEqual(game.winnerTeamId, team._id)) {
          totalSetsWon += 1
        } else if (game.winnerTeamId) {
          totalSetsLost += 1
        }
      }
    }

    return {
      teamId,
      teamName: team.name,
      seriesPlayed: teamSeries.length,
      seriesWon: teamSeries.filter((series) => idsAreEqual(series.winnerTeamId, team._id)).length,
      seriesLost: teamSeries.filter((series) => series.winnerTeamId && !idsAreEqual(series.winnerTeamId, team._id)).length,
      tournamentPoints: teamSeries.reduce((total, series) => {
        if (idsAreEqual(series.teamA, team._id)) {
          return total + (series.teamATournamentPoints || 0)
        }
        return total + (series.teamBTournamentPoints || 0)
      }, 0),
      totalMatchWins: teamMatches.filter((match) => idsAreEqual(match.winnerTeamId, team._id)).length,
      totalSetsWon,
      totalSetsLost,
      totalPointsScored,
      totalPointsConceded,
    }
  })

  standings.sort((left, right) => {
    if (right.tournamentPoints !== left.tournamentPoints) {
      return right.tournamentPoints - left.tournamentPoints
    }
    if (right.seriesWon !== left.seriesWon) {
      return right.seriesWon - left.seriesWon
    }
    return left.teamName.localeCompare(right.teamName)
  })

  return {
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      status: tournament.status,
    },
    standings,
  }
}

export async function assertSeriesMatchCanStart(match) {
  if (!match?.seriesId || !match.seriesMatchNumber || match.seriesMatchNumber === 1) {
    return
  }

  const previous = await Match.findOne({
    seriesId: match.seriesId,
    seriesMatchNumber: match.seriesMatchNumber - 1,
  }).select('status')

  if (!previous || previous.status !== MATCH_STATUSES.COMPLETED) {
    throw new AppError('The previous match in this series must be completed first.', 409)
  }
}

