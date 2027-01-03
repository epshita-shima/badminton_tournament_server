import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { SCORE_EVENT_ACTIONS, SCORE_EVENT_TYPES } from '../constants/scoring.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { formatDateOnly } from '../utils/dateOnly.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canManageTournaments, isScorekeeperAssignedToMatch } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { deriveScoreboard, getActivePointEvents } from './scoreAuditService.js'
import { assertScoreEventIntegrity, assertScoreEventReversal } from './scoreEventValidationService.js'
import { assertGameIntegrity } from './gameValidationService.js'
import { ensureMatchSetSlots } from './matchSetService.js'
import { syncGroupAKnockoutProgression } from './groupAKnockoutService.js'
import { syncGroupBKnockoutProgression } from './groupBKnockoutService.js'
import {
  assertPointAllowed,
  gamesNeededToWin,
  getGameWinnerSide,
  isGameComplete,
  resolveScoringConfig,
} from './scoringRules.js'
import { withSafeTransaction } from './transactionService.js'
import { emitMatchScoreUpdate } from '../config/socket.js'
import { pairDisplayName } from '../utils/teamDisplay.js'
import { matchPointsForTeams } from './standingsCalculation.js'

const MATCH_POPULATE = [
  { path: 'tournamentId', select: 'name status assignedAdminIds scoringConfig venue' },
  { path: 'teamA', populate: { path: 'players', select: 'name profileImage' } },
  { path: 'teamB', populate: { path: 'players', select: 'name profileImage' } },
  { path: 'courtId', select: 'name code status' },
  { path: 'assignedScorekeeperId', select: 'name email role employeeId' },
]

function sessionOption(session) {
  return session ? { session } : {}
}

function queryWithSession(query, session) {
  return session ? query.session(session) : query
}

function canScoreMatch(actor, match, tournament) {
  if (!actor?.isActive || !match) {
    return false
  }

  if (actor.role === USER_ROLES.SUPER_ADMIN) {
    return true
  }

  if (actor.role === USER_ROLES.TOURNAMENT_ADMIN) {
    return canAccessTournament(actor, tournament, { write: true })
  }

  if (actor.role === USER_ROLES.SCOREKEEPER) {
    return isScorekeeperAssignedToMatch(actor, match)
  }

  return false
}

function requireOpenTournament(tournament, { allowCompletedCorrection = false } = {}) {
  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED) {
    throw new AppError('Scoring is closed for this tournament.', 409)
  }

  if (tournament.status === TOURNAMENT_STATUSES.COMPLETED && !allowCompletedCorrection) {
    throw new AppError('Scoring is closed for this tournament.', 409)
  }
}

function canViewScoreboard(actor, match, tournament) {
  if (!match) {
    return false
  }

  if (!actor) {
    return true
  }

  if (!actor.isActive) {
    return false
  }

  if (actor.role === USER_ROLES.TOURNAMENT_ADMIN) {
    return canAccessTournament(actor, tournament)
  }

  return (
    actor.role === USER_ROLES.SUPER_ADMIN ||
    actor.role === USER_ROLES.SCOREKEEPER ||
    actor.role === USER_ROLES.VIEWER
  )
}

function canCorrectMatch(actor, match, tournament) {
  return canManageTournaments(actor) && canScoreMatch(actor, match, tournament)
}

function matchTournamentId(match) {
  if (!match?.tournamentId) {
    return null
  }

  return match.tournamentId._id || match.tournamentId
}

async function existingTournamentIdsFor(matches) {
  const tournamentIds = [
    ...new Set(matches.map((match) => String(matchTournamentId(match) || '')).filter(Boolean)),
  ]
  const existingTournaments = tournamentIds.length
    ? await Tournament.find({ _id: { $in: tournamentIds } }).select('_id')
    : []
  return new Set(existingTournaments.map((tournament) => String(tournament._id)))
}

function matchHasExistingTournament(match, existingTournamentIds) {
  const tournamentId = matchTournamentId(match)
  return Boolean(tournamentId && existingTournamentIds.has(String(tournamentId)))
}

async function loadMatchContext(matchId, session) {
  assertValidObjectId(matchId, 'matchId')
  const match = await queryWithSession(Match.findById(matchId), session)
  if (!match) {
    throw new AppError('Match not found.', 404)
  }

  // Read the stored reference before populate. A missing tournament makes
  // Mongoose replace tournamentId with null, which would otherwise hide the original id.
  const tournamentId = matchTournamentId(match)
  if (session) {
    match.$session(session)
  }
  await match.populate(MATCH_POPULATE)

  if (!tournamentId) {
    throw new AppError('Tournament not found.', 404)
  }

  const tournament = await queryWithSession(Tournament.findById(tournamentId), session)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }

  return { match, tournament, config: resolveScoringConfig(tournament.scoringConfig) }
}

function teamPlayers(team) {
  return (team?.players || []).map((player) => ({
    id: String(player._id || player.id || player),
    name: player.name || '',
    profileImage: player.profileImage || '',
  }))
}

function publicPointHistory(events = []) {
  return events.map((event, index) => ({
    id: String(event._id),
    sequence: index + 1,
    playerId: String(event.playerId),
    teamId: String(event.teamId),
    gameId: String(event.gameId),
  }))
}

function publicTeam(team, playerPoints, gamesWon, currentScore, leading) {
  const players = teamPlayers(team).map((player) => ({
    ...player,
    isLeader: idsAreEqual(team?.leaderPlayerId, player.id),
    points: playerPoints[player.id] || 0,
  }))

  return {
    id: String(team?._id || team?.id || ''),
    name: team?.name || '',
    pairName: pairDisplayName(team),
    officialTeamId: team?.officialTeamId || null,
    leaderPlayerId: team?.leaderPlayerId ? String(team.leaderPlayerId._id || team.leaderPlayerId) : null,
    players,
    gamesWon,
    currentScore,
    leading,
  }
}

function publicScorekeeper(user, { includePrivate = true } = {}) {
  if (!user) {
    return null
  }

  return {
    id: String(user._id || user.id),
    name: user.name || '',
    ...(includePrivate
      ? {
          email: user.email || '',
          role: user.role || '',
          employeeId: user.employeeId || null,
        }
      : {}),
  }
}

async function loadGamesAndEvents(matchId, session) {
  // MongoDB Atlas transactions reject concurrent operations on one session.
  const games = await queryWithSession(Game.find({ matchId }).sort({ gameNumber: 1 }), session)
  const events = await queryWithSession(ScoreEvent.find({ matchId }).sort({ recordedAt: 1, _id: 1 }), session)
  return { games, events }
}

function eventsForGame(events, gameId) {
  return events.filter((event) => idsAreEqual(event.gameId, gameId))
}

function latestActiveEvent(events) {
  const active = getActivePointEvents(events)
  return active.sort((left, right) => {
    const timeDifference = new Date(left.recordedAt) - new Date(right.recordedAt)
    if (timeDifference !== 0) return timeDifference
    return String(left._id).localeCompare(String(right._id))
  }).at(-1) || null
}

async function rebuildMatchState(match, tournament, config, session) {
  await ensureMatchSetSlots(match._id, config.bestOf, session)
  const { games, events } = await loadGamesAndEvents(match._id, session)
  const needed = gamesNeededToWin(config.bestOf)
  const teamAId = match.teamA._id || match.teamA
  const teamBId = match.teamB._id || match.teamB
  let gamesWonA = 0
  let gamesWonB = 0
  const setSlots = games.filter((game) => game.gameNumber <= config.bestOf)

  for (const game of setSlots) {
    const gameEvents = eventsForGame(events, game._id)
    const board = deriveScoreboard(gameEvents)
    const teamAScore = board.teamScores[String(teamAId)] || 0
    const teamBScore = board.teamScores[String(teamBId)] || 0
    const winnerSide = getGameWinnerSide(teamAScore, teamBScore, config)
    const hasPlay = Boolean(game.startedAt) || gameEvents.length > 0

    game.teamAScore = teamAScore
    game.teamBScore = teamBScore

    if (winnerSide) {
      game.status = GAME_STATUSES.COMPLETED
      game.winnerTeamId = winnerSide === 'A' ? teamAId : teamBId
      game.completedAt = game.completedAt || new Date()
      game.startedAt = game.startedAt || new Date()
      game.autoAwarded = false
      if (winnerSide === 'A') gamesWonA += 1
      else gamesWonB += 1
    } else {
      const wasAutoAwarded = Boolean(game.autoAwarded)
      game.winnerTeamId = undefined
      game.completedAt = undefined
      game.autoAwarded = false
      if (wasAutoAwarded && gameEvents.length === 0) {
        game.startedAt = undefined
        game.teamAScore = 0
        game.teamBScore = 0
        game.status = GAME_STATUSES.PENDING
      } else {
        game.status = hasPlay ? GAME_STATUSES.LIVE : GAME_STATUSES.PENDING
      }
    }
  }

  const setOne = setSlots.find((game) => game.gameNumber === 1)
  const setTwo = setSlots.find((game) => game.gameNumber === 2)
  const setThree = setSlots.find((game) => game.gameNumber === 3)
  const setThreeEvents = setThree ? eventsForGame(events, setThree._id) : []
  const straightSetsWinner =
    config.bestOf >= 3 &&
    setOne?.status === GAME_STATUSES.COMPLETED &&
    setTwo?.status === GAME_STATUSES.COMPLETED &&
    setOne.winnerTeamId &&
    idsAreEqual(setOne.winnerTeamId, setTwo.winnerTeamId) &&
    setThree &&
    setThreeEvents.length === 0
      ? setOne.winnerTeamId
      : null

  if (straightSetsWinner && setThree) {
    const winnerIsTeamA = idsAreEqual(straightSetsWinner, teamAId)
    setThree.teamAScore = winnerIsTeamA ? config.pointsPerGame : 0
    setThree.teamBScore = winnerIsTeamA ? 0 : config.pointsPerGame
    setThree.winnerTeamId = straightSetsWinner
    setThree.status = GAME_STATUSES.COMPLETED
    setThree.autoAwarded = true
    setThree.startedAt = setThree.startedAt || new Date()
    setThree.completedAt = setThree.completedAt || new Date()
    if (winnerIsTeamA) gamesWonA += 1
    else gamesWonB += 1
  }

  let teamATotalPoints = 0
  let teamBTotalPoints = 0
  for (const game of setSlots) {
    if (game.status === GAME_STATUSES.COMPLETED) {
      teamATotalPoints += game.teamAScore || 0
      teamBTotalPoints += game.teamBScore || 0
    }
  }
  match.teamATotalPoints = teamATotalPoints
  match.teamBTotalPoints = teamBTotalPoints

  const matchDecided = gamesWonA >= needed || gamesWonB >= needed
  const lastCompletedNumber = setSlots
    .filter((game) => game.status === GAME_STATUSES.COMPLETED)
    .reduce((highest, game) => Math.max(highest, game.gameNumber), 0)

  for (const game of setSlots) {
    if (game.status !== GAME_STATUSES.COMPLETED && game.status !== GAME_STATUSES.LIVE) {
      if (matchDecided) {
        game.status = GAME_STATUSES.NOT_REQUIRED
      } else if (lastCompletedNumber && game.gameNumber === lastCompletedNumber + 1) {
        game.status = GAME_STATUSES.READY
      } else {
        game.status = GAME_STATUSES.PENDING
      }
      game.winnerTeamId = undefined
      game.completedAt = undefined
      game.autoAwarded = false
    }

    await game.save(sessionOption(session))
  }

  if (matchDecided) {
    match.status = MATCH_STATUSES.COMPLETED
    match.winnerTeamId = gamesWonA > gamesWonB ? teamAId : teamBId
    match.completedAt = match.completedAt || new Date()
    match.startedAt = match.startedAt || new Date()
  } else if (
    match.startedAt ||
    setSlots.some((game) => game.status === GAME_STATUSES.LIVE || game.status === GAME_STATUSES.COMPLETED)
  ) {
    match.status = MATCH_STATUSES.LIVE
    match.winnerTeamId = undefined
    match.completedAt = undefined
  }

  await match.save(sessionOption(session))

  if (match.bracketKey || match.stage === 'knockout') {
    const tournamentId = match.tournamentId?._id || match.tournamentId
    await syncGroupAKnockoutProgression(tournamentId, session)
    await syncGroupBKnockoutProgression(tournamentId, session)
  }
}

function completedSetTotals(games) {
  return games
    .filter((game) => game.status === GAME_STATUSES.COMPLETED)
    .reduce(
      (totals, game) => ({
        teamA: totals.teamA + (game.teamAScore || 0),
        teamB: totals.teamB + (game.teamBScore || 0),
      }),
      { teamA: 0, teamB: 0 },
    )
}

function unusedSetsNeedRepair(match, games, config) {
  if (match.status !== MATCH_STATUSES.COMPLETED) {
    return false
  }

  const needed = gamesNeededToWin(config.bestOf)
  const teamAId = match.teamA._id || match.teamA
  const teamBId = match.teamB._id || match.teamB
  const gamesWonA = games.filter((game) => idsAreEqual(game.winnerTeamId, teamAId)).length
  const gamesWonB = games.filter((game) => idsAreEqual(game.winnerTeamId, teamBId)).length
  if (gamesWonA < needed && gamesWonB < needed) {
    return false
  }

  const totals = completedSetTotals(games)
  if ((match.teamATotalPoints || 0) !== totals.teamA || (match.teamBTotalPoints || 0) !== totals.teamB) {
    return true
  }

  const setOne = games.find((game) => game.gameNumber === 1)
  const setTwo = games.find((game) => game.gameNumber === 2)
  const setThree = games.find((game) => game.gameNumber === 3)
  if (
    setOne?.status === GAME_STATUSES.COMPLETED &&
    setTwo?.status === GAME_STATUSES.COMPLETED &&
    setOne.winnerTeamId &&
    idsAreEqual(setOne.winnerTeamId, setTwo.winnerTeamId) &&
    setThree &&
    setThree.status !== GAME_STATUSES.NOT_REQUIRED &&
    (setThree.status !== GAME_STATUSES.COMPLETED || !setThree.autoAwarded)
  ) {
    return true
  }

  return games.some(
    (game) =>
      game.gameNumber <= config.bestOf &&
      game.status !== GAME_STATUSES.COMPLETED &&
      game.status !== GAME_STATUSES.NOT_REQUIRED,
  )
}

function currentGameFrom(games) {
  const liveGame = games.find((game) => game.status === GAME_STATUSES.LIVE)
  if (liveGame) {
    return liveGame
  }

  const lastCompletedGame = [...games].reverse().find((game) => game.status === GAME_STATUSES.COMPLETED)
  if (lastCompletedGame) {
    return lastCompletedGame
  }

  return (
    games.find((game) => game.status === GAME_STATUSES.READY) ||
    games.find((game) => game.status === GAME_STATUSES.PENDING) ||
    games.at(-1) ||
    null
  )
}

function nextStartableSet(games, bestOf) {
  return (
    games.find((game) => game.status === GAME_STATUSES.READY && game.gameNumber <= bestOf) ||
    games.find((game) => game.status === GAME_STATUSES.PENDING && game.gameNumber <= bestOf) ||
    null
  )
}

async function buildScoreboard(actor, matchId, { publicView = false, session } = {}) {
  const { match, tournament, config } = await loadMatchContext(matchId, session)
  if (!publicView && !canViewScoreboard(actor, match, tournament)) {
    throw new AppError('You are not allowed to view this match.', 403)
  }

  if (session) {
    await ensureMatchSetSlots(match._id, config.bestOf, session)
  }
  let { games, events } = await loadGamesAndEvents(match._id, session)
  if (session && unusedSetsNeedRepair(match, games, config)) {
    await rebuildMatchState(match, tournament, config, session)
    ;({ games, events } = await loadGamesAndEvents(match._id, session))
  }
  const matchPoints = matchPointsForTeams(match, games)
  const teamAMatchPoints = matchPoints.teamA
  const teamBMatchPoints = matchPoints.teamB
  const matchBoard = deriveScoreboard(events)
  const currentGame = currentGameFrom(games)
  const liveGame = games.find((game) => game.status === GAME_STATUSES.LIVE)
  const readyNextSet = nextStartableSet(games, config.bestOf)
  const hasCompletedSet = games.some((game) => game.status === GAME_STATUSES.COMPLETED)
  const currentEvents = currentGame ? eventsForGame(events, currentGame._id) : []
  const currentBoard = deriveScoreboard(currentEvents)
  const teamAId = String(match.teamA._id || match.teamA)
  const teamBId = String(match.teamB._id || match.teamB)
  const teamAScore = currentGame ? currentGame.teamAScore : 0
  const teamBScore = currentGame ? currentGame.teamBScore : 0
  const gamesWonA = games.filter((game) => idsAreEqual(game.winnerTeamId, teamAId)).length
  const gamesWonB = games.filter((game) => idsAreEqual(game.winnerTeamId, teamBId)).length
  const lastEvent = latestActiveEvent(events)
  const scoringOpen =
    match.status === MATCH_STATUSES.LIVE &&
    currentGame?.status === GAME_STATUSES.LIVE &&
    !isGameComplete(teamAScore, teamBScore, config)

  const completedGames = games.filter((game) => game.status === GAME_STATUSES.COMPLETED)
  const teamATotalPoints = completedGames.reduce((total, game) => total + (game.teamAScore || 0), 0)
  const teamBTotalPoints = completedGames.reduce((total, game) => total + (game.teamBScore || 0), 0)
  const scoreboard = {
    publicView: Boolean(publicView),
    match: {
      id: String(match._id),
      matchNumber: formatMatchCode(match.matchNumber),
      matchCode: formatMatchCode(match.matchNumber),
      tournamentId: String(tournament._id),
      tournamentName: tournament.name,
      venue: tournament.venue || '',
      roundName: match.roundName || '',
      status: match.status,
      matchDate: formatDateOnly(match.matchDate) || formatDateOnly(match.scheduledAt),
      startTime: match.startTime || '',
      startedAt: match.startedAt || null,
      completedAt: match.completedAt || null,
      winnerTeamId: match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null,
      matchWinner: match.winnerTeamId ? String(match.winnerTeamId._id || match.winnerTeamId) : null,
      seriesId: match.seriesId ? String(match.seriesId._id || match.seriesId) : null,
      seriesMatchNumber: match.seriesMatchNumber || null,
      teamATotalPoints,
      teamBTotalPoints,
      totalRallyPoints: {
        teamA: teamATotalPoints,
        teamB: teamBTotalPoints,
      },
      teamAMatchPoints,
      teamBMatchPoints,
      matchPoints: {
        teamA: teamAMatchPoints,
        teamB: teamBMatchPoints,
      },
      court: match.courtId
        ? {
            id: String(match.courtId._id || match.courtId),
            name: match.courtId.name || '',
            code: match.courtId.code || '',
          }
        : null,
      assignedScorekeeper: publicScorekeeper(match.assignedScorekeeperId, {
        includePrivate: !publicView && canManageTournaments(actor),
      }),
    },
    scoringConfig: config,
    teamA: publicTeam(match.teamA, currentBoard.playerPoints, gamesWonA, teamAScore, teamAScore > teamBScore),
    teamB: publicTeam(match.teamB, currentBoard.playerPoints, gamesWonB, teamBScore, teamBScore > teamAScore),
    setsWon: {
      teamA: gamesWonA,
      teamB: gamesWonB,
    },
    setScores: games.map((game) => ({
      gameNumber: game.gameNumber,
      status: game.status,
      teamAScore: game.teamAScore,
      teamBScore: game.teamBScore,
      winnerTeamId: game.winnerTeamId ? String(game.winnerTeamId) : null,
      autoAwarded: Boolean(game.autoAwarded),
    })),
    currentGame: currentGame
      ? {
          id: String(currentGame._id),
          gameNumber: currentGame.gameNumber,
          status: currentGame.status,
          teamAScore: currentGame.teamAScore,
          teamBScore: currentGame.teamBScore,
          winnerTeamId: currentGame.winnerTeamId ? String(currentGame.winnerTeamId) : null,
          autoAwarded: Boolean(currentGame.autoAwarded),
        }
      : null,
    games: games.map((game) => ({
      id: String(game._id),
      gameNumber: game.gameNumber,
      status: game.status,
      teamAScore: game.teamAScore,
      teamBScore: game.teamBScore,
      winnerTeamId: game.winnerTeamId ? String(game.winnerTeamId) : null,
      autoAwarded: Boolean(game.autoAwarded),
    })),
    playerPoints: matchBoard.playerPoints,
    matchPlayerPoints: matchBoard.playerPoints,
    pointHistory: publicPointHistory(currentBoard.activeEvents),
    lastActiveEvent: lastEvent
      ? {
          id: String(lastEvent._id),
          playerId: String(lastEvent.playerId),
          teamId: String(lastEvent.teamId),
          gameId: String(lastEvent.gameId),
          eventType: lastEvent.eventType,
        }
      : null,
    permissions: publicView
      ? { canScore: false, canUndo: false, canCorrect: false, canStart: false, canStartNextGame: false }
      : {
          canScore: canScoreMatch(actor, match, tournament) && scoringOpen,
          canUndo: canScoreMatch(actor, match, tournament) && Boolean(lastEvent),
          canCorrect: canCorrectMatch(actor, match, tournament) && Boolean(lastEvent),
          canStart:
            canScoreMatch(actor, match, tournament) &&
            [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY].includes(match.status),
          canStartNextGame:
            canScoreMatch(actor, match, tournament) &&
            match.status === MATCH_STATUSES.LIVE &&
            !liveGame &&
            hasCompletedSet &&
            Boolean(readyNextSet),
        },
  }

  if (!publicView && canCorrectMatch(actor, match, tournament)) {
    scoreboard.activeEvents = getActivePointEvents(events).map((event) => ({
      id: String(event._id),
      gameId: String(event.gameId),
      teamId: String(event.teamId),
      playerId: String(event.playerId),
      eventType: event.eventType,
      recordedAt: event.recordedAt,
    }))
  }

  return scoreboard
}

async function publishScoreboard(matchId) {
  const scoreboard = await buildScoreboard(null, matchId, { publicView: true })
  emitMatchScoreUpdate(matchId, {
    ...scoreboard,
    publishedAt: new Date().toISOString(),
  })
  return scoreboard
}

function requireScoringAccess(actor, match, tournament) {
  if (!canScoreMatch(actor, match, tournament)) {
    throw new AppError('You are not allowed to score this match.', 403)
  }
}

function requireStartReady(match) {
  if (!match.courtId) {
    throw new AppError('Assign a court before starting live scoring.', 409)
  }
  if ([MATCH_STATUSES.CANCELLED, MATCH_STATUSES.COMPLETED].includes(match.status)) {
    throw new AppError('This match cannot be started.', 409)
  }
}

export async function getMatchScoreboard(actor, matchId) {
  return buildScoreboard(actor, matchId)
}

export async function getPublicMatchScoreboard(matchId) {
  return buildScoreboard(null, matchId, { publicView: true })
}

export async function startMatchScoring(actor, matchId) {
  const scoreboard = await withSafeTransaction(async (session) => {
    const { match, tournament } = await loadMatchContext(matchId, session)
    requireScoringAccess(actor, match, tournament)
    requireOpenTournament(tournament)
    requireStartReady(match)
    if (!match.teamA || !match.teamB) {
      throw new AppError('Both pairs must be confirmed before scoring can start.', 409)
    }

    if (match.status === MATCH_STATUSES.LIVE) {
      return buildScoreboard(actor, matchId, { session })
    }

    match.status = MATCH_STATUSES.LIVE
    match.startedAt = match.startedAt || new Date()
    await match.save(sessionOption(session))

    await ensureMatchSetSlots(match._id, resolveScoringConfig(tournament.scoringConfig).bestOf, session)
    const existingGame = await queryWithSession(Game.findOne({ matchId: match._id, gameNumber: 1 }), session)
    if (existingGame) {
      existingGame.status = GAME_STATUSES.LIVE
      existingGame.startedAt = existingGame.startedAt || new Date()
      await existingGame.save(sessionOption(session))
    } else {
      await assertGameIntegrity({ matchId: match._id, gameNumber: 1 })
      await Game.create(
        [
          {
            matchId: match._id,
            gameNumber: 1,
            status: GAME_STATUSES.LIVE,
            startedAt: new Date(),
          },
        ],
        sessionOption(session),
      )
    }

    return buildScoreboard(actor, matchId, { session })
  })

  await publishScoreboard(matchId)
  return scoreboard
}

export async function startNextGame(actor, matchId) {
  const scoreboard = await withSafeTransaction(async (session) => {
    const { match, tournament, config } = await loadMatchContext(matchId, session)
    requireScoringAccess(actor, match, tournament)
    requireOpenTournament(tournament)

    if (match.status !== MATCH_STATUSES.LIVE) {
      throw new AppError('The next game can only start while the match is live.', 409)
    }

    const games = await queryWithSession(Game.find({ matchId: match._id }).sort({ gameNumber: 1 }), session)
    const live = games.find((game) => game.status === GAME_STATUSES.LIVE)
    if (live) {
      return buildScoreboard(actor, matchId, { session })
    }

    const lastCompletedSet = [...games].reverse().find((game) => game.status === GAME_STATUSES.COMPLETED)
    if (!lastCompletedSet) {
      throw new AppError('The current set must be completed before starting the next set.', 409)
    }

    const gamesWonA = games.filter((game) => idsAreEqual(game.winnerTeamId, match.teamA._id || match.teamA)).length
    const gamesWonB = games.filter((game) => idsAreEqual(game.winnerTeamId, match.teamB._id || match.teamB)).length
    if (gamesWonA >= gamesNeededToWin(config.bestOf) || gamesWonB >= gamesNeededToWin(config.bestOf)) {
      throw new AppError('The match is already complete. A further set is not required.', 409)
    }

    const nextSet = nextStartableSet(games, config.bestOf)
    if (!nextSet || nextSet.status === GAME_STATUSES.NOT_REQUIRED) {
      throw new AppError('There is no ready set to start.', 409)
    }
    if (nextSet.gameNumber > config.bestOf) {
      throw new AppError(`A match cannot contain more than ${config.bestOf} sets.`, 400)
    }
    if (nextSet.gameNumber !== lastCompletedSet.gameNumber + 1) {
      throw new AppError('The current set must be completed before starting the next set.', 409)
    }

    nextSet.status = GAME_STATUSES.LIVE
    nextSet.startedAt = nextSet.startedAt || new Date()
    await nextSet.save(sessionOption(session))
    return buildScoreboard(actor, matchId, { session })
  })

  await publishScoreboard(matchId)
  return scoreboard
}

async function findExistingClientEvent(matchId, clientEventId, session) {
  if (!clientEventId) {
    return null
  }
  return queryWithSession(ScoreEvent.findOne({ matchId, clientEventId }), session)
}

export async function recordPoint(actor, matchId, payload = {}) {
  const clientEventId = payload.clientEventId ? String(payload.clientEventId).trim() : ''
  const scoreboard = await withSafeTransaction(async (session) => {
    const { match, tournament, config } = await loadMatchContext(matchId, session)
    requireScoringAccess(actor, match, tournament)
    requireOpenTournament(tournament)

    const existing = await findExistingClientEvent(match._id, clientEventId, session)
    if (existing) {
      return buildScoreboard(actor, matchId, { session })
    }

    if (match.status === MATCH_STATUSES.COMPLETED) {
      throw new AppError('Scoring is closed because this match is completed.', 409)
    }
    if (match.status !== MATCH_STATUSES.LIVE) {
      throw new AppError('Start the match before recording points.', 409)
    }

    const games = await queryWithSession(Game.find({ matchId: match._id }).sort({ gameNumber: 1 }), session)
    const game = games.find((item) => item.status === GAME_STATUSES.LIVE)
    if (!game) {
      throw new AppError('There is no live game to score.', 409)
    }

    const teamId = payload.teamId
    const playerId = payload.playerId
    await assertScoreEventIntegrity({
      tournamentId: tournament._id,
      matchId: match._id,
      gameId: game._id,
      teamId,
      playerId,
      eventType: SCORE_EVENT_TYPES.POINT,
    })

    const events = await queryWithSession(ScoreEvent.find({ matchId: match._id, gameId: game._id }), session)
    const board = deriveScoreboard(events)
    const teamAScore = board.teamScores[String(match.teamA._id || match.teamA)] || 0
    const teamBScore = board.teamScores[String(match.teamB._id || match.teamB)] || 0
    assertPointAllowed(teamAScore, teamBScore, config)

    const pointNumber = getActivePointEvents(events).length + 1

    try {
      await ScoreEvent.create(
        [
          {
            tournamentId: tournament._id,
            matchId: match._id,
            gameId: game._id,
            teamId,
            playerId,
            pointNumber,
            eventType: SCORE_EVENT_TYPES.POINT,
            action: SCORE_EVENT_ACTIONS.POINT_AWARDED,
            recordedBy: actor._id,
            recordedAt: new Date(),
            ...(clientEventId ? { clientEventId } : {}),
          },
        ],
        sessionOption(session),
      )
    } catch (error) {
      if (error?.code === 11000 && clientEventId) {
        return buildScoreboard(actor, matchId, { session })
      }
      throw error
    }

    await rebuildMatchState(match, tournament, config, session)
    return buildScoreboard(actor, matchId, { session })
  })

  await publishScoreboard(matchId)
  return scoreboard
}

export async function undoLastPoint(actor, matchId, payload = {}) {
  const clientEventId = payload.clientEventId
    ? String(payload.clientEventId).trim()
    : ''

  const scoreboard = await withSafeTransaction(async (session) => {
    const { match, tournament, config } = await loadMatchContext(
      matchId,
      session,
    )

    requireScoringAccess(actor, match, tournament)

    // Completed tournament: only authorized tournament managers can undo.
    requireOpenTournament(tournament, {
      allowCompletedCorrection: canManageTournaments(actor),
    })

    // Completed match: only authorized administrators can undo.
    if (
      match.status === MATCH_STATUSES.COMPLETED &&
      !canManageTournaments(actor)
    ) {
      throw new AppError(
        'Completed match results can only be changed by an authorized administrator.',
        403,
      )
    }

    // Prevent duplicate undo requests.
    const existing = await findExistingClientEvent(
      match._id,
      clientEventId,
      session,
    )

    if (existing) {
      return buildScoreboard(actor, matchId, { session })
    }

    // Load all scoring events.
    const events = await queryWithSession(
      ScoreEvent.find({ matchId: match._id }),
      session,
    )

    // Find the latest active point.
    const lastEvent = latestActiveEvent(events)

    if (!lastEvent) {
      throw new AppError('There is no scoring event to undo.', 409)
    }

    // Validate that this point has not already been reversed.
    await assertScoreEventReversal({
      matchId: match._id,
      gameId: lastEvent.gameId,
      eventType: SCORE_EVENT_TYPES.UNDO,
      relatedEventId: lastEvent._id,
    })

    // Create an audit record instead of deleting the original point.
    await ScoreEvent.create(
      [
        {
          tournamentId: tournament._id,
          matchId: match._id,
          gameId: lastEvent.gameId,
          teamId: lastEvent.teamId,
          playerId: lastEvent.playerId,
          pointNumber: lastEvent.pointNumber,
          eventType: SCORE_EVENT_TYPES.UNDO,
          action: SCORE_EVENT_ACTIONS.POINT_UNDONE,
          relatedEventId: lastEvent._id,
          recordedBy: actor._id,
          recordedAt: new Date(),
          ...(clientEventId ? { clientEventId } : {}),
        },
      ],
      sessionOption(session),
    )

    // Recalculate scores, set status and match status.
    await rebuildMatchState(match, tournament, config, session)

    return buildScoreboard(actor, matchId, { session })
  })

  // Publish the updated scoreboard to public viewers.
  await publishScoreboard(matchId)

  return scoreboard
}



export async function correctPoint(actor, matchId, payload = {}) {
  const clientEventId = payload.clientEventId ? String(payload.clientEventId).trim() : ''
  const scoreboard = await withSafeTransaction(async (session) => {
    const { match, tournament, config } = await loadMatchContext(matchId, session)
    if (!canCorrectMatch(actor, match, tournament)) {
      throw new AppError('You are not allowed to correct scoring for this match.', 403)
    }
    requireOpenTournament(tournament, { allowCompletedCorrection: true })

    const existing = await findExistingClientEvent(match._id, clientEventId, session)
    if (existing) {
      return buildScoreboard(actor, matchId, { session })
    }

    const reason = String(payload.correctionReason || payload.reason || '').trim()
    if (!reason) {
      throw new AppError('A correction reason is required.', 400)
    }

    const events = await queryWithSession(ScoreEvent.find({ matchId: match._id }), session)
    const relatedEventId = payload.eventId || latestActiveEvent(events)?._id
    if (!relatedEventId) {
      throw new AppError('There is no scoring event to correct.', 409)
    }

    const relatedEvent = events.find((event) => idsAreEqual(event._id, relatedEventId))
    if (!relatedEvent) {
      throw new AppError('The referenced score event does not exist.', 400)
    }

    await assertScoreEventReversal({
      matchId: match._id,
      gameId: relatedEvent.gameId,
      eventType: SCORE_EVENT_TYPES.CORRECTION,
      relatedEventId: relatedEvent._id,
    })

    await assertScoreEventIntegrity({
      tournamentId: tournament._id,
      matchId: match._id,
      gameId: relatedEvent.gameId,
      teamId: payload.teamId,
      playerId: payload.playerId,
      eventType: SCORE_EVENT_TYPES.CORRECTION,
    })

    await ScoreEvent.create(
      [
        {
          tournamentId: tournament._id,
          matchId: match._id,
          gameId: relatedEvent.gameId,
          teamId: payload.teamId,
          playerId: payload.playerId,
          pointNumber: relatedEvent.pointNumber,
          eventType: SCORE_EVENT_TYPES.CORRECTION,
          action: SCORE_EVENT_ACTIONS.POINT_CORRECTED,
          relatedEventId: relatedEvent._id,
          correctionReason: reason,
          recordedBy: actor._id,
          recordedAt: new Date(),
          ...(clientEventId ? { clientEventId } : {}),
        },
      ],
      sessionOption(session),
    )

    await rebuildMatchState(match, tournament, config, session)
    return buildScoreboard(actor, matchId, { session })
  })

  await publishScoreboard(matchId)
  return scoreboard
}

function buildPlayerTotals(tournament, teams, events) {
  const totals = deriveScoreboard(events).playerPoints
  const players = []

  for (const team of teams) {
    for (const player of team.players || []) {
      const playerId = String(player._id || player.id)
      players.push({
        playerId,
        playerName: player.name,
        profileImage: player.profileImage || '',
        teamId: String(team._id),
        teamName: team.name,
        tournamentId: String(tournament._id),
        tournamentName: tournament.name,
        totalPoints: totals[playerId] || 0,
      })
    }
  }

  players.sort((left, right) => right.totalPoints - left.totalPoints || left.playerName.localeCompare(right.playerName))
  return {
    players,
    hasScoringEvents: getActivePointEvents(events).length > 0,
  }
}

function toPublicAwardPlayer(player) {
  return {
    playerId: player.playerId,
    playerName: player.playerName,
    profileImage: player.profileImage || '',
    teamId: player.teamId,
    teamName: player.teamName,
    totalPoints: player.totalPoints,
  }
}

export function buildManOfTheTournamentResult(tournament, players, hasScoringEvents) {
  const scoringPlayers = players.filter((player) => player.totalPoints > 0)
  const highestPoints = scoringPlayers[0]?.totalPoints || 0
  const winners = highestPoints > 0 ? scoringPlayers.filter((player) => player.totalPoints === highestPoints) : []
  const isFinal = tournament.status === TOURNAMENT_STATUSES.COMPLETED
  const awardState = winners.length === 0 ? 'empty' : isFinal ? 'final' : 'provisional'

  return {
    tournamentId: String(tournament._id),
    tournamentName: tournament.name,
    tournamentStatus: tournament.status,
    isFinal,
    awardState,
    highestPoints,
    isTie: winners.length > 1,
    winners,
    ranking: scoringPlayers.slice(0, 5),
    hasScoringEvents,
  }
}

function toPublicManOfTheTournament(award) {
  return {
    tournamentId: award.tournamentId,
    tournamentName: award.tournamentName,
    tournamentStatus: award.tournamentStatus,
    isFinal: award.isFinal,
    awardState: award.awardState,
    highestPoints: award.highestPoints,
    isTie: award.isTie,
    hasScoringEvents: award.hasScoringEvents,
    winners: award.winners.map(toPublicAwardPlayer),
  }
}

async function loadTournamentPlayerTotals(actor, tournamentId) {
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  if (!canAccessTournament(actor, tournament)) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  const [teams, events] = await Promise.all([
    Team.find({ tournamentId }).populate('players', 'name profileImage').lean(),
    ScoreEvent.find({ tournamentId }).lean(),
  ])

  return {
    tournament,
    ...buildPlayerTotals(tournament, teams, events),
  }
}

export async function getTournamentPlayerStats(actor, tournamentId) {
  const { tournament, players } = await loadTournamentPlayerTotals(actor, tournamentId)
  return { tournamentId: String(tournament._id), tournamentName: tournament.name, players }
}

export async function getManOfTheTournament(actor, tournamentId) {
  const { tournament, players, hasScoringEvents } = await loadTournamentPlayerTotals(actor, tournamentId)
  return buildManOfTheTournamentResult(tournament, players, hasScoringEvents)
}

const PUBLIC_DASHBOARD_STATUS_ORDER = Object.freeze({
  [TOURNAMENT_STATUSES.ONGOING]: 0,
  [TOURNAMENT_STATUSES.COMPLETED]: 1,
  [TOURNAMENT_STATUSES.UPCOMING]: 2,
  [TOURNAMENT_STATUSES.REGISTRATION]: 3,
  [TOURNAMENT_STATUSES.DRAFT]: 4,
})

export async function getPublicDashboardManOfTheTournament(query = {}) {
  const page = Math.max(Number(query.page) || 1, 1)
  const limit = Math.min(Math.max(Number(query.limit) || 6, 1), 12)

  const tournaments = await Tournament.find({
    status: { $ne: TOURNAMENT_STATUSES.CANCELLED },
  })
    .select('name status updatedAt')
    .lean()

  const tournamentIds = tournaments.map((tournament) => tournament._id)
  const [teams, events] = tournamentIds.length
    ? await Promise.all([
        Team.find({ tournamentId: { $in: tournamentIds } }).populate('players', 'name profileImage').lean(),
        ScoreEvent.find({ tournamentId: { $in: tournamentIds } }).lean(),
      ])
    : [[], []]

  const teamsByTournament = new Map()
  for (const team of teams) {
    const key = String(team.tournamentId)
    if (!teamsByTournament.has(key)) {
      teamsByTournament.set(key, [])
    }
    teamsByTournament.get(key).push(team)
  }

  const eventsByTournament = new Map()
  for (const event of events) {
    const key = String(event.tournamentId)
    if (!eventsByTournament.has(key)) {
      eventsByTournament.set(key, [])
    }
    eventsByTournament.get(key).push(event)
  }

  const items = tournaments
    .map((tournament) => {
      const key = String(tournament._id)
      const { players, hasScoringEvents } = buildPlayerTotals(
        tournament,
        teamsByTournament.get(key) || [],
        eventsByTournament.get(key) || [],
      )
      return {
        tournament,
        award: toPublicManOfTheTournament(buildManOfTheTournamentResult(tournament, players, hasScoringEvents)),
      }
    })
    .filter(({ tournament, award }) => {
      if ([TOURNAMENT_STATUSES.ONGOING, TOURNAMENT_STATUSES.COMPLETED].includes(tournament.status)) {
        return true
      }
      return award.hasScoringEvents
    })
    .sort((left, right) => {
      const statusDifference =
        (PUBLIC_DASHBOARD_STATUS_ORDER[left.tournament.status] ?? 9) -
        (PUBLIC_DASHBOARD_STATUS_ORDER[right.tournament.status] ?? 9)
      if (statusDifference !== 0) {
        return statusDifference
      }
      return new Date(right.tournament.updatedAt || 0) - new Date(left.tournament.updatedAt || 0)
    })
    .map(({ award }) => award)

  const total = items.length
  const start = (page - 1) * limit

  return {
    items: items.slice(start, start + limit),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  }
}

export async function listPublicLiveMatches() {
  const matches = await Match.find({ status: MATCH_STATUSES.LIVE }).sort({
    startedAt: -1,
    matchDate: 1,
    startTime: 1,
  })

  const existingTournamentIds = await existingTournamentIdsFor(matches)

  const items = []
  for (const match of matches) {
    if (!matchHasExistingTournament(match, existingTournamentIds)) {
      continue
    }
    items.push(await buildScoreboard(null, match._id, { publicView: true }))
  }
  return items
}

export async function listLiveMatches(actor) {
  const filter = {
    status: { $in: [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED] },
  }
  if (actor.role === USER_ROLES.TOURNAMENT_ADMIN) {
    const tournaments = await Tournament.find({
      $or: [{ assignedAdminIds: actor._id }, { _id: { $in: actor.authorizedTournamentIds || [] } }],
    }).select('_id')
    filter.tournamentId = { $in: tournaments.map((item) => item._id) }
  }

  // Read stored tournament references before populate. Missing tournaments are
  // skipped so one orphan match cannot fail the whole live-match list.
  const matches = await Match.find(filter).sort({ status: 1, matchDate: 1, startTime: 1 })
  const existingTournamentIds = await existingTournamentIdsFor(matches)
  const items = []
  for (const match of matches) {
    if (!matchHasExistingTournament(match, existingTournamentIds)) {
      continue
    }
    items.push(await buildScoreboard(actor, match._id))
  }
  return items
}

export async function getMatchScoreSummary(matchId) {
  try {
    const scoreboard = await getPublicMatchScoreboard(matchId)
    return {
      teamAScore: scoreboard.teamA.currentScore,
      teamBScore: scoreboard.teamB.currentScore,
      teamAGamesWon: scoreboard.teamA.gamesWon,
      teamBGamesWon: scoreboard.teamB.gamesWon,
      teamASetsWon: scoreboard.teamA.gamesWon,
      teamBSetsWon: scoreboard.teamB.gamesWon,
      currentGame: scoreboard.currentGame?.gameNumber || null,
      currentSet: scoreboard.currentGame?.gameNumber || null,
      currentSetStatus: scoreboard.currentGame?.status || null,
      teamATotalPoints: scoreboard.match.teamATotalPoints || 0,
      teamBTotalPoints: scoreboard.match.teamBTotalPoints || 0,
      teamAMatchPoints: scoreboard.match.teamAMatchPoints || 0,
      teamBMatchPoints: scoreboard.match.teamBMatchPoints || 0,
      status: scoreboard.match.status,
    }
  } catch {
    return null
  }
}
