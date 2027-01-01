import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { rankStandings } from '../src/services/standingsCalculation.js'
import {
  applyQualificationReview,
  findBoundaryTie,
  suggestedQualifyCount,
} from '../src/services/qualificationCalculation.js'

function row(teamId, tournamentPoints, extra) {
  return { teamId, tournamentPoints, extra, rankingTied: false }
}

describe('qualification calculation', () => {
  test('suggests official counts without treating them as system limits', () => {
    assert.equal(suggestedQualifyCount({ key: 'A', prefix: 'A' }), 4)
    assert.equal(suggestedQualifyCount({ key: 'BA', prefix: 'BA' }), 2)
    assert.equal(suggestedQualifyCount({ key: 'CUSTOM', prefix: 'C' }), null)
  })

  test('qualifies by tournament points and extra only', () => {
    const standings = rankStandings([
      row('t3', 2, 4),
      row('t1', 4, 1),
      row('t2', 2, 8),
      row('t4', 0, -6),
    ])
    const review = applyQualificationReview(standings, 2)
    assert.deepEqual(review.qualifiedTeamIds, ['t1', 't2'])
    assert.equal(review.tie, null)
    assert.equal(review.standings.find((item) => item.teamId === 't3').qualificationReviewStatus, 'not_qualified')
    assert.equal(review.standings.find((item) => item.teamId === 't1').qualificationReviewStatus, 'qualified')
  })

  test('does not finalize qualification while league matches are incomplete', () => {
    const standings = rankStandings([row('t1', 4, 1), row('t2', 2, 8)])
    const review = applyQualificationReview(standings, 1, null, { leagueComplete: false })
    assert.deepEqual(review.qualifiedTeamIds, [])
    assert.equal(review.standings[0].qualificationReviewStatus, 'league_incomplete')
  })

  test('flags a boundary tie instead of choosing by team id or name', () => {
    const standings = rankStandings([
      row('aaa', 4, 10),
      row('zzz', 2, 3),
      row('mmm', 2, 3),
      row('bbb', 0, -4),
    ])
    const tie = findBoundaryTie(standings, 2)
    assert.ok(tie)
    assert.equal(tie.slotsRemaining, 1)
    assert.deepEqual(tie.teamIds.sort(), ['mmm', 'zzz'])

    const unresolved = applyQualificationReview(standings, 2)
    assert.equal(unresolved.qualifiedTeamIds.includes('aaa'), true)
    assert.equal(unresolved.standings.find((item) => item.teamId === 'zzz').qualificationReviewStatus, 'tie_review')
    assert.equal(unresolved.standings.find((item) => item.teamId === 'mmm').qualificationReviewStatus, 'tie_review')
    assert.equal(unresolved.qualifiedTeamIds.includes('zzz'), false)
    assert.equal(unresolved.qualifiedTeamIds.includes('mmm'), false)
  })

  test('accepts an explicit admin tie decision', () => {
    const standings = rankStandings([
      row('aaa', 4, 10),
      row('zzz', 2, 3),
      row('mmm', 2, 3),
    ])
    const review = applyQualificationReview(standings, 2, { teamIds: ['mmm'], reason: 'Admin review after league play' })
    assert.deepEqual(review.qualifiedTeamIds, ['aaa', 'mmm'])
    assert.equal(review.tie, null)
    assert.equal(review.standings.find((item) => item.teamId === 'zzz').qualificationReviewStatus, 'not_qualified')
  })
})
