import { Match } from '../models/Match.js'
import { Game } from '../models/Game.js'
import { ScoreEvent } from '../models/ScoreEvent.js'
import { Team } from '../models/Team.js'
import { Tournament } from '../models/Tournament.js'
import { GROUP_A_BRACKET_KEY, GROUP_A_FIXTURES, groupAFixtureByKey } from '../constants/groupAKnockout.js'
import { GAME_STATUSES, MATCH_STATUSES, TEAM_REGISTRATION_STATUSES, TOURNAMENT_STATUSES } from '../constants/statuses.js'
import { USER_ROLES } from '../constants/roles.js'
import { AppError } from '../utils/AppError.js'
import { idsAreEqual } from '../utils/objectId.js'
import { toPublicMatch } from '../utils/sanitizeMatch.js'
import { nextNumericMatchNumber } from '../utils/matchNumber.js'
import { assertValidObjectId } from '../validators/objectId.js'
import { canManageTournaments } from './permissionService.js'
import { canAccessTournament } from './tournamentService.js'
import { buildLeagueQualificationReview } from './qualificationReviewService.js'
import { ensureMatchSetSlots } from './matchSetService.js'
import { resolveScoringConfig } from './scoringRules.js'
import { withSafeTransaction } from './transactionService.js'
import {
  downstreamNeedsProtection,
  participantFromSource,
  selectGroupASeeds,
  validateKnockoutFixtureGraph,
  validateStoredKnockoutMatches,
} from './groupAKnockoutBracket.js'

function sessionOption(session) {
  return session ? { session } : {}
}

function queryWithSession(query, session) {
  return session ? query.session(session) : query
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

function groupASlot(review) {
  return (review.slots || []).find((slot) => slot.key === 'A') || null
}

function sourcePayload(source) {
  if (source.type === 'seed') {
    return { kind: 'seed', position: source.position }
  }
  return { kind: source.outcome, fixtureKey: source.fixtureKey }
}

async function loadBracketMatches(tournamentId, session) {
  return queryWithSession(Match.find({ tournamentId, bracketKey: GROUP_A_BRACKET_KEY }).sort({ matchNumber: 1 }), session)
}

async function nextBracketMatchNumber(tournament, session) {
  const matches = await queryWithSession(
    Match.find({ tournamentId: tournament._id }).select('matchNumber').lean(),
    session,
  )
  return nextNumericMatchNumber(tournament, matches)
}

async function matchHasStartedInSession(match, session) {
  if (downstreamNeedsProtection(match)) {
    return true
  }

  const [startedGame, scoreEvent] = await Promise.all([
    queryWithSession(
      Game.exists({
        matchId: match._id,
        $or: [{ startedAt: { $ne: null } }, { status: { $in: [GAME_STATUSES.LIVE, GAME_STATUSES.COMPLETED] } }],
      }),
      session,
    ),
    queryWithSession(ScoreEvent.exists({ matchId: match._id }), session),
  ])
  return Boolean(startedGame) || Boolean(scoreEvent)
}

async function assertGroupABracketTeams(tournament, groupA, teamIds, session) {
  const uniqueIds = [...new Set((teamIds || []).filter(Boolean).map(String))]
  if (uniqueIds.length === 0) return

  const teams = await queryWithSession(Team.find({ _id: { $in: uniqueIds } }), session)
  if (teams.length !== uniqueIds.length) {
    throw new AppError('A Group A bracket participant could not be found.', 409)
  }

  for (const team of teams) {
    if (!idsAreEqual(team.tournamentId, tournament._id)) {
      throw new AppError('A team from another tournament cannot enter the Group A bracket.', 409)
    }
    if (!idsAreEqual(team.groupId, groupA._id)) {
      throw new AppError('Only Group A teams can enter the Group A bracket.', 409)
    }
    if (team.registrationStatus !== TEAM_REGISTRATION_STATUSES.REGISTERED) {
      throw new AppError('Only registered Group A teams can enter the bracket.', 409)
    }
  }
}

function expectedParticipant(source, seeds, matchesByFixture, { seedsAvailable }) {
  if (!source) return { teamId: null, placeholder: '', skip: false }
  if (source.kind === 'seed' || source.type === 'seed') {
    if (!seedsAvailable) {
      return { teamId: null, placeholder: `Group A Position ${source.position}`, skip: true }
    }
    const seed = seeds.find((item) => item.position === source.position)
    return { teamId: seed?.teamId || null, placeholder: seed ? '' : `Group A Position ${source.position}`, skip: false }
  }

  const sourceMatch = matchesByFixture.get(source.fixtureKey)
  const teamId = participantFromSource(sourceMatch, source.kind || source.outcome)
  const fixture = groupAFixtureByKey(source.fixtureKey)
  const placeholder =
    source.placeholder ||
    `${(source.kind || source.outcome) === 'loser' ? 'Loser' : 'Winner'} ${fixture?.roundName || source.fixtureKey}`
  return { teamId, placeholder: teamId ? '' : placeholder, skip: false }
}

async function applySide(match, side, expected, session, { force = false } = {}) {
  if (expected.skip) {
    return false
  }

  const placeholderField = side === 'teamA' ? 'teamAPlaceholder' : 'teamBPlaceholder'
  const currentTeamId = match[side] ? String(match[side]._id || match[side]) : null
  const nextTeamId = expected.teamId
  const unchanged = String(currentTeamId || '') === String(nextTeamId || '')

  if (unchanged) {
    if (!nextTeamId) {
      match[placeholderField] = expected.placeholder
    }
    return false
  }

  const started = await matchHasStartedInSession(match, session)
  if (started && !force) {
    match.progressionConflict = true
    match.progressionConflictMessage = `${match.roundName || match.fixtureKey} has already started or completed, so its participants were not overwritten.`
    return true
  }

  match[side] = nextTeamId || undefined
  match[placeholderField] = nextTeamId ? '' : expected.placeholder
  return false
}

export async function syncGroupAKnockoutProgression(tournamentId, session = null) {
  if (!tournamentId) return null
  try {
    validateKnockoutFixtureGraph(GROUP_A_FIXTURES)
  } catch (error) {
    throw new AppError(error.message, 409)
  }
  const tournament = await queryWithSession(Tournament.findById(tournamentId), session)
  if (!tournament) return null

  const matches = await loadBracketMatches(tournament._id, session)
  if (matches.length === 0) return null

  try {
    validateStoredKnockoutMatches(matches)
  } catch (error) {
    for (const match of matches) {
      match.progressionConflict = true
      match.progressionConflictMessage = error.message
      await match.save(sessionOption(session))
    }
    return matches
  }

  let seeds = []
  try {
    const review = await buildLeagueQualificationReview(tournament)
    seeds = selectGroupASeeds(groupASlot(review))
  } catch {
    seeds = []
  }
  const seedsAvailable = seeds.length === 4

  const matchesByFixture = new Map(matches.map((match) => [match.fixtureKey, match]))

  for (const fixture of GROUP_A_FIXTURES) {
    const match = matchesByFixture.get(fixture.fixtureKey)
    if (!match) continue

    const expectedA = expectedParticipant(fixture.teamA, seeds, matchesByFixture, {
      seedsAvailable,
    })
    const expectedB = expectedParticipant(fixture.teamB, seeds, matchesByFixture, {
      seedsAvailable,
    })

    if (expectedA.teamId && expectedB.teamId && expectedA.teamId === expectedB.teamId) {
      match.progressionConflict = true
      match.progressionConflictMessage = `${fixture.roundName} cannot use the same team on both sides.`
      await match.save(sessionOption(session))
      continue
    }

    const groupA = (tournament.groups || []).find((group) => idsAreEqual(group._id, match.groupId))
    if (groupA) {
      try {
        await assertGroupABracketTeams(tournament, groupA, [expectedA.teamId, expectedB.teamId], session)
      } catch (error) {
        match.progressionConflict = true
        match.progressionConflictMessage = error.message
        await match.save(sessionOption(session))
        continue
      }
    }

    const before = {
      teamA: match.teamA ? String(match.teamA._id || match.teamA) : '',
      teamB: match.teamB ? String(match.teamB._id || match.teamB) : '',
      teamAPlaceholder: match.teamAPlaceholder || '',
      teamBPlaceholder: match.teamBPlaceholder || '',
      progressionConflict: Boolean(match.progressionConflict),
      progressionConflictMessage: match.progressionConflictMessage || '',
    }
    const conflictA = await applySide(match, 'teamA', expectedA, session)
    const conflictB = await applySide(match, 'teamB', expectedB, session)
    if (!conflictA && !conflictB) {
      match.progressionConflict = false
      match.progressionConflictMessage = ''
    }
    const unchanged =
      before.teamA === String(match.teamA || '') &&
      before.teamB === String(match.teamB || '') &&
      before.teamAPlaceholder === String(match.teamAPlaceholder || '') &&
      before.teamBPlaceholder === String(match.teamBPlaceholder || '') &&
      before.progressionConflict === Boolean(match.progressionConflict) &&
      before.progressionConflictMessage === String(match.progressionConflictMessage || '')
    if (!unchanged) {
      await match.save(sessionOption(session))
    }
  }

  return matches
}

function setScoresFromGames(games) {
  return (games || [])
    .filter((game) => game.status === GAME_STATUSES.COMPLETED || game.status === GAME_STATUSES.LIVE)
    .sort((left, right) => left.gameNumber - right.gameNumber)
    .map((game) => `${game.teamAScore ?? 0}–${game.teamBScore ?? 0}`)
}

async function serializeBracket(tournament, actor) {
  await withSafeTransaction((session) => syncGroupAKnockoutProgression(tournament._id, session))
  const review = await buildLeagueQualificationReview(tournament)
  const slot = groupASlot(review)
  let seeds = []
  let generationError = ''
  try {
    seeds = selectGroupASeeds(slot)
  } catch (error) {
    generationError = error.message
  }

  const matches = await Match.find({ tournamentId: tournament._id, bracketKey: GROUP_A_BRACKET_KEY })
    .populate({ path: 'teamA', populate: { path: 'players', select: 'name' } })
    .populate({ path: 'teamB', populate: { path: 'players', select: 'name' } })
    .sort({ matchNumber: 1 })

  const games = matches.length
    ? await Game.find({ matchId: { $in: matches.map((match) => match._id) } })
        .select('status winnerTeamId matchId gameNumber teamAScore teamBScore')
        .lean()
    : []

  const fixtures = GROUP_A_FIXTURES.map((fixture) => {
    const match = matches.find((item) => item.fixtureKey === fixture.fixtureKey)
    const matchGames = match ? games.filter((game) => String(game.matchId) === String(match._id)) : []
    const publicMatch = match ? toPublicMatch(match, matchGames) : null
    if (publicMatch) {
      publicMatch.setScores = setScoresFromGames(matchGames)
    }
    return {
      fixtureKey: fixture.fixtureKey,
      roundName: fixture.roundName,
      feeds: fixture.feeds.map((feed) => ({
        ...feed,
        roundName: groupAFixtureByKey(feed.fixtureKey)?.roundName || feed.fixtureKey,
      })),
      match: publicMatch,
    }
  })

  return {
    tournament: { id: String(tournament._id), name: tournament.name, status: tournament.status },
    generated: matches.length === GROUP_A_FIXTURES.length,
    canGenerate: Boolean(
      seeds.length === 4 && canManageTournaments(actor) && canAccessTournament(actor, tournament, { write: true }),
    ),
    generationError,
    seeds,
    fixtures,
    conflicts: fixtures
      .filter((fixture) => fixture.match?.progressionConflict)
      .map((fixture) => ({
        fixtureKey: fixture.fixtureKey,
        matchId: fixture.match.id,
        message: fixture.match.progressionConflictMessage,
      })),
    permissions: {
      canManage: canManageTournaments(actor) && canAccessTournament(actor, tournament, { write: true }),
    },
  }
}

export async function getGroupAKnockoutBracket(actor, tournamentId) {
  const tournament = await loadTournamentForActor(actor, tournamentId)
  return serializeBracket(tournament, actor)
}

export async function generateGroupAKnockoutBracket(actor, tournamentId) {
  if (actor.role === USER_ROLES.SCOREKEEPER || actor.role === USER_ROLES.VIEWER) {
    throw new AppError('You are not allowed to generate the Group A bracket.', 403)
  }
  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  if (!canManageTournaments(actor) || !canAccessTournament(actor, tournament, { write: true })) {
    throw new AppError('You are not allowed to generate the Group A bracket.', 403)
  }
  if (tournament.status === TOURNAMENT_STATUSES.CANCELLED || tournament.status === TOURNAMENT_STATUSES.COMPLETED) {
    throw new AppError('The Group A bracket cannot be generated for a completed or cancelled tournament.', 409)
  }

  try {
    validateKnockoutFixtureGraph(GROUP_A_FIXTURES)
  } catch (error) {
    throw new AppError(error.message, 409)
  }

  const review = await buildLeagueQualificationReview(tournament)
  try {
    selectGroupASeeds(groupASlot(review))
  } catch (error) {
    throw new AppError(error.message, 409)
  }

  const groupA = (tournament.groups || []).find((group) => String(group._id) === String(groupASlot(review).groupId))
  if (!groupA) {
    throw new AppError('Group A is not configured for this tournament.', 409)
  }

  try {
    await withSafeTransaction(async (session) => {
      const existing = await loadBracketMatches(tournament._id, session)
      if (existing.length === GROUP_A_FIXTURES.length) {
        await syncGroupAKnockoutProgression(tournament._id, session)
        return
      }
      if (existing.length > 0) {
        throw new AppError('The Group A bracket is incomplete. Existing fixtures were left unchanged.', 409)
      }

      const seeds = selectGroupASeeds(groupASlot(await buildLeagueQualificationReview(tournament)))
      await assertGroupABracketTeams(
        tournament,
        groupA,
        seeds.map((seed) => seed.teamId),
        session,
      )
      let nextNumber = await nextBracketMatchNumber(tournament, session)

      for (const fixture of GROUP_A_FIXTURES) {
        const teamASeed = fixture.teamA.type === 'seed' ? seeds.find((seed) => seed.position === fixture.teamA.position) : null
        const teamBSeed = fixture.teamB.type === 'seed' ? seeds.find((seed) => seed.position === fixture.teamB.position) : null
        if (teamASeed && teamBSeed && teamASeed.teamId === teamBSeed.teamId) {
          throw new AppError('A team cannot play against itself.', 409)
        }

        const [created] = await Match.create(
          [
            {
              tournamentId: tournament._id,
              groupId: groupA._id,
              matchNumber: nextNumber,
              stage: 'knockout',
              roundName: fixture.roundName,
              bracketKey: GROUP_A_BRACKET_KEY,
              fixtureKey: fixture.fixtureKey,
              teamA: teamASeed?.teamId,
              teamB: teamBSeed?.teamId,
              teamAPlaceholder: teamASeed ? '' : fixture.teamA.placeholder,
              teamBPlaceholder: teamBSeed ? '' : fixture.teamB.placeholder,
              teamASource: sourcePayload(fixture.teamA),
              teamBSource: sourcePayload(fixture.teamB),
              status: MATCH_STATUSES.SCHEDULED,
              createdBy: actor._id,
            },
          ],
          sessionOption(session),
        )
        await ensureMatchSetSlots(created._id, resolveScoringConfig(tournament.scoringConfig).bestOf, session)
        nextNumber += 1
      }
    })
  } catch (error) {
    if (error?.code === 11000) {
      const existing = await loadBracketMatches(tournament._id)
      if (existing.length !== GROUP_A_FIXTURES.length) {
        throw new AppError('The Group A bracket could not be generated because a concurrent update was detected.', 409)
      }
      await withSafeTransaction((session) => syncGroupAKnockoutProgression(tournament._id, session))
    } else {
      throw error
    }
  }

  return serializeBracket(await loadTournamentForActor(actor, tournamentId), actor)
}

export async function resolveGroupAKnockoutConflict(actor, tournamentId, matchId) {
  if (actor.role === USER_ROLES.SCOREKEEPER || actor.role === USER_ROLES.VIEWER) {
    throw new AppError('You are not allowed to resolve bracket conflicts.', 403)
  }
  const tournament = await loadTournamentForActor(actor, tournamentId, { write: true })
  if (!canManageTournaments(actor) || !canAccessTournament(actor, tournament, { write: true })) {
    throw new AppError('You are not allowed to resolve bracket conflicts.', 403)
  }
  assertValidObjectId(matchId, 'matchId')

  const match = await Match.findById(matchId)
  if (!match || !idsAreEqual(match.tournamentId, tournament._id) || match.bracketKey !== GROUP_A_BRACKET_KEY) {
    throw new AppError('Group A bracket match not found.', 404)
  }
  await withSafeTransaction(async (session) => {
    const current = await queryWithSession(Match.findById(matchId), session)
    if (!current || !idsAreEqual(current.tournamentId, tournament._id) || current.bracketKey !== GROUP_A_BRACKET_KEY) {
      throw new AppError('Group A bracket match not found.', 404)
    }
    if (current.status === MATCH_STATUSES.LIVE) {
      throw new AppError('A live downstream match cannot be overwritten while scoring is in progress.', 409)
    }
    if (current.status === MATCH_STATUSES.COMPLETED) {
      throw new AppError('A completed downstream match cannot be overwritten. Correct the recorded result first.', 409)
    }

    const review = await buildLeagueQualificationReview(tournament)
    let seeds = []
    try {
      seeds = selectGroupASeeds(groupASlot(review))
    } catch {
      seeds = []
    }
    const matches = await loadBracketMatches(tournament._id, session)
    const matchesByFixture = new Map(matches.map((item) => [item.fixtureKey, item]))
    const fixture = groupAFixtureByKey(current.fixtureKey)
    const expectedA = expectedParticipant(fixture.teamA, seeds, matchesByFixture, {
      seedsAvailable: seeds.length === 4,
    })
    const expectedB = expectedParticipant(fixture.teamB, seeds, matchesByFixture, {
      seedsAvailable: seeds.length === 4,
    })

    if (expectedA.teamId && expectedB.teamId && expectedA.teamId === expectedB.teamId) {
      throw new AppError('A team cannot play against itself.', 409)
    }

    const groupA = (tournament.groups || []).find((group) => idsAreEqual(group._id, current.groupId))
    if (!groupA) {
      throw new AppError('Group A is not configured for this tournament.', 409)
    }
    await assertGroupABracketTeams(tournament, groupA, [expectedA.teamId, expectedB.teamId], session)

    if (!expectedA.skip) {
      current.teamA = expectedA.teamId || undefined
      current.teamAPlaceholder = expectedA.teamId ? '' : expectedA.placeholder
    }
    if (!expectedB.skip) {
      current.teamB = expectedB.teamId || undefined
      current.teamBPlaceholder = expectedB.teamId ? '' : expectedB.placeholder
    }
    current.progressionConflict = false
    current.progressionConflictMessage = ''
    await current.save(sessionOption(session))
    await syncGroupAKnockoutProgression(tournament._id, session)
  })

  return serializeBracket(tournament, actor)
}
