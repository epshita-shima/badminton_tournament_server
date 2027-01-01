import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Player } from '../models/Player.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GAME_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { formatDateOnly, parseDateOnly, weekdayInDhaka } from '../utils/dateOnly.js'
import { publicGroupFields } from '../utils/groupDisplay.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { scheduleStageLabel, tournamentDateRange } from '../utils/scheduleScores.js'
import { idsAreEqual } from '../utils/objectId.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canManageTournaments } from './permissionService.js'
import { buildAccessFilter, canAccessTournament } from './tournamentService.js'
import { matchTournamentPointsDisplay } from './standingsCalculation.js'
import { buildLeagueTables, buildTeamStandings } from './standingsService.js'
import { buildLeagueQualificationReview } from './qualificationReviewService.js'
import { withSafeTransaction } from './transactionService.js'
import { syncGroupAKnockoutProgression } from './groupAKnockoutService.js'
import { syncGroupBKnockoutProgression } from './groupBKnockoutService.js'
import { buildTablePdf } from '../utils/simplePdf.js'
import { pairDisplayName, pairIdentityLabel, teamPairPopulate } from '../utils/teamDisplay.js'
import { applyCompetitionFilter, competitionLabel } from '../utils/competitionLabel.js'

const DEFAULT_MATCH_STATUSES = [
  MATCH_STATUSES.SCHEDULED,
  MATCH_STATUSES.READY,
  MATCH_STATUSES.LIVE,
  MATCH_STATUSES.COMPLETED,
]

function canExportReports(actor) {
  return canManageTournaments(actor) || Boolean(actor?.isPublic)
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

function winningTeamOf(match) {
  if (match.status !== MATCH_STATUSES.COMPLETED || !match.winnerTeamId) {
    return null
  }
  return [match.teamA, match.teamB].find((team) => team && idsAreEqual(match.winnerTeamId, team._id || team)) || null
}

function winnerFields(match) {
  const winner = winningTeamOf(match)
  return {
    winningTeam: winner?.name || '',
    winnerPairName: winner ? pairDisplayName(winner) : '',
  }
}

function tournamentPointsFields(match, games) {
  const points = matchTournamentPointsDisplay(match, games)
  return {
    teamATournamentPoints: points.teamA,
    teamBTournamentPoints: points.teamB,
    team1TournamentPoints: points.teamA,
    team2TournamentPoints: points.teamB,
    tournamentPointsFinal: points.final,
    tournamentPointsStatus: points.status,
    tournamentPointsLabel: points.label,
    teamATournamentPointsLabel: points.final ? String(points.teamA) : points.label,
    teamBTournamentPointsLabel: points.final ? String(points.teamB) : points.label,
    team1TournamentPointsLabel: points.final ? String(points.teamA) : points.label,
    team2TournamentPointsLabel: points.final ? String(points.teamB) : points.label,
  }
}

function groupLabels(match, tournament) {
  const groups = publicGroupFields(match, tournament)
  return {
    groupName: groups.groupName || '',
    subGroupName: groups.subGroupName || '',
    groupLabel: [groups.groupName, groups.subGroupName].filter(Boolean).join(' / ') || '-',
  }
}

async function loadSelectedTeam(tournament, teamId) {
  if (!teamId) {
    return null
  }
  assertValidObjectId(teamId, 'teamId')
  const team = await Team.findOne({ _id: teamId, tournamentId: tournament._id })
    .select('name players officialTeamId')
    .populate('players', 'name')
  if (!team) {
    throw new AppError('This team does not belong to the selected tournament.', 400)
  }
  return {
    id: String(team._id),
    name: team.name,
    pairName: pairDisplayName(team),
    officialTeamId: team.officialTeamId || null,
  }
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

async function findReportMatches(tournament, query, defaultStatuses) {
  const filter = { tournamentId: tournament._id }

  if (query.status) {
    if (!Object.values(MATCH_STATUSES).includes(query.status)) {
      throw new AppError('Invalid match status.', 400)
    }
    filter.status = query.status
  } else {
    filter.status = { $in: defaultStatuses }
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

  try {
    applyCompetitionFilter(filter, query.competition || query.stage)
  } catch {
    throw new AppError('Competition must be league, knockout, group-a, or group-b.', 400)
  }
  if (query.groupId) {
    assertValidObjectId(query.groupId, 'groupId')
    filter.groupId = query.groupId
  }

  return Match.find(filter)
    .populate(teamPairPopulate('teamA'))
    .populate(teamPairPopulate('teamB'))
    .populate('courtId', 'name code')
    .sort({ matchDate: 1, startTime: 1, matchNumber: 1 })
}

async function syncTournamentKnockout(tournamentId) {
  await withSafeTransaction(async (session) => {
    await syncGroupAKnockoutProgression(tournamentId, session)
    await syncGroupBKnockoutProgression(tournamentId, session)
  })
}

export async function getMatchScheduleReport(actor, query = {}) {
  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  await syncTournamentKnockout(tournament._id)
  const selectedTeam = await loadSelectedTeam(tournament, query.teamId)
  const matches = await findReportMatches(tournament, query, DEFAULT_MATCH_STATUSES)
  const gamesByMatch = await loadGamesByMatch(matches.map((match) => match._id))

  const rows = matches.map((match, index) => {
    const games = gamesByMatch.get(String(match._id)) || []
    const teamAPlayers = playerNames(match.teamA)
    const teamBPlayers = playerNames(match.teamB)
    return {
      slNo: index + 1,
      matchNumber: formatMatchCode(match.matchNumber),
      competitionLabel: competitionLabel(match),
      stage: scheduleStageLabel(match),
      roundName: match.roundName || '',
      durationMinutes: match.durationMinutes || '',
      ...groupLabels(match, tournament),
      teamAName: match.teamA?.name || '',
      teamAPairName: pairIdentityLabel(match.teamA),
      teamAOfficialTeamId: match.teamA?.officialTeamId || '',
      teamAPlayer1: teamAPlayers.player1,
      teamAPlayer2: teamAPlayers.player2,
      teamBName: match.teamB?.name || '',
      teamBPairName: pairIdentityLabel(match.teamB),
      teamBOfficialTeamId: match.teamB?.officialTeamId || '',
      teamBPlayer1: teamBPlayers.player1,
      teamBPlayer2: teamBPlayers.player2,
      matchDate: formatDateOnly(match.matchDate) || '',
      day: weekdayInDhaka(match.matchDate) || '',
      startTime: match.startTime || '',
      court: match.courtId?.name || '',
      set1Score: setScoreLabel(games.find((game) => game.gameNumber === 1)),
      set2Score: setScoreLabel(games.find((game) => game.gameNumber === 2)),
      set3Score: setScoreLabel(games.find((game) => game.gameNumber === 3)),
      ...tournamentPointsFields(match, games),
      ...winnerFields(match),
      matchStatus: match.status,
    }
  })

  return {
    title: 'Match Schedule & Results',
    generatedAt: new Date().toISOString(),
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      dateRange: tournamentDateRange(tournament),
    },
    team: selectedTeam,
    filters: {
      tournamentId: String(tournament._id),
      teamId: query.teamId || '',
      status: query.status || '',
      dateFrom: query.dateFrom || '',
      dateTo: query.dateTo || '',
      competition: query.competition || query.stage || '',
    },
    permissions: {
      canExport: canExportReports(actor),
    },
    rows,
  }
}

function weekdayName(value) {
  return value ? value.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }) : ''
}

function detailedSetScores(games) {
  const scores = {}
  for (const gameNumber of [1, 2, 3]) {
    const game = games.find((item) => item.gameNumber === gameNumber)
    const hasScore = [GAME_STATUSES.COMPLETED, GAME_STATUSES.LIVE].includes(game?.status)
    scores[`set${gameNumber}Team1`] = hasScore ? (game.teamAScore ?? null) : null
    scores[`set${gameNumber}Team2`] = hasScore ? (game.teamBScore ?? null) : null
    if (gameNumber === 3) {
      scores.set3AutoAwarded = Boolean(hasScore && game.autoAwarded)
    }
  }
  return scores
}

// Same rule as the live scoreboard: total rally points come from completed sets only,
// which includes an officially auto-awarded set.
function completedSetTotals(games) {
  const completed = games.filter((game) => game.status === GAME_STATUSES.COMPLETED)
  if (!completed.length) {
    return { totalPointTeam1: null, totalPointTeam2: null }
  }
  return {
    totalPointTeam1: completed.reduce((total, game) => total + (game.teamAScore || 0), 0),
    totalPointTeam2: completed.reduce((total, game) => total + (game.teamBScore || 0), 0),
  }
}

export async function getDetailedMatchReport(actor, query = {}) {
  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  await syncTournamentKnockout(tournament._id)
  const selectedTeam = await loadSelectedTeam(tournament, query.teamId)
  const matches = await findReportMatches(tournament, query, Object.values(MATCH_STATUSES))
  const gamesByMatch = await loadGamesByMatch(matches.map((match) => match._id))

  return {
    title: 'Detailed Match Schedule & Score Entry Report',
    generatedAt: new Date().toISOString(),
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      dateRange: tournamentDateRange(tournament),
    },
    team: selectedTeam,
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
    rows: matches.map((match) => {
      const games = gamesByMatch.get(String(match._id)) || []
      return {
        id: String(match._id),
        matchNumber: formatMatchCode(match.matchNumber),
        matchDate: formatDateOnly(match.matchDate) || '',
        day: weekdayName(match.matchDate),
        court: match.courtId?.name || '',
        startTime: match.startTime || '',
        // Teams have no stored classification yet, so there is nothing to report here.
        team: '',
        round: match.roundName || '',
        competitionLabel: competitionLabel(match),
        team1Name: match.teamA?.name || '',
        team1Players: pairIdentityLabel(match.teamA),
        team2Name: match.teamB?.name || '',
        team2Players: pairIdentityLabel(match.teamB),
        ...detailedSetScores(games),
        ...tournamentPointsFields(match, games),
        ...winnerFields(match),
        matchStatus: match.status,
        ...completedSetTotals(games),
      }
    }),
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
    setsPlayed: 0,
    setsWon: 0,
    setsLost: 0,
    totalPointsScored: 0,
    totalPointsConceded: 0,
    totalScore: 0,
    extra: 0,
  }

  const matches = await Match.find({
    tournamentId: tournament._id,
    $or: [{ teamA: team._id }, { teamB: team._id }],
  })
    .populate(teamPairPopulate('teamA'))
    .populate(teamPairPopulate('teamB'))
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
      opponentPairName: pairIdentityLabel(opponent),
      matchDate: formatDateOnly(match.matchDate) || '',
      finalSetScores: setScores,
      ...winnerFields(match),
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
      pairName: pairDisplayName(team),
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
    pairName: pairDisplayName(team),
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
        report.tournament.dateRange ? `Tournament dates: ${report.tournament.dateRange}` : '',
        report.team ? `Team: ${report.team.pairName}` : 'Team: All teams',
        report.filters.dateFrom || report.filters.dateTo
          ? `Report dates: ${report.filters.dateFrom || 'start'} to ${report.filters.dateTo || 'end'}`
          : '',
        `Generated: ${formatGeneratedAt(report.generatedAt)}`,
      ].filter(Boolean),
      grid: true,
      footerLabel: `${report.tournament.name} · Match Schedule & Results`,
      columns: [
        { key: 'matchNumber', label: 'Match', weight: 0.8 },
        { key: 'matchDate', label: 'Date', weight: 0.8 },
        { key: 'day', label: 'Day', weight: 0.8 },
        { key: 'startTime', label: 'Time', weight: 0.6 },
        { key: 'court', label: 'Court', weight: 0.7 },
        { key: 'stage', label: 'Stage', weight: 0.7 },
        { key: 'groupLabel', label: 'Group', weight: 0.9 },
        { key: 'roundName', label: 'Round', weight: 0.8 },
        { key: 'teamAPairName', label: 'Team-1', weight: 2.1 },
        { key: 'teamBPairName', label: 'Team-2', weight: 2.1 },
        { key: 'set1Score', label: 'Set 1', weight: 0.7 },
        { key: 'set2Score', label: 'Set 2', weight: 0.7 },
        { key: 'set3Score', label: 'Set 3', weight: 0.9 },
        { key: 'teamATournamentPointsLabel', label: 'T1 Pts', weight: 0.6, align: 'center' },
        { key: 'teamBTournamentPointsLabel', label: 'T2 Pts', weight: 0.6, align: 'center' },
        { key: 'winnerPairName', label: 'Winner', weight: 1.8 },
        { key: 'matchStatus', label: 'Status', weight: 0.8 },
      ],
      rows: report.rows,
    }),
  }
}

function formatPdfDate(value) {
  return value
    ? new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '-'
}

function formatPdfTime(value) {
  if (!value) {
    return '-'
  }
  const [hours, minutes] = value.split(':')
  return `${Number(hours) % 12 || 12}:${minutes} ${Number(hours) >= 12 ? 'PM' : 'AM'}`
}

function capitalize(value) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : '-'
}

function selectedFilterLines({ team, filters }) {
  const selected = []
  if (team) {
    selected.push(`Team: ${team.pairName}`)
  }
  if (filters.status) {
    selected.push(`Match Status: ${capitalize(filters.status)}`)
  }
  if (filters.dateFrom) {
    selected.push(`Date From: ${formatPdfDate(filters.dateFrom)}`)
  }
  if (filters.dateTo) {
    selected.push(`Date To: ${formatPdfDate(filters.dateTo)}`)
  }
  return selected.length ? [`Filters: ${selected.join(' | ')}`] : []
}

function setScorePdfColumns(gameNumber) {
  const group = `Set ${gameNumber}`
  const team1Key = `set${gameNumber}Team1`
  const team2Key = `set${gameNumber}Team2`
  return [
    {
      label: 'Team-1',
      group,
      weight: 28,
      align: 'center',
      value: (row) =>
        gameNumber === 3 && row.set3AutoAwarded
          ? { text: `${row[team1Key]} – ${row[team2Key]}\nAuto-awarded (15–0)`, span: 2 }
          : (row[team1Key] ?? '-'),
    },
    { label: 'Team-2', group, weight: 28, align: 'center', value: (row) => row[team2Key] ?? '-' },
  ]
}

export async function buildDetailedMatchPdf(actor, query) {
  if (!canExportReports(actor)) {
    throw new AppError('You are not allowed to export reports.', 403)
  }
  const report = await getDetailedMatchReport(actor, query)
  return {
    filename: `detailed-match-schedule-${report.tournament.name.replace(/[^\w]+/g, '-')}.pdf`,
    buffer: buildTablePdf({
      title: report.title,
      subtitleLines: [
        `Tournament: ${report.tournament.name}`,
        report.tournament.dateRange ? `Tournament dates: ${report.tournament.dateRange}` : '',
        ...selectedFilterLines(report),
        `Generated: ${formatGeneratedAt(report.generatedAt)}`,
      ].filter(Boolean),
      grid: true,
      footerLabel: `${report.tournament.name} · Detailed Match Report`,
      columns: [
        { label: 'Match No.', weight: 36, value: (row) => row.matchNumber },
        { label: 'Date', weight: 42, value: (row) => formatPdfDate(row.matchDate) },
        { label: 'Day', weight: 38, value: (row) => row.day || '-' },
        { label: 'Court', weight: 38, value: (row) => row.court || '-' },
        { label: 'Time', weight: 34, value: (row) => formatPdfTime(row.startTime) },
        { label: 'Team', weight: 32, value: (row) => row.team || '-' },
        { label: 'Round', weight: 38, value: (row) => row.round || '-' },
        { label: 'Team-1 (Pair)', weight: 92, value: (row) => row.team1Players },
        { label: 'Team-2 (Pair)', weight: 92, value: (row) => row.team2Players },
        ...setScorePdfColumns(1),
        ...setScorePdfColumns(2),
        ...setScorePdfColumns(3),
        {
          label: 'Match Winner / Status',
          weight: 64,
          value: (row) => [row.winnerPairName, capitalize(row.matchStatus)].filter(Boolean).join('\n'),
        },
        {
          label: 'Rally Total',
          weight: 36,
          align: 'center',
          value: (row) => (row.totalPointTeam1 === null ? '-' : `${row.totalPointTeam1} – ${row.totalPointTeam2}`),
        },
        {
          label: 'T1 Tournament Points',
          weight: 34,
          align: 'center',
          value: (row) => row.team1TournamentPointsLabel || '-',
        },
        {
          label: 'T2 Tournament Points',
          weight: 34,
          align: 'center',
          value: (row) => row.team2TournamentPointsLabel || '-',
        },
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
    filename: `team-report-${report.team.pairName.replace(/[^\w]+/g, '-')}.pdf`,
    buffer: buildTablePdf({
      title: report.title,
      subtitleLines: [
        `Tournament: ${report.tournament.name}`,
        `Team: ${report.team.pairName}`,
        `Leader: ${report.team.leader || '-'}`,
        `Registration date: ${report.team.registrationDate || '-'}`,
        `Played ${report.performance.matchesPlayed} · Won ${report.performance.matchesWon} · Lost ${report.performance.matchesLost} · Points ${report.performance.tournamentPoints}`,
        `Sets ${report.performance.setsWon}-${report.performance.setsLost} · Rally ${report.performance.totalPointsScored}-${report.performance.totalPointsConceded}`,
        `Generated: ${formatGeneratedAt(report.generatedAt)}`,
      ],
      columns: [
        { key: 'matchNumber', label: 'Match', weight: 1 },
        { key: 'opponentPairName', label: 'Opponent', weight: 2.2 },
        { key: 'matchDate', label: 'Date', weight: 1.1 },
        { key: 'finalSetScores', label: 'Set Scores', weight: 1.8 },
        { key: 'winnerPairName', label: 'Winner', weight: 2.2 },
        { key: 'matchStatus', label: 'Status', weight: 1 },
      ],
      rows: report.history,
    }),
  }
}

function knockoutResultRow(match, games) {
  return {
    matchNumber: formatMatchCode(match.matchNumber),
    competitionLabel: competitionLabel(match),
    roundName: match.roundName || '',
    teamAPairName: match.teamA ? pairIdentityLabel(match.teamA) : match.teamAPlaceholder || 'To be confirmed',
    teamBPairName: match.teamB ? pairIdentityLabel(match.teamB) : match.teamBPlaceholder || 'To be confirmed',
    set1Score: setScoreLabel(games.find((game) => game.gameNumber === 1)),
    set2Score: setScoreLabel(games.find((game) => game.gameNumber === 2)),
    set3Score: setScoreLabel(games.find((game) => game.gameNumber === 3)),
    ...winnerFields(match),
    matchStatus: match.status,
  }
}

export async function getTournamentOperationsReport(actor, query = {}) {
  const tournament = await loadTournamentForActor(actor, query.tournamentId)
  await syncTournamentKnockout(tournament._id)
  const [league, qualification, schedule] = await Promise.all([
    buildLeagueTables(tournament),
    buildLeagueQualificationReview(tournament),
    getMatchScheduleReport(actor, { tournamentId: String(tournament._id) }),
  ])

  const knockoutMatches = await Match.find({
    tournamentId: tournament._id,
    stage: 'knockout',
    status: MATCH_STATUSES.COMPLETED,
  })
    .populate(teamPairPopulate('teamA'))
    .populate(teamPairPopulate('teamB'))
    .sort({ matchNumber: 1 })
  const gamesByMatch = await loadGamesByMatch(knockoutMatches.map((match) => match._id))
  const knockoutRows = knockoutMatches.map((match) =>
    knockoutResultRow(match, gamesByMatch.get(String(match._id)) || []),
  )

  return {
    title: 'Tournament Operations Report',
    generatedAt: new Date().toISOString(),
    tournament: { id: String(tournament._id), name: tournament.name },
    standings: (league.leagueTables || []).map((table) => ({
      title: table.title,
      rows: (table.standings || []).map((row) => ({
        position: row.position,
        officialTeamId: row.officialTeamId || '',
        pairName: row.pairName || '',
        tournamentPoints: row.tournamentPoints,
        extra: row.extra,
      })),
    })),
    qualification: {
      ready: Boolean(qualification.ready),
      qualifiedTeams: (qualification.qualifiedTeams || []).map((team) => ({
        officialTeamId: team.officialTeamId || '',
        pairName: team.pairName || '',
        groupTitle: team.groupTitle || '',
        position: team.position,
      })),
      ties: (qualification.slots || [])
        .filter((slot) => slot.tie)
        .map((slot) => ({
          title: slot.groupTitle || slot.title,
          message: slot.message || 'Qualification tie needs manual resolution.',
        })),
    },
    groupAKnockout: knockoutRows.filter((row) => row.competitionLabel === 'Group A Knockout'),
    groupBKnockout: knockoutRows.filter((row) => row.competitionLabel === 'Group B Knockout'),
    finals: knockoutRows.filter((row) => /final/i.test(row.roundName)),
    schedule: schedule.rows,
    permissions: {
      canExport: canExportReports(actor),
    },
  }
}

export async function buildTournamentOperationsPdf(actor, query) {
  if (!canExportReports(actor)) {
    throw new AppError('You are not allowed to export reports.', 403)
  }
  const report = await getTournamentOperationsReport(actor, query)
  const standingRows = report.standings.flatMap((table) =>
    table.rows.map((row) => ({
      table: table.title,
      position: row.position,
      pairName: row.officialTeamId ? `${row.officialTeamId} — ${row.pairName}` : row.pairName,
      tournamentPoints: row.tournamentPoints,
      extra: row.extra,
    })),
  )
  const rows = [
    ...standingRows.map((row) => ({
      section: 'League Standings',
      item: `${row.table} · Pos ${row.position}`,
      detail: row.pairName,
      result: `Pts ${row.tournamentPoints} · Extra ${row.extra}`,
      status: '',
    })),
    ...report.qualification.qualifiedTeams.map((team) => ({
      section: 'Qualification',
      item: team.groupTitle || 'Qualified',
      detail: team.officialTeamId ? `${team.officialTeamId} — ${team.pairName}` : team.pairName,
      result: team.position ? `Position ${team.position}` : '',
      status: 'Qualified',
    })),
    ...report.qualification.ties.map((tie) => ({
      section: 'Qualification',
      item: tie.title,
      detail: tie.message,
      result: '',
      status: 'Tie review',
    })),
    ...[...report.groupAKnockout, ...report.groupBKnockout].map((row) => ({
      section: row.competitionLabel,
      item: `${row.matchNumber} · ${row.roundName || 'Knockout'}`,
      detail: `${row.teamAPairName} vs ${row.teamBPairName}`,
      result: [row.set1Score, row.set2Score, row.set3Score].filter((score) => score && score !== '-').join(' · ') || '-',
      status: row.winnerPairName || row.matchStatus,
    })),
    ...report.finals.map((row) => ({
      section: 'Final',
      item: `${row.competitionLabel} · ${row.matchNumber}`,
      detail: `${row.teamAPairName} vs ${row.teamBPairName}`,
      result: row.winnerPairName || '-',
      status: row.matchStatus,
    })),
    ...report.schedule.map((row) => ({
      section: 'Match Schedule',
      item: `${row.matchNumber} · ${row.competitionLabel}`,
      detail: `${row.teamAPairName} vs ${row.teamBPairName}`,
      result: [row.matchDate, row.startTime, row.court].filter(Boolean).join(' · ') || '-',
      status: row.matchStatus,
    })),
  ]

  return {
    filename: `tournament-operations-${report.tournament.name.replace(/[^\w]+/g, '-')}.pdf`,
    buffer: buildTablePdf({
      title: report.title,
      subtitleLines: [
        `Tournament: ${report.tournament.name}`,
        `Qualified teams: ${report.qualification.qualifiedTeams.length}`,
        `Group A knockout results: ${report.groupAKnockout.length}`,
        `Group B knockout results: ${report.groupBKnockout.length}`,
        `Finals: ${report.finals.length}`,
        `Generated: ${formatGeneratedAt(report.generatedAt)}`,
      ],
      columns: [
        { key: 'section', label: 'Section', weight: 1.3 },
        { key: 'item', label: 'Item', weight: 1.8 },
        { key: 'detail', label: 'Detail', weight: 2.6 },
        { key: 'result', label: 'Result', weight: 1.8 },
        { key: 'status', label: 'Status', weight: 1.2 },
      ],
      rows: rows.length ? rows : [{ section: 'Match Schedule', item: '-', detail: 'No tournament operations data yet.', result: '-', status: '-' }],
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
