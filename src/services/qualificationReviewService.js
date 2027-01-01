import { Match } from '../models/Match.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { officialLeagueSlots } from '../constants/leagueStructure.js'
import { MATCH_STATUSES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { formatMatchCode } from '../utils/sanitizeMatch.js'
import { applyQualificationReview, suggestedQualifyCount } from './qualificationCalculation.js'
import { buildLeagueTables, leagueMatchForSlot, teamInSlot } from './standingsService.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { withSafeTransaction } from './transactionService.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { validateQualificationRulesInput, validateQualificationTieInput } from '../validators/qualificationValidators.js'

const UNFINISHED_MATCH_STATUSES = [MATCH_STATUSES.SCHEDULED, MATCH_STATUSES.READY, MATCH_STATUSES.LIVE]

function sessionOption(session) {
  return session ? { session } : {}
}

function canManageQualification(actor, tournament) {
  return canManageTournaments(actor) && canAccessTournament(actor, tournament, { write: true })
}

async function loadTournamentForActor(actor, tournamentId, { write = false, session } = {}) {
  assertValidObjectId(tournamentId, 'tournamentId')
  const query = Tournament.findById(tournamentId)
  const tournament = session ? await query.session(session) : await query
  if (!tournament) {
    throw new AppError('Tournament not found.', 404)
  }
  if (!canAccessTournament(actor, tournament, { write })) {
    throw new AppError('You are not allowed to access this tournament.', 403)
  }
  return tournament
}

function assertQualificationWriter(actor) {
  if (actor.role === USER_ROLES.SCOREKEEPER || actor.role === USER_ROLES.VIEWER) {
    throw new AppError('You are not allowed to manage qualification.', 403)
  }
}

function assertWritableTournament(tournament) {
  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED) {
    throw new AppError('Qualification cannot be changed for a cancelled tournament.', 409)
  }
}

function serializeRule(rule) {
  return {
    groupId: String(rule.groupId),
    subGroupId: rule.subGroupId ? String(rule.subGroupId) : null,
    qualifyCount: rule.qualifyCount,
  }
}

function findRule(rules, slot) {
  return (rules || []).find(
    (rule) =>
      idsAreEqual(rule.groupId, slot.groupId) && String(rule.subGroupId || '') === String(slot.subGroupId || ''),
  )
}

function findResolution(resolutions, slot) {
  return (resolutions || []).find(
    (resolution) =>
      idsAreEqual(resolution.groupId, slot.groupId) &&
      String(resolution.subGroupId || '') === String(slot.subGroupId || ''),
  )
}

function matchBelongsToSlot(match, slot, teamsById, tournament) {
  if (match.stage === 'knockout') {
    return false
  }
  if (leagueMatchForSlot(match, slot, teamsById, tournament)) {
    return true
  }
  const teamA = teamsById.get(String(match.teamA))
  const teamB = teamsById.get(String(match.teamB))
  return Boolean(teamA && teamB && teamInSlot(teamA, slot) && teamInSlot(teamB, slot))
}

function groupTitle(slot) {
  return String(slot.title || '').replace(/ Points Table$/, '')
}

export async function buildLeagueQualificationReview(tournament) {
  const slots = officialLeagueSlots(tournament)
  const [{ leagueTables }, teams, matches] = await Promise.all([
    buildLeagueTables(tournament),
    Team.find({ tournamentId: tournament._id }).lean(),
    Match.find({ tournamentId: tournament._id }).lean(),
  ])
  const teamsById = new Map(teams.map((team) => [String(team._id), team]))
  const savedRules = tournament.qualificationRules || []
  const savedResolutions = tournament.qualificationTieResolutions || []

  const reviewSlots = []
  const qualifiedTeams = []

  for (const slot of slots) {
    const table = leagueTables.find((item) => item.key === slot.key && item.groupId === slot.groupId)
    const standings = table?.standings || []
    const savedRule = findRule(savedRules, slot)
    const suggestedCount = suggestedQualifyCount(slot)
    const qualifyCount = savedRule ? savedRule.qualifyCount : suggestedCount
    const resolution = findResolution(savedResolutions, slot)
    const slotMatches = matches.filter((match) => matchBelongsToSlot(match, slot, teamsById, tournament))
    const incompleteMatches = slotMatches.filter((match) => UNFINISHED_MATCH_STATUSES.includes(match.status))
    const registeredCount = teams.filter((team) => teamInSlot(team, slot)).length
    const playableMatches = slotMatches.filter((match) => match.status !== MATCH_STATUSES.CANCELLED)
    const leagueComplete =
      incompleteMatches.length === 0 && (registeredCount < 2 || playableMatches.length > 0)

    const review = applyQualificationReview(standings, qualifyCount, resolution, { leagueComplete })
    const ready = leagueComplete && !review.tie

    const slotQualified = review.standings
      .filter((row) => row.qualificationReviewStatus === 'qualified')
      .map((row) => ({
        teamId: String(row.teamId),
        officialTeamId: row.officialTeamId || null,
        pairName: row.pairName || '',
        groupKey: slot.key,
        groupTitle: groupTitle(slot),
        groupId: slot.groupId,
        subGroupId: slot.subGroupId,
        position: row.position,
        tournamentPoints: row.tournamentPoints,
        extra: row.extra,
      }))

    qualifiedTeams.push(...slotQualified)

    reviewSlots.push({
      key: slot.key,
      title: slot.title,
      groupTitle: groupTitle(slot),
      groupId: slot.groupId,
      subGroupId: slot.subGroupId,
      configured: true,
      qualifyCount,
      suggestedQualifyCount: suggestedCount,
      rulesSaved: Boolean(savedRule),
      leagueComplete,
      ready,
      slotsLabel: `${qualifyCount} team${qualifyCount === 1 ? '' : 's'} qualify`,
      standings: review.standings,
      qualifiedTeamIds: slotQualified.map((team) => team.teamId),
      tie: review.tie
        ? {
            teamIds: review.tie.teamIds,
            slotsRemaining: review.tie.slotsRemaining,
            teams: review.standings
              .filter((row) => review.tie.teamIds.includes(String(row.teamId)))
              .map((row) => ({
                teamId: String(row.teamId),
                officialTeamId: row.officialTeamId || null,
                pairName: row.pairName || '',
                tournamentPoints: row.tournamentPoints,
                extra: row.extra,
              })),
          }
        : null,
      resolution: review.resolvedTie
        ? {
            teamIds: review.resolvedTie.selectedTeamIds,
            reason: resolution?.reason || '',
          }
        : null,
      incompleteMatches: incompleteMatches.map((match) => ({
        id: String(match._id),
        matchCode: formatMatchCode(match.matchNumber),
        status: match.status,
      })),
      message: !leagueComplete
        ? incompleteMatches.length > 0
          ? `${groupTitle(slot)} still has unfinished league matches: ${incompleteMatches
              .map((match) => formatMatchCode(match.matchNumber))
              .join(', ')}.`
          : `${groupTitle(slot)} has no completed league matches yet.`
        : review.tie
          ? `${groupTitle(slot)} has a qualification tie that needs manual resolution.`
          : '',
    })
  }

  const uniqueQualified = []
  const seen = new Set()
  for (const team of qualifiedTeams) {
    if (seen.has(team.teamId)) continue
    seen.add(team.teamId)
    uniqueQualified.push(team)
  }

  return {
    slots: reviewSlots,
    suggestedRules: slots.map((slot) => ({
      groupId: slot.groupId,
      subGroupId: slot.subGroupId,
      qualifyCount: suggestedQualifyCount(slot),
      title: slot.title,
    })),
    savedRules: savedRules.map(serializeRule),
    qualifiedTeams: uniqueQualified,
    ready: reviewSlots.length > 0 && reviewSlots.every((slot) => slot.ready),
  }
}

async function lockQualificationRevision(tournament, session) {
  const currentRevision = tournament.qualificationRevision || 0
  const locked = await Tournament.findOneAndUpdate(
    {
      _id: tournament._id,
      $or: [{ qualificationRevision: currentRevision }, { qualificationRevision: { $exists: false } }],
    },
    { $inc: { qualificationRevision: 1 } },
    { returnDocument: 'after', ...sessionOption(session) },
  )
  if (!locked) {
    throw new AppError('Qualification data changed while this request was being saved. Reload and try again.', 409)
  }
  return locked
}

export async function saveQualificationRules(actor, tournamentId, body = {}) {
  assertQualificationWriter(actor)
  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  if (!canManageQualification(actor, tournament)) {
    throw new AppError('You are not allowed to manage qualification.', 403)
  }
  assertWritableTournament(tournament)
  const { rules } = validateQualificationRulesInput(body)
  const slots = officialLeagueSlots(tournament)

  if (slots.length === 0) {
    throw new AppError('No league groups are configured for this tournament.', 409)
  }

  for (const rule of rules) {
    const slot = slots.find(
      (item) => item.groupId === rule.groupId && String(item.subGroupId || '') === String(rule.subGroupId || ''),
    )
    if (!slot) {
      throw new AppError('Qualification rules can only be saved for configured league groups.', 400)
    }
  }

  if (rules.length !== slots.length || slots.some((slot) => !findRule(rules, slot))) {
    throw new AppError('Save a qualification rule for every configured league group.', 400)
  }

  await withSafeTransaction(async (session) => {
    const current = await loadTournamentForActor(actor, tournamentId, { write: true, session })
    const locked = await lockQualificationRevision(current, session)
    locked.qualificationRules = rules.map((rule) => ({
      groupId: rule.groupId,
      subGroupId: rule.subGroupId,
      qualifyCount: rule.qualifyCount,
    }))
    locked.qualificationTieResolutions = (locked.qualificationTieResolutions || []).filter((resolution) => {
      const rule = findRule(rules, {
        groupId: String(resolution.groupId),
        subGroupId: resolution.subGroupId ? String(resolution.subGroupId) : null,
      })
      return Boolean(rule)
    })
    await locked.save(sessionOption(session))
  })

  return buildLeagueQualificationReview(await loadTournamentForActor(actor, tournamentId))
}

export async function resolveQualificationTie(actor, tournamentId, body = {}) {
  assertQualificationWriter(actor)
  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  if (!canManageQualification(actor, tournament)) {
    throw new AppError('You are not allowed to manage qualification.', 403)
  }
  assertWritableTournament(tournament)
  const input = validateQualificationTieInput(body)
  const review = await buildLeagueQualificationReview(tournament)
  const slot = review.slots.find(
    (item) => item.groupId === input.groupId && String(item.subGroupId || '') === String(input.subGroupId || ''),
  )
  if (!slot) {
    throw new AppError('Qualification ties can only be resolved for configured league groups.', 400)
  }
  if (!slot.leagueComplete) {
    throw new AppError(`${slot.groupTitle} cannot resolve qualification until its league matches are complete.`, 409)
  }
  if (!slot.tie) {
    throw new AppError(`${slot.groupTitle} does not currently have a qualification tie.`, 409)
  }
  if (input.teamIds.length !== slot.tie.slotsRemaining) {
    throw new AppError(
      `Select exactly ${slot.tie.slotsRemaining} team${slot.tie.slotsRemaining === 1 ? '' : 's'} from the tied group.`,
      400,
    )
  }
  if (input.teamIds.some((teamId) => !slot.tie.teamIds.includes(teamId))) {
    throw new AppError('Tie decisions can only include teams that are tied at the qualification boundary.', 400)
  }

  const teams = await Team.find({ _id: { $in: input.teamIds }, tournamentId: tournament._id })
  if (teams.length !== input.teamIds.length) {
    throw new AppError('Every selected team must belong to this tournament.', 400)
  }
  if (teams.some((team) => !teamInSlot(team, slot))) {
    throw new AppError('Every selected team must belong to the tied league group.', 400)
  }

  await withSafeTransaction(async (session) => {
    const current = await loadTournamentForActor(actor, tournamentId, { write: true, session })
    const locked = await lockQualificationRevision(current, session)
    const remaining = (locked.qualificationTieResolutions || []).filter(
      (resolution) =>
        !(
          idsAreEqual(resolution.groupId, input.groupId) &&
          String(resolution.subGroupId || '') === String(input.subGroupId || '')
        ),
    )
    remaining.push({
      groupId: input.groupId,
      subGroupId: input.subGroupId,
      teamIds: input.teamIds,
      reason: input.reason,
      resolvedBy: actor._id,
      resolvedAt: new Date(),
    })
    locked.qualificationTieResolutions = remaining
    await locked.save(sessionOption(session))
  })

  return buildLeagueQualificationReview(await loadTournamentForActor(actor, tournamentId))
}
