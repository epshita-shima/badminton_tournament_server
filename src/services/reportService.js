import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Player } from '../models/Player.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { formatDateOnly, parseDateOnly } from '../utils/dateOnly.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canManageTournaments } from './permissionService.js'
import { buildAccessFilter, canAccessTournament } from './tournamentService.js'
import { buildTeamStandings } from './standingsService.js'
import { buildTablePdf } from '../utils/simplePdf.js'

const DEFAULT_MATCH_STATUSES = [
  MATCH_STATUSES.SCHEDULED,
  MATCH_STATUSES.READY,
  MATCH_STATUSES.LIVE,
  MATCH_STATUSES.COMPLETED,
]

function canExportReports(actor) {
  return canManageTournaments(actor)
}

function canViewTeamReports(actor) {
  return actor?.role !== USER_ROLES.SCOREKEEPER
}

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

function playerNames(team) {
  const players = team?.players || []
  return {
    player1: players[0]?.name || '',
    player2: players[1]?.name || '',
  }
}

function leaderName(team) {
  const leaderId = team?.leaderPlayerId ? String(team.leaderPlayerId._id || team.leaderPlayerId) : ''
  const leader = (team?.players || []).find((player) => String(player._id || player) === leaderId)
  return leader?.name || ''
}

function setScoreLabel(game) {
  if (!game) {
    return '-'
  }
  if (game.status === GAME_STATUSES.NOT_REQUIRED) {
    return '-'
  }
  if (game.autoAwarded) {
    return 'Auto-awarded (15–0)'
  }
  if ([GAME_STATUSES.COMPLETED, GAME_STATUSES.LIVE].includes(game.status)) {
    return `${game.teamAScore ?? 0}-${game.teamBScore ?? 0}`
  }
  return '-'
}

function winnerName(match) {
  if (match.status !== MATCH_STATUSES.COMPLETED || !match.winnerTeamId) {
    return ''
  }
  if (idsAreEqual(match.winnerTeamId, match.teamA?._id || match.teamA)) {
    return match.teamA?.name || ''
  }
  if (idsAreEqual(match.winnerTeamId, match.teamB?._id || match.teamB)) {
    return match.teamB?.name || ''
  }
  return ''
}

async function loadGamesByMatch(matchIds) {
  const gamesByMatch = new Map()
  if (!matchIds.length) {
    return gamesByMatch
  }
  const games = await Game.find({ matchId: { $in: matchIds } }).sort({ gameNumber: 1 }).lean()
  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }
  return gamesByMatch
}

export async function getMatchScheduleReport(actor, query = {}) {
  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  const filter = { tournamentId: tournament._id }

  if (query.status) {
    if (!Object.values(MATCH_STATUSES).includes(query.status)) {
      throw new AppError('Invalid match status.', 400)
    }
    filter.status = query.status
  } else {
    filter.status = { $in: DEFAULT_MATCH_STATUSES }
  }

  if (query.teamId) {
    assertValidObjectId(query.teamId, 'teamId')
    filter.$or = [{ teamA: query.teamId }, { teamB: query.teamId }]
  }

  if (query.dateFrom || query.dateTo) {
    filter.matchDate = {}
    if (query.dateFrom) {
      filter.matchDate.$gte = parseDateOnly(query.dateFrom, 'dateFrom')
    }
    if (query.dateTo) {
      const end = parseDateOnly(query.dateTo, 'dateTo')
      end.setUTCHours(23, 59, 59, 999)
      filter.matchDate.$lte = end
    }
  }

  const matches = await Match.find(filter)
    .populate({ path: 'teamA', populate: { path: 'players', select: 'name' } })
    .populate({ path: 'teamB', populate: { path: 'players', select: 'name' } })
    .populate('courtId', 'name code')
    .sort({ matchDate: 1, startTime: 1, matchNumber: 1 })

  const gamesByMatch = await loadGamesByMatch(matches.map((match) => match._id))
  const selectedTeam = query.teamId ? await Team.findById(query.teamId).select('name') : null

  const rows = matches.map((match, index) => {
    const games = gamesByMatch.get(String(match._id)) || []
    const teamAPlayers = playerNames(match.teamA)
    const teamBPlayers = playerNames(match.teamB)
    return {
      slNo: index + 1,
      matchNumber: formatMatchCode(match.matchNumber),
      teamAName: match.teamA?.name || '',
      teamAPlayer1: teamAPlayers.player1,
      teamAPlayer2: teamAPlayers.player2,
      teamBName: match.teamB?.name || '',
      teamBPlayer1: teamBPlayers.player1,
      teamBPlayer2: teamBPlayers.player2,
      matchDate: formatDateOnly(match.matchDate) || '',
      startTime: match.startTime || '',
      court: match.courtId?.name || '',
      set1Score: setScoreLabel(games.find((game) => game.gameNumber === 1)),
      set2Score: setScoreLabel(games.find((game) => game.gameNumber === 2)),
      set3Score: setScoreLabel(games.find((game) => game.gameNumber === 3)),
      winningTeam: winnerName(match),
      matchStatus: match.status,
    }
  })

  return {
    title: 'Match Schedule & Results',
    generatedAt: new Date().toISOString(),
    tournament: { id: String(tournament._id), name: tournament.name },
    team: selectedTeam ? { id: String(selectedTeam._id), name: selectedTeam.name } : null,
    filters: {
      tournamentId: String(tournament._id),
      teamId: query.teamId || '',
      status: query.status || '',
      dateFrom: query.dateFrom || '',
      dateTo: query.dateTo || '',
    },
    permissions: {
      canExport: canExportReports(actor),
    },
    rows,
  }
}

export async function getTeamReport(actor, query = {}) {
  if (!canViewTeamReports(actor)) {
    throw new AppError('You are not allowed to view team reports.', 403)
  }
  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  if (!query.teamId) {
    throw new AppError('Team is required.', 400)
  }
  assertValidObjectId(query.teamId, 'teamId')

  const team = await Team.findById(query.teamId)
    .populate('players', 'name')
    .populate('tournamentId', 'name')
  if (!team) {
    throw new AppError('Team not found.', 404)
  }
  if (!idsAreEqual(team.tournamentId?._id || team.tournamentId, tournament._id)) {
    throw new AppError('This team does not belong to the selected tournament.', 400)
  }

  if (query.playerId) {
    assertValidObjectId(query.playerId, 'playerId')
    const player = await Player.findById(query.playerId).select('name')
    if (!player) {
      throw new AppError('Player not found.', 404)
    }
    const belongs = (team.players || []).some((item) => idsAreEqual(item._id || item, player._id))
    if (!belongs) {
      throw new AppError('This player does not belong to the selected team.', 400)
    }
  }

  const standings = await buildTeamStandings(tournament._id)
  const performance = standings.find((row) => row.teamId === String(team._id)) || {
    matchesPlayed: 0,
    matchesWon: 0,
    matchesLost: 0,
    tournamentPoints: 0,
    setsWon: 0,
    setsLost: 0,
    totalPointsScored: 0,
    totalPointsConceded: 0,
  }

  const matches = await Match.find({
    tournamentId: tournament._id,
    $or: [{ teamA: team._id }, { teamB: team._id }],
  })
    .populate('teamA', 'name')
    .populate('teamB', 'name')
    .sort({ matchDate: 1, startTime: 1, matchNumber: 1 })

  const gamesByMatch = await loadGamesByMatch(matches.map((match) => match._id))
  const history = matches.map((match) => {
    const isTeamA = idsAreEqual(match.teamA?._id || match.teamA, team._id)
    const opponent = isTeamA ? match.teamB : match.teamA
    const games = gamesByMatch.get(String(match._id)) || []
    const setScores = [1, 2, 3]
      .map((gameNumber) => {
        const game = games.find((item) => item.gameNumber === gameNumber)
        if (!game || game.status === GAME_STATUSES.NOT_REQUIRED) {
          return '-'
        }
        if (game.autoAwarded) {
          return 'Auto-awarded (15–0)'
        }
        if ([GAME_STATUSES.COMPLETED, GAME_STATUSES.LIVE].includes(game.status)) {
          const teamScore = isTeamA ? game.teamAScore : game.teamBScore
          const opponentScore = isTeamA ? game.teamBScore : game.teamAScore
          return `${teamScore ?? 0}-${opponentScore ?? 0}`
        }
        return '-'
      })
      .join(', ')

    return {
      matchNumber: formatMatchCode(match.matchNumber),
      opponentTeam: opponent?.name || '',
      matchDate: formatDateOnly(match.matchDate) || '',
      finalSetScores: setScores,
      winningTeam: winnerName(match),
      matchStatus: match.status,
    }
  })

  const players = playerNames(team)
  return {
    title: 'Team Report',
    generatedAt: new Date().toISOString(),
    tournament: { id: String(tournament._id), name: tournament.name },
    team: {
      id: String(team._id),
      name: team.name,
      tournamentName: tournament.name,
      leader: leaderName(team),
      player1: players.player1,
      player2: players.player2,
      registrationDate: formatDateOnly(team.createdAt) || '',
    },
    player: query.playerId
      ? {
          id: String(query.playerId),
          name: (team.players || []).find((item) => idsAreEqual(item._id, query.playerId))?.name || '',
        }
      : null,
    performance,
    history,
    permissions: {
      canExport: canExportReports(actor),
    },
  }
}

export async function listReportTeams(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const teams = await Team.find({ tournamentId: tournament._id })
    .populate('players', 'name')
    .select('name players leaderPlayerId')
    .sort({ name: 1 })

  return teams.map((team) => ({
    id: String(team._id),
    name: team.name,
    players: (team.players || []).map((player) => ({
      id: String(player._id || player),
      name: player.name || '',
    })),
  }))
}

export async function listReportTournaments(actor) {
  const filter = await buildAccessFilter(actor)
  const tournaments = await Tournament.find(filter).select('name status').sort({ name: 1 }).lean()
  return tournaments.map((tournament) => ({
    id: String(tournament._id),
    name: tournament.name,
    status: tournament.status,
  }))
}

function formatGeneratedAt(value) {
  return new Date(value).toLocaleString('en-GB', { hour12: false })
}

export async function buildMatchSchedulePdf(actor, query) {
  if (!canExportReports(actor)) {
    throw new AppError('You are not allowed to export reports.', 403)
  }
  const report = await getMatchScheduleReport(actor, query)
  return {
    filename: `match-schedule-results-${report.tournament.name.replace(/[^\w]+/g, '-')}.pdf`,
    buffer: buildTablePdf({
      title: report.title,
      subtitleLines: [
        `Tournament: ${report.tournament.name}`,
        report.team ? `Team: ${report.team.name}` : 'Team: All teams',
        `Generated: ${formatGeneratedAt(report.generatedAt)}`,
      ],
      columns: [
        { key: 'slNo', label: 'SL', weight: 0.5 },
        { key: 'matchNumber', label: 'Match', weight: 0.9 },
        { key: 'teamAName', label: 'Team A', weight: 1.2 },
        { key: 'teamAPlayer1', label: 'A Player 1', weight: 1.1 },
        { key: 'teamAPlayer2', label: 'A Player 2', weight: 1.1 },
        { key: 'teamBName', label: 'Team B', weight: 1.2 },
        { key: 'teamBPlayer1', label: 'B Player 1', weight: 1.1 },
        { key: 'teamBPlayer2', label: 'B Player 2', weight: 1.1 },
        { key: 'matchDate', label: 'Date', weight: 0.9 },
        { key: 'startTime', label: 'Time', weight: 0.7 },
        { key: 'court', label: 'Court', weight: 0.8 },
        { key: 'set1Score', label: 'Set 1', weight: 0.7 },
        { key: 'set2Score', label: 'Set 2', weight: 0.7 },
        { key: 'set3Score', label: 'Set 3', weight: 0.7 },
        { key: 'winningTeam', label: 'Winner', weight: 1.1 },
        { key: 'matchStatus', label: 'Status', weight: 0.9 },
      ],
      rows: report.rows,
    }),
  }
}

export async function buildTeamReportPdf(actor, query) {
  if (!canExportReports(actor)) {
    throw new AppError('You are not allowed to export reports.', 403)
  }
  const report = await getTeamReport(actor, query)
  return {
    filename: `team-report-${report.team.name.replace(/[^\w]+/g, '-')}.pdf`,
    buffer: buildTablePdf({
      title: report.title,
      subtitleLines: [
        `Tournament: ${report.tournament.name}`,
        `Team: ${report.team.name}`,
        `Leader: ${report.team.leader || '-'}`,
        `Players: ${report.team.player1 || '-'} / ${report.team.player2 || '-'}`,
        `Registration date: ${report.team.registrationDate || '-'}`,
        `Played ${report.performance.matchesPlayed} · Won ${report.performance.matchesWon} · Lost ${report.performance.matchesLost} · Points ${report.performance.tournamentPoints}`,
        `Sets ${report.performance.setsWon}-${report.performance.setsLost} · Rally ${report.performance.totalPointsScored}-${report.performance.totalPointsConceded}`,
        `Generated: ${formatGeneratedAt(report.generatedAt)}`,
      ],
      columns: [
        { key: 'matchNumber', label: 'Match', weight: 1 },
        { key: 'opponentTeam', label: 'Opponent', weight: 1.6 },
        { key: 'matchDate', label: 'Date', weight: 1.1 },
        { key: 'finalSetScores', label: 'Set Scores', weight: 1.8 },
        { key: 'winningTeam', label: 'Winner', weight: 1.5 },
        { key: 'matchStatus', label: 'Status', weight: 1 },
      ],
      rows: report.history,
    }),
  }
}

export function reportRoleSummary(actor) {
  return {
    canExport: canExportReports(actor),
    canViewTeamReports: canViewTeamReports(actor),
    role: actor.role,
    isViewer: actor.role === USER_ROLES.VIEWER,
  }
}
