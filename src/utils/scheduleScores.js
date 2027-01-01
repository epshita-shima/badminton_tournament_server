import { GAME_STATUSES, MATCH_STATUSES } from '../constants/statuses.js'
import { formatDateOnly } from './dateOnly.js'
import { pairIdentityLabel } from './teamDisplay.js'

export function scheduleStageLabel(match) {
  return match?.stage === 'knockout' ? 'Knockout' : 'League'
}

export function tournamentDateRange(tournament) {
  const start = formatDateOnly(tournament?.startDate)
  const end = formatDateOnly(tournament?.endDate)
  if (start && end && start !== end) {
    return `${start} to ${end}`
  }
  return start || end || ''
}

export function scoreableSets(games = []) {
  return (games || [])
    .filter((game) => [GAME_STATUSES.COMPLETED, GAME_STATUSES.LIVE].includes(game.status))
    .sort((left, right) => left.gameNumber - right.gameNumber)
    .map((game) => ({
      gameNumber: game.gameNumber,
      teamAScore: game.teamAScore ?? 0,
      teamBScore: game.teamBScore ?? 0,
      autoAwarded: Boolean(game.autoAwarded),
      status: game.status,
    }))
}

function formatSetNumber(gameNumber) {
  return `Set ${String(gameNumber).padStart(2, '0')}`
}

function positionalSetWinner(set) {
  if (set.status !== GAME_STATUSES.COMPLETED) {
    return ''
  }
  const teamAScore = Number(set.teamAScore)
  const teamBScore = Number(set.teamBScore)
  if (!Number.isFinite(teamAScore) || !Number.isFinite(teamBScore) || teamAScore === teamBScore) {
    return ''
  }
  return teamAScore > teamBScore ? 'Team-1' : 'Team-2'
}

function formatSetScore(set) {
  if (set.autoAwarded) {
    return `${formatSetNumber(set.gameNumber)}: Auto-awarded (15–0)`
  }

  const winner = positionalSetWinner(set)
  const outcome = winner ? `${winner} Won` : set.status === GAME_STATUSES.LIVE ? 'Live' : 'Completed'
  return `${formatSetNumber(set.gameNumber)}: Team-1 ${set.teamAScore}–${set.teamBScore} Team-2 — ${outcome}`
}

export function scheduleScoreLabel(match, sets = []) {
  if (match?.status === MATCH_STATUSES.CANCELLED) {
    return 'Cancelled'
  }
  if (match?.status === MATCH_STATUSES.LIVE) {
    return sets.length ? sets.map(formatSetScore).join(' · ') : 'Live'
  }
  if (match?.status === MATCH_STATUSES.COMPLETED) {
    return sets.length ? sets.map(formatSetScore).join(' · ') : 'Scores unavailable'
  }
  return match?.matchDate ? 'Upcoming' : 'Pending'
}

function scheduleSideLabel(team, placeholder) {
  if (team?.id || team?.pairName || team?.name) {
    return pairIdentityLabel(team)
  }
  return placeholder || 'To be confirmed'
}

export function scheduleWinnerLabel(match) {
  if (match?.status !== MATCH_STATUSES.COMPLETED || !match.winnerTeamId) {
    return ''
  }

  const winnerId = String(match.winnerTeamId)
  if (String(match.teamA?.id || '') === winnerId) {
    return scheduleSideLabel(match.teamA, match.teamAPlaceholder)
  }
  if (String(match.teamB?.id || '') === winnerId) {
    return scheduleSideLabel(match.teamB, match.teamBPlaceholder)
  }
  return ''
}

export function attachScheduleScores(match, games = []) {
  const sets = [MATCH_STATUSES.LIVE, MATCH_STATUSES.COMPLETED].includes(match.status) ? scoreableSets(games) : []
  return {
    ...match,
    stageLabel: scheduleStageLabel(match),
    sets,
    scoreLabel: scheduleScoreLabel(match, sets),
    winnerLabel: scheduleWinnerLabel(match),
  }
}
