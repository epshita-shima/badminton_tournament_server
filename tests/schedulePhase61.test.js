import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  attachScheduleScores,
  scheduleScoreLabel,
  scheduleStageLabel,
  scheduleWinnerLabel,
  scoreableSets,
  tournamentDateRange,
} from '../src/utils/scheduleScores.js'
import { formatDateOnly, parseDateOnly, weekdayInDhaka } from '../src/utils/dateOnly.js'
import { buildTablePdf } from '../src/utils/simplePdf.js'

describe('phase 6.1 printable schedule scores', () => {
  test('shows upcoming or pending without fake scores', () => {
    assert.equal(scheduleScoreLabel({ status: 'scheduled', matchDate: '2027-01-02' }, [{ teamAScore: 0, teamBScore: 0 }]), 'Upcoming')
    assert.equal(scheduleScoreLabel({ status: 'ready' }, []), 'Pending')
    assert.equal(scheduleScoreLabel({ status: 'cancelled', matchDate: '2027-01-02' }, []), 'Cancelled')
  })

  test('uses live and completed set scores from stored games', () => {
    const liveSets = scoreableSets([
      { gameNumber: 1, status: 'completed', teamAScore: 15, teamBScore: 11 },
      { gameNumber: 2, status: 'live', teamAScore: 8, teamBScore: 6 },
      { gameNumber: 3, status: 'pending', teamAScore: 0, teamBScore: 0 },
    ])
    assert.equal(liveSets.length, 2)
    assert.equal(
      scheduleScoreLabel({ status: 'live' }, liveSets),
      'Set 01: Team-1 15–11 Team-2 — Team-1 Won · Set 02: Team-1 8–6 Team-2 — Live',
    )

    const completedSets = scoreableSets([
      { gameNumber: 1, status: 'completed', teamAScore: 15, teamBScore: 10 },
      { gameNumber: 2, status: 'completed', teamAScore: 15, teamBScore: 12 },
      { gameNumber: 3, status: 'completed', teamAScore: 15, teamBScore: 0, autoAwarded: true },
    ])
    assert.equal(
      scheduleScoreLabel({ status: 'completed' }, completedSets),
      'Set 01: Team-1 15–10 Team-2 — Team-1 Won · Set 02: Team-1 15–12 Team-2 — Team-1 Won · Set 03: Auto-awarded (15–0)',
    )
  })

  test('identifies league or knockout stage and the completed winner', () => {
    assert.equal(scheduleStageLabel({ stage: 'league' }), 'League')
    assert.equal(scheduleStageLabel({ stage: 'knockout' }), 'Knockout')
    assert.equal(
      scheduleWinnerLabel({
        status: 'completed',
        winnerTeamId: 'team-a',
        teamA: { id: 'team-a', officialTeamId: 'A-1', players: [{ name: 'Karim' }, { name: 'Rahim' }] },
        teamB: { id: 'team-b', officialTeamId: 'A-2', players: [{ name: 'Hasan' }, { name: 'Jamal' }] },
      }),
      'A-1 — Karim & Rahim',
    )
  })

  test('keeps Asia/Dhaka dates and tournament date ranges from shifting', () => {
    const stored = parseDateOnly('2027-01-02')
    assert.equal(formatDateOnly(stored), '2027-01-02')
    assert.equal(weekdayInDhaka(stored), 'Saturday')
    assert.equal(
      tournamentDateRange({ startDate: stored, endDate: parseDateOnly('2027-01-04') }),
      '2027-01-02 to 2027-01-04',
    )
  })

  test('attaches score fields and builds a landscape schedule PDF with page numbers', () => {
    const item = attachScheduleScores(
      {
        status: 'completed',
        stage: 'knockout',
        matchDate: '2027-01-02',
        winnerTeamId: 'team-a',
        teamA: { id: 'team-a', officialTeamId: 'A-1', players: [{ name: 'Karim' }, { name: 'Rahim' }] },
        teamB: { id: 'team-b', officialTeamId: 'A-2', players: [{ name: 'Hasan' }, { name: 'Jamal' }] },
      },
      [
        { gameNumber: 1, status: 'completed', teamAScore: 15, teamBScore: 9 },
        { gameNumber: 2, status: 'completed', teamAScore: 15, teamBScore: 8 },
        { gameNumber: 3, status: 'completed', teamAScore: 15, teamBScore: 0, autoAwarded: true },
      ],
    )
    assert.equal(item.stageLabel, 'Knockout')
    assert.match(item.scoreLabel, /Auto-awarded \(15–0\)/)
    assert.equal(item.winnerLabel, 'A-1 — Karim & Rahim')

    const pdf = buildTablePdf({
      title: 'Tournament Match Schedule',
      subtitleLines: ['Tournament: Anis Memorial', 'Tournament Date: 2027-01-02'],
      columns: [
        { key: 'scheduleNumber', label: 'Match No', weight: 1 },
        { key: 'scoreLabel', label: 'Set Scores', weight: 2 },
      ],
      rows: [{ scheduleNumber: '01', scoreLabel: item.scoreLabel }],
    }).toString('latin1')
    assert.match(pdf, /Page 1 of 1/)
    assert.match(pdf, /Tournament Match Schedule/)
  })
})
