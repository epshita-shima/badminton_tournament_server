import { Game } from '../models/Game.js'
import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import {
  isGroupAName,
  isGroupBName,
  officialLeagueSlot,
  officialLeagueSlots,
  leagueSetupFromTournament,
  sameLeagueSlot,
} from '../constants/leagueStructure.js'
import { GAME_STATUSES, MATCH_STATUSES, TEAM_REGISTRATION_STATUSES } from '../constants/statuses.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { pairDisplayName } from '../utils/teamDisplay.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canAccessTournament } from './tournamentService.js'
import {
  applyCompletedMatch,
  compareStandings,
  emptyStandingTotals,
  finalizeStanding,
  rankStandings,
} from './standingsCalculation.js'

export { compareStandings }

async function loadTournamentForActor(actor, tournamentId) {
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

function emptyStanding(team) {
  return {
    teamId: String(team._id),
    teamName: team.name,
    pairName: pairDisplayName(team),
    officialTeamId: team.officialTeamId || null,
    ...emptyStandingTotals(),
  }
}

function gamesByMatchId(games) {
  const grouped = new Map()
  for (const game of games) {
    const key = String(game.matchId)
    if (!grouped.has(key)) {
      grouped.set(key, [])
    }
    grouped.get(key).push(game)
  }
  return grouped
}

function standingRows(teams, matches, gamesByMatch) {
  return teams.map((team) => {
    const row = emptyStanding(team)
    const teamMatches = matches.filter(
      (match) => idsAreEqual(match.teamA, team._id) || idsAreEqual(match.teamB, team._id),
    )

    for (const match of teamMatches) {
      applyCompletedMatch(row, match, gamesByMatch.get(String(match._id)) || [], team._id)
    }

    return finalizeStanding(row)
  })
}

export function teamInSlot(team, slot) {
  return Boolean(
    slot?.configured &&
      idsAreEqual(team.groupId, slot.groupId) &&
      String(team.subGroupId || '') === String(slot.subGroupId || ''),
  )
}

export function leagueMatchForSlot(match, slot, teamsById, tournament) {
  if (match.stage === 'knockout') {
    return false
  }
  if (!slot?.configured || !idsAreEqual(match.groupId, slot.groupId)) {
    return false
  }
  if (String(match.subGroupId || '') !== String(slot.subGroupId || '')) {
    return false
  }

  const teamA = teamsById.get(String(match.teamA))
  const teamB = teamsById.get(String(match.teamB))
  return Boolean(
    teamA &&
      teamB &&
      sameLeagueSlot(officialLeagueSlot(tournament, teamA), slot) &&
      sameLeagueSlot(officialLeagueSlot(tournament, teamB), slot),
  )
}

function reviewTeam(team) {
  return {
    teamId: String(team._id),
    pairName: pairDisplayName(team),
    officialTeamId: team.officialTeamId || null,
    groupId: team.groupId ? String(team.groupId) : null,
    subGroupId: team.subGroupId ? String(team.subGroupId) : null,
  }
}

export function buildLeagueReview(tournament, teams, matches) {
  const registered = teams.filter((team) => team.registrationStatus === TEAM_REGISTRATION_STATUSES.REGISTERED)
  const ungroupedTeams = registered.filter((team) => !team.groupId).map(reviewTeam)
  const conflictingTeams = registered
    .filter((team) => team.groupId && !officialLeagueSlot(tournament, team))
    .map(reviewTeam)
  const teamsMissingOfficialId = registered
    .filter((team) => officialLeagueSlot(tournament, team) && !team.officialTeamId)
    .map(reviewTeam)
  const unrecognizedGroups = (tournament.groups || [])
    .filter((group) => !isGroupAName(group.name) && !isGroupBName(group.name))
    .map((group) => ({ id: String(group._id), name: group.name }))
  const duplicateOfficialTeamIds = []
  const seenIds = new Map()
  for (const team of teams) {
    if (!team.officialTeamId) {
      continue
    }
    if (seenIds.has(team.officialTeamId)) {
      duplicateOfficialTeamIds.push(team.officialTeamId)
    } else {
      seenIds.set(team.officialTeamId, String(team._id))
    }
  }

  const teamsById = new Map(teams.map((team) => [String(team._id), team]))
  const unlinkedLeagueMatchDetails = matches.flatMap((match) => {
    const teamA = teamsById.get(String(match.teamA))
    const teamB = teamsById.get(String(match.teamB))
    const slotA = officialLeagueSlot(tournament, teamA || {})
    const slotB = officialLeagueSlot(tournament, teamB || {})
    if (match.stage === 'knockout' || !sameLeagueSlot(slotA, slotB) || leagueMatchForSlot(match, slotA, teamsById, tournament)) {
      return []
    }

    let reason = 'Match is not linked to the official league slot.'
    if (!match.groupId) {
      reason = 'Match is missing groupId.'
    } else if (!idsAreEqual(match.groupId, slotA.groupId)) {
      reason = 'Match groupId does not match the teams official league group.'
    } else if (String(match.subGroupId || '') !== String(slotA.subGroupId || '')) {
      reason = 'Match subGroupId does not match the teams official league sub-group.'
    } else if (!teamA || !teamB) {
      reason = 'One or both teams are missing from the tournament team list.'
    } else if (!sameLeagueSlot(officialLeagueSlot(tournament, teamA), slotA) || !sameLeagueSlot(officialLeagueSlot(tournament, teamB), slotA)) {
      reason = 'One or both teams are not assigned to this official league slot.'
    }

    return [
      {
        matchId: String(match._id),
        matchNumber: formatMatchCode(match.matchNumber),
        status: match.status,
        stage: match.stage || '',
        reason,
      },
    ]
  })

  return {
    ungroupedTeams,
    conflictingTeams,
    teamsMissingOfficialId,
    unrecognizedGroups,
    duplicateOfficialTeamIds: [...new Set(duplicateOfficialTeamIds)],
    unlinkedLeagueMatches: unlinkedLeagueMatchDetails.length,
    unlinkedLeagueMatchDetails,
  }
}

export async function buildLeagueTables(tournament) {
  const [teams, matches] = await Promise.all([
    Team.find({ tournamentId: tournament._id }).populate('players', 'name').sort({ name: 1 }),
    Match.find({ tournamentId: tournament._id }).lean(),
  ])
  const completedMatches = matches.filter((match) => match.status === MATCH_STATUSES.COMPLETED)
  const matchIds = completedMatches.map((match) => match._id)
  const games = matchIds.length
    ? await Game.find({ matchId: { $in: matchIds }, status: GAME_STATUSES.COMPLETED }).lean()
    : []
  const gamesByMatch = gamesByMatchId(games)
  const teamsById = new Map(teams.map((team) => [String(team._id), team]))
  const slots = officialLeagueSlots(tournament)

  const leagueTables = slots.map((slot) => {
    const slotTeams = teams.filter(
      (team) => team.registrationStatus === TEAM_REGISTRATION_STATUSES.REGISTERED && teamInSlot(team, slot),
    )
    const slotMatches = completedMatches.filter((match) => leagueMatchForSlot(match, slot, teamsById, tournament))
    return {
      key: slot.key,
      title: slot.title,
      prefix: slot.prefix,
      groupId: slot.groupId,
      subGroupId: slot.subGroupId,
      configured: slot.configured,
      standings: rankStandings(standingRows(slotTeams, slotMatches, gamesByMatch)),
    }
  })

  return {
    leagueTables,
    leagueReview: buildLeagueReview(tournament, teams, matches),
    leagueSetup: leagueSetupFromTournament(tournament),
  }
}

export async function buildTeamStandings(tournamentId) {
  const [teams, matches] = await Promise.all([
    Team.find({ tournamentId }).populate('players', 'name').sort({ name: 1 }),
    Match.find({ tournamentId, status: MATCH_STATUSES.COMPLETED, stage: { $ne: 'knockout' } }).lean(),
  ])

  const matchIds = matches.map((match) => match._id)
  const games = matchIds.length
    ? await Game.find({ matchId: { $in: matchIds }, status: GAME_STATUSES.COMPLETED }).lean()
    : []

  const gamesByMatch = new Map()
  for (const game of games) {
    const key = String(game.matchId)
    if (!gamesByMatch.has(key)) {
      gamesByMatch.set(key, [])
    }
    gamesByMatch.get(key).push(game)
  }

  const standings = teams.map((team) => {
    const row = emptyStanding(team)
    const teamMatches = matches.filter(
      (match) => idsAreEqual(match.teamA, team._id) || idsAreEqual(match.teamB, team._id),
    )

    for (const match of teamMatches) {
      applyCompletedMatch(row, match, gamesByMatch.get(String(match._id)) || [], team._id)
    }

    return finalizeStanding(row)
  })

  return rankStandings(standings)
}

export async function getTournamentStandings(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  const standings = await buildTeamStandings(tournament._id)
  const league = await buildLeagueTables(tournament)

  return {
    tournament: {
      id: String(tournament._id),
      name: tournament.name,
      status: tournament.status,
    },
    standings,
    leagueTables: league.leagueTables,
    leagueReview: league.leagueReview,
    leagueSetup: league.leagueSetup,
  }
}
