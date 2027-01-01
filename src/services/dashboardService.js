import mongoose from 'mongoose'
import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import {
  GAME_STATUSES,
  MATCH_STATUSES,
  TEAM_REGISTRATION_STATUSES,
  TOURNAMENT_STATUSES,
} from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { formatDateOnly } from '../utils/dateOnly.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { pairDisplayName, teamPairPopulate } from '../utils/teamDisplay.js'
import { matchTournamentPointsDisplay } from './standingsCalculation.js'
import { canManageTournaments } from './permissionService.js'
import { buildAccessFilter, canAccessTournament } from './tournamentService.js'
import { buildLeagueQualificationReview } from './qualificationReviewService.js'
import { buildLeagueTables } from './standingsService.js'
import { withSafeTransaction } from './transactionService.js'
import { syncGroupAKnockoutProgression } from './groupAKnockoutService.js'
import { syncGroupBKnockoutProgression } from './groupBKnockoutService.js'
import { AppError } from '../utils/AppError.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { competitionLabel } from '../utils/competitionLabel.js'

const LIVE_LIMIT = 6
const UPCOMING_LIMIT = 6
const RESULT_LIMIT = 6
const TOURNAMENT_LIMIT = 6
const RECENT_TEAM_LIMIT = 5
const PERFORMANCE_LIMIT = 5

const UPCOMING_MATCH_STATUSES = [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY]
const ACTIVE_MATCH_STATUSES = [
  MATCH_STATUSES.SCHEDULED,
  MATCH_STATUSES.READY,
  MATCH_STATUSES.LIVE,
  MATCH_STATUSES.COMPLETED,
]

const MATCH_POPULATE = [
  { path: 'tournamentId', select: 'name status' },
  teamPairPopulate('teamA'),
  teamPairPopulate('teamB'),
  { path: 'courtId', select: 'name code' },
  teamPairPopulate('winnerTeamId'),
]

function emptyKpis() {
  return {
    totalTournaments: 0,
    draftTournaments: 0,
    upcomingTournaments: 0,
    ongoingTournaments: 0,
    totalTeams: 0,
    totalPlayers: 0,
    totalMatches: 0,
    liveMatches: 0,
    upcomingMatches: 0,
    completedMatches: 0,
  }
}

function statusCountMap(rows) {
  return rows.reduce((counts, row) => {
    counts[row._id] = row.n
    return counts
  }, {})
}

function matchTeam(team) {
  return {
    id: team ? String(team._id || team) : null,
    name: team?.name || '',
    pairName: pairDisplayName(team),
    officialTeamId: team?.officialTeamId || null,
  }
}

function leaguePointsByTeamId(leagueTables = []) {
  const points = new Map()
  for (const table of leagueTables) {
    for (const row of table.standings || []) {
      points.set(String(row.teamId), row.tournamentPoints ?? 0)
    }
  }
  return points
}

function standingsOverviewFromTables(leagueTables = []) {
  return leagueTables.map((table) => {
    const leader = (table.standings || []).find((row) => row.position === 1) || null
    return {
      key: table.key,
      title: table.title,
      configured: table.configured,
      teamCount: (table.standings || []).length,
      leaderPairName: leader?.pairName || '',
      leaderOfficialTeamId: leader?.officialTeamId || null,
      leaderPoints: leader?.tournamentPoints ?? 0,
      tied: Boolean((table.standings || []).some((row) => row.rankingTied || row.requiresAdminReview)),
      rows: (table.standings || []).map((row) => ({
        teamId: row.teamId,
        officialTeamId: row.officialTeamId || null,
        pairName: row.pairName || '',
        matchesPlayed: row.matchesPlayed || 0,
        tournamentPoints: row.tournamentPoints ?? 0,
        extra: row.extra ?? 0,
        position: row.position,
        rankingTied: Boolean(row.rankingTied),
      })),
    }
  })
}

function courtPayload(court) {
  if (!court || typeof court !== 'object' || !court.name) {
    return null
  }
  return {
    id: String(court._id || court.id),
    name: court.name,
    code: court.code || '',
  }
}

function currentSetFromGames(games = []) {
  const live = games.find((game) => game.status === GAME_STATUSES.LIVE)
  if (live) {
    return live
  }

  const lastCompleted = [...games].reverse().find((game) => game.status === GAME_STATUSES.COMPLETED)
  if (lastCompleted) {
    return lastCompleted
  }

  return games.find((game) => game.status === GAME_STATUSES.READY) || games[0] || null
}

function serializeMatchBase(match) {
  const tournament = match.tournamentId && typeof match.tournamentId === 'object' ? match.tournamentId : null
  return {
    id: String(match._id),
    matchNumber: formatMatchCode(match.matchNumber),
    matchCode: formatMatchCode(match.matchNumber),
    status: match.status,
    matchDate: formatDateOnly(match.matchDate) || formatDateOnly(match.scheduledAt),
    startTime: match.startTime || '',
    completedAt: match.completedAt || null,
    tournamentId: String(tournament?._id || match.tournamentId),
    tournamentName: tournament?.name || '',
    teamA: matchTeam(match.teamA),
    teamB: matchTeam(match.teamB),
    teamAPlaceholder: match.teamAPlaceholder || '',
    teamBPlaceholder: match.teamBPlaceholder || '',
    competitionLabel: competitionLabel(match),
    roundName: match.roundName || '',
    court: courtPayload(match.courtId),
  }
}

async function loadGamesByMatch(matchIds) {
  const gamesByMatch = new Map()
  if (!matchIds.length) {
    return gamesByMatch
  }

  const games = await Game.find({ matchId: { $in: matchIds } })
    .select('matchId gameNumber status teamAScore teamBScore winnerTeamId autoAwarded')
    .sort({ gameNumber: 1 })
    .lean()

  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }

  return gamesByMatch
}

async function loadTournamentKpis(tournamentFilter) {
  const rows = await Tournament.aggregate([
    { $match: tournamentFilter },
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ])
  const counts = statusCountMap(rows)
  const upcoming =
    (counts[TOURNAMENT_STATUSES.UPCOMING] || 0) + (counts[TOURNAMENT_STATUSES.REGISTRATION] || 0)

  return {
    totalTournaments: rows.reduce((total, row) => total + row.n, 0),
    draftTournaments: counts[TOURNAMENT_STATUSES.DRAFT] || 0,
    upcomingTournaments: upcoming,
    ongoingTournaments: counts[TOURNAMENT_STATUSES.ONGOING] || 0,
  }
}

async function loadMatchKpis(tournamentIds) {
  if (!tournamentIds.length) {
    return {
      totalMatches: 0,
      liveMatches: 0,
      upcomingMatches: 0,
      completedMatches: 0,
    }
  }

  const rows = await Match.aggregate([
    { $match: { tournamentId: { $in: tournamentIds }, status: { $in: ACTIVE_MATCH_STATUSES } } },
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ])
  const counts = statusCountMap(rows)

  return {
    totalMatches: rows.reduce((total, row) => total + row.n, 0),
    liveMatches: counts[MATCH_STATUSES.LIVE] || 0,
    upcomingMatches: (counts[MATCH_STATUSES.SCHEDULED] || 0) + (counts[MATCH_STATUSES.READY] || 0),
    completedMatches: counts[MATCH_STATUSES.COMPLETED] || 0,
  }
}

async function loadPlayerCount(tournamentIds) {
  if (!tournamentIds.length) {
    return 0
  }

  const rows = await Team.aggregate([
    {
      $match: {
        tournamentId: { $in: tournamentIds },
        registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
      },
    },
    { $unwind: '$players' },
    { $group: { _id: '$players' } },
    { $count: 'n' },
  ])

  return rows[0]?.n || 0
}

async function loadLiveMatches(tournamentIds) {
  if (!tournamentIds.length) {
    return []
  }

  const matches = await Match.find({
    tournamentId: { $in: tournamentIds },
    status: MATCH_STATUSES.LIVE,
  })
    .populate(MATCH_POPULATE)
    .sort({ startedAt: -1, matchDate: 1, startTime: 1 })
    .limit(LIVE_LIMIT)

  const gamesByMatch = await loadGamesByMatch(matches.map((match) => match._id))

  return matches.map((match) => {
    const games = gamesByMatch.get(String(match._id)) || []
    const currentSet = currentSetFromGames(games)
    return {
      ...serializeMatchBase(match),
      currentSet: currentSet?.gameNumber || null,
      teamAScore: currentSet?.teamAScore ?? 0,
      teamBScore: currentSet?.teamBScore ?? 0,
    }
  })
}

async function loadUpcomingMatches(tournamentIds) {
  if (!tournamentIds.length) {
    return []
  }

  const matches = await Match.find({
    tournamentId: { $in: tournamentIds },
    status: { $in: UPCOMING_MATCH_STATUSES },
  })
    .populate(MATCH_POPULATE)
    .sort({ matchDate: 1, startTime: 1, matchNumber: 1 })
    .limit(UPCOMING_LIMIT)

  return matches.map((match) => serializeMatchBase(match))
}

async function loadRecentResults(tournamentIds) {
  if (!tournamentIds.length) {
    return []
  }

  const matches = await Match.find({
    tournamentId: { $in: tournamentIds },
    status: MATCH_STATUSES.COMPLETED,
  })
    .populate(MATCH_POPULATE)
    .sort({ completedAt: -1, matchDate: -1, matchNumber: -1 })
    .limit(RESULT_LIMIT)

  const gamesByMatch = await loadGamesByMatch(matches.map((match) => match._id))

  return matches.map((match) => {
    const games = (gamesByMatch.get(String(match._id)) || []).filter(
      (game) => game.status === GAME_STATUSES.COMPLETED,
    )
    const winner = match.winnerTeamId && typeof match.winnerTeamId === 'object' ? match.winnerTeamId : null
    const points = matchTournamentPointsDisplay(match, gamesByMatch.get(String(match._id)) || [])
    return {
      ...serializeMatchBase(match),
      winnerTeamId: winner ? String(winner._id) : match.winnerTeamId ? String(match.winnerTeamId) : null,
      winnerName: winner?.name || '',
      winnerPairName: winner ? pairDisplayName(winner) : '',
      sets: games.map((game) => ({
        gameNumber: game.gameNumber,
        teamAScore: game.teamAScore || 0,
        teamBScore: game.teamBScore || 0,
        autoAwarded: Boolean(game.autoAwarded),
      })),
      teamATournamentPoints: points.teamA,
      teamBTournamentPoints: points.teamB,
      tournamentPointsFinal: points.final,
      tournamentPointsStatus: points.status,
      tournamentPointsLabel: points.label,
      matchPoints: {
        teamA: points.teamA ?? 0,
        teamB: points.teamB ?? 0,
      },
    }
  })
}

function tournamentSortWeight(status) {
  if (status === TOURNAMENT_STATUSES.ONGOING) return 0
  if (status === TOURNAMENT_STATUSES.UPCOMING || status === TOURNAMENT_STATUSES.REGISTRATION) return 1
  if (status === TOURNAMENT_STATUSES.DRAFT) return 2
  if (status === TOURNAMENT_STATUSES.COMPLETED) return 3
  return 4
}

async function loadTournamentOverview(tournamentFilter) {
  const tournaments = await Tournament.find(tournamentFilter)
    .select('name status startDate venue')
    .lean()

  const selected = tournaments
    .slice()
    .sort((left, right) => {
      const weight = tournamentSortWeight(left.status) - tournamentSortWeight(right.status)
      if (weight !== 0) return weight
      return new Date(right.startDate || 0) - new Date(left.startDate || 0)
    })
    .slice(0, TOURNAMENT_LIMIT)

  const selectedIds = selected.map((tournament) => tournament._id)
  if (!selectedIds.length) {
    return []
  }

  const [teamRows, matchRows] = await Promise.all([
    Team.aggregate([
      {
        $match: {
          tournamentId: { $in: selectedIds },
          registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
        },
      },
      { $group: { _id: '$tournamentId', n: { $sum: 1 } } },
    ]),
    Match.aggregate([
      {
        $match: {
          tournamentId: { $in: selectedIds },
          status: { $in: ACTIVE_MATCH_STATUSES },
        },
      },
      { $group: { _id: { tournamentId: '$tournamentId', status: '$status' }, n: { $sum: 1 } } },
    ]),
  ])

  const teamCounts = new Map(teamRows.map((row) => [String(row._id), row.n]))
  const matchCounts = new Map()
  for (const row of matchRows) {
    const key = String(row._id.tournamentId)
    if (!matchCounts.has(key)) {
      matchCounts.set(key, { total: 0, completed: 0 })
    }
    const current = matchCounts.get(key)
    current.total += row.n
    if (row._id.status === MATCH_STATUSES.COMPLETED) {
      current.completed += row.n
    }
  }

  return selected.map((tournament) => {
    const id = String(tournament._id)
    const matches = matchCounts.get(id) || { total: 0, completed: 0 }
    const remainingMatches = Math.max(matches.total - matches.completed, 0)
    return {
      id,
      name: tournament.name,
      status: tournament.status,
      venue: tournament.venue || '',
      tournamentDate: formatDateOnly(tournament.startDate),
      teamCount: teamCounts.get(id) || 0,
      totalMatches: matches.total,
      completedMatches: matches.completed,
      remainingMatches,
      progress: matches.total > 0 ? Math.round((matches.completed / matches.total) * 100) : 0,
    }
  })
}

async function loadRecentTeams(tournamentIds) {
  if (!tournamentIds.length) {
    return []
  }

  const teams = await Team.find({
    tournamentId: { $in: tournamentIds },
    registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
  })
    .populate('tournamentId', 'name')
    .populate('players', 'name')
    .sort({ createdAt: -1 })
    .limit(RECENT_TEAM_LIMIT)

  return teams.map((team) => ({
    id: String(team._id),
    name: team.name,
    pairName: pairDisplayName(team),
    tournamentId: String(team.tournamentId?._id || team.tournamentId),
    tournamentName: team.tournamentId?.name || '',
    players: (team.players || []).map((player) => player.name).filter(Boolean),
  }))
}

async function loadTeamPerformance(tournamentIds, leagueTables = []) {
  if (!tournamentIds.length) {
    return []
  }

  const pointsByTeam = leaguePointsByTeamId(leagueTables)
  const rows = await Match.aggregate([
    {
      $match: {
        tournamentId: { $in: tournamentIds },
        status: MATCH_STATUSES.COMPLETED,
        winnerTeamId: { $ne: null },
      },
    },
    {
      $project: {
        teams: [
          { teamId: '$teamA', won: { $eq: ['$winnerTeamId', '$teamA'] } },
          { teamId: '$teamB', won: { $eq: ['$winnerTeamId', '$teamB'] } },
        ],
      },
    },
    { $unwind: '$teams' },
    {
      $group: {
        _id: '$teams.teamId',
        played: { $sum: 1 },
        wins: { $sum: { $cond: ['$teams.won', 1, 0] } },
        losses: { $sum: { $cond: ['$teams.won', 0, 1] } },
      },
    },
    { $sort: { wins: -1, played: -1 } },
    { $limit: PERFORMANCE_LIMIT },
  ])

  if (!rows.length) {
    return []
  }

  const teams = await Team.find({ _id: { $in: rows.map((row) => row._id) } })
    .populate('tournamentId', 'name')
    .populate('players', 'name')
    .select('name tournamentId players officialTeamId')
    .lean()
  const teamsById = new Map(teams.map((team) => [String(team._id), team]))

  return rows
    .map((row) => {
      const team = teamsById.get(String(row._id))
      if (!team) {
        return null
      }
      return {
        id: String(team._id),
        name: team.name,
        pairName: pairDisplayName(team),
        tournamentId: String(team.tournamentId?._id || team.tournamentId),
        tournamentName: team.tournamentId?.name || '',
        officialTeamId: team.officialTeamId || null,
        played: row.played,
        wins: row.wins,
        losses: row.losses,
        winPercentage: row.played > 0 ? Math.round((row.wins / row.played) * 100) : null,
        tournamentPoints: pointsByTeam.has(String(team._id)) ? pointsByTeam.get(String(team._id)) : null,
      }
    })
    .filter(Boolean)
}

async function attachLeaguePointsToPerformance(performance) {
  if (!performance.length) {
    return performance
  }

  const tournamentIds = [...new Set(performance.map((team) => team.tournamentId).filter(Boolean))]
  const pointsByTeam = new Map()
  for (const tournamentId of tournamentIds) {
    const tournament = await Tournament.findById(tournamentId)
    if (!tournament) {
      continue
    }
    const league = await buildLeagueTables(tournament)
    for (const [teamId, points] of leaguePointsByTeamId(league.leagueTables)) {
      pointsByTeam.set(teamId, points)
    }
  }

  return performance.map((team) => ({
    ...team,
    tournamentPoints: pointsByTeam.has(team.id) ? pointsByTeam.get(team.id) : null,
  }))
}

function asTournamentObjectId(tournamentId) {
  return mongoose.Types.ObjectId.isValid(tournamentId) ? new mongoose.Types.ObjectId(String(tournamentId)) : tournamentId
}

function finalStatus(match) {
  if (!match) return 'not_generated'
  if (match.status === MATCH_STATUSES.COMPLETED) return 'completed'
  if (match.status === MATCH_STATUSES.LIVE) return 'live'
  return match.status || 'scheduled'
}

async function loadTournamentOperations(actor, tournamentId) {
  if (!tournamentId) return null
  assertValidObjectId(tournamentId, 'tournamentId')
  const tournament = await Tournament.findById(tournamentId)
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  if (!canAccessTournament(actor, tournament)) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }

  await withSafeTransaction(async (session) => {
    await syncGroupAKnockoutProgression(tournament._id, session)
    await syncGroupBKnockoutProgression(tournament._id, session)
  })

  const tournamentIds = [tournament._id]
  const [
    totalTeams,
    totalPlayers,
    matches,
    liveMatches,
    upcomingMatches,
    recentResults,
    qualification,
    league,
  ] = await Promise.all([
    Team.countDocuments({
      tournamentId: tournament._id,
      registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
    }),
    loadPlayerCount(tournamentIds),
    Match.find({ tournamentId: tournament._id, status: { $in: ACTIVE_MATCH_STATUSES } }).lean(),
    loadLiveMatches(tournamentIds),
    loadUpcomingMatches(tournamentIds),
    loadRecentResults(tournamentIds),
    buildLeagueQualificationReview(tournament),
    buildLeagueTables(tournament),
  ])

  const leagueMatches = matches.filter((match) => match.stage !== 'knockout').length
  const knockoutMatches = matches.filter((match) => match.stage === 'knockout').length
  const groupAMatches = matches.filter((match) => match.bracketKey === 'group-a')
  const groupBMatches = matches.filter((match) => match.bracketKey === 'group-b')
  const groupAFinal = groupAMatches.find((match) => match.fixtureKey === 'final') || null
  const groupBFinal = groupBMatches.find((match) => match.fixtureKey === 'final') || null

  return {
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      status: tournament.status,
    },
    kpis: {
      totalTeams,
      totalPlayers,
      totalMatches: matches.length,
      leagueMatches,
      knockoutMatches,
      scheduledMatches: matches.filter((match) => match.status === MATCH_STATUSES.SCHEDULED).length,
      liveMatches: matches.filter((match) => match.status === MATCH_STATUSES.LIVE).length,
      completedMatches: matches.filter((match) => match.status === MATCH_STATUSES.COMPLETED).length,
      upcomingMatches: matches.filter((match) =>
        [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY].includes(match.status),
      ).length,
      qualifiedTeams: (qualification.qualifiedTeams || []).length,
      groupAFinalStatus: finalStatus(groupAFinal),
      groupBFinalStatus: finalStatus(groupBFinal),
    },
    liveMatches,
    upcomingMatches,
    recentResults,
    leagueTables: league.leagueTables || [],
    leagueReview: league.leagueReview,
    standingsOverview: standingsOverviewFromTables(league.leagueTables || []),
    qualificationOverview: {
      ready: Boolean(qualification.ready),
      qualifiedTeams: qualification.qualifiedTeams || [],
      slots: (qualification.slots || []).map((slot) => ({
        key: slot.key,
        title: slot.groupTitle || slot.title || slot.key,
        ready: Boolean(slot.ready),
        leagueComplete: Boolean(slot.leagueComplete),
        tie: slot.tie || null,
        qualifyCount: slot.qualifyCount,
        qualifiedCount: (slot.standings || []).filter((row) => row.qualificationReviewStatus === 'qualified').length,
        message: slot.message || '',
      })),
    },
    knockoutSummary: {
      groupA: {
        generated: groupAMatches.length > 0,
        total: groupAMatches.length,
        completed: groupAMatches.filter((match) => match.status === MATCH_STATUSES.COMPLETED).length,
        finalStatus: finalStatus(groupAFinal),
      },
      groupB: {
        generated: groupBMatches.length > 0,
        total: groupBMatches.length,
        completed: groupBMatches.filter((match) => match.status === MATCH_STATUSES.COMPLETED).length,
        finalStatus: finalStatus(groupBFinal),
      },
    },
  }
}

export async function getDashboardSummary(actor, query = {}) {
  const tournamentFilter = await buildAccessFilter(actor)
  const tournamentIds = await Tournament.find(tournamentFilter).distinct('_id')

  if (!tournamentIds.length) {
    return {
      kpis: emptyKpis(),
      liveMatches: [],
      upcomingMatches: [],
      recentResults: [],
      tournaments: [],
      operations: null,
      teams: {
        totalRegistered: 0,
        recent: [],
        performance: [],
      },
      permissions: {
        canManage: canManageTournaments(actor),
        canScore: [USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN, USER_ROLES.SCOREKEEPER].includes(actor.role),
      },
    }
  }

  const [
    tournamentKpis,
    totalTeams,
    totalPlayers,
    matchKpis,
    liveMatches,
    upcomingMatches,
    recentResults,
    tournaments,
    recentTeams,
    performance,
  ] = await Promise.all([
    loadTournamentKpis(tournamentFilter),
    Team.countDocuments({
      tournamentId: { $in: tournamentIds },
      registrationStatus: TEAM_REGISTRATION_STATUSES.REGISTERED,
    }),
    loadPlayerCount(tournamentIds),
    loadMatchKpis(tournamentIds),
    loadLiveMatches(tournamentIds),
    loadUpcomingMatches(tournamentIds),
    loadRecentResults(tournamentIds),
    loadTournamentOverview(tournamentFilter),
    loadRecentTeams(tournamentIds),
    loadTeamPerformance(tournamentIds),
  ])

  const selectedTournamentId =
    query.tournamentId ||
    tournaments.find((item) => item.status === TOURNAMENT_STATUSES.ONGOING)?.id ||
    tournaments[0]?.id ||
    ''
  const operations = selectedTournamentId ? await loadTournamentOperations(actor, selectedTournamentId) : null
  const scoped = Boolean(query.tournamentId && operations)
  const performanceRows = scoped
    ? await loadTeamPerformance([asTournamentObjectId(selectedTournamentId)], operations.leagueTables || [])
    : await attachLeaguePointsToPerformance(performance)

  return {
    kpis: {
      ...tournamentKpis,
      totalTeams,
      totalPlayers,
      ...matchKpis,
    },
    liveMatches: scoped ? operations.liveMatches : liveMatches,
    upcomingMatches: scoped ? operations.upcomingMatches : upcomingMatches,
    recentResults: scoped ? operations.recentResults : recentResults,
    tournaments,
    operations,
    teams: {
      totalRegistered: totalTeams,
      recent: recentTeams,
      performance: performanceRows,
    },
    permissions: {
      canManage: canManageTournaments(actor),
      canScore: [USER_ROLES.SUPER_ADMIN, USER_ROLES.TOURNAMENT_ADMIN, USER_ROLES.SCOREKEEPER].includes(actor.role),
    },
  }
}
