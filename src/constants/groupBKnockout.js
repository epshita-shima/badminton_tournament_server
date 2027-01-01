export const GROUP_B_BRACKET_KEY = 'group-b'

export const GROUP_B_QF_SLOT_KEYS = Object.freeze(['BA', 'BB', 'BC', 'BD'])

export const GROUP_B_FIXTURES = Object.freeze([
  {
    fixtureKey: 'qf1',
    roundName: 'QF1',
    teamA: { type: 'seed', slotKey: 'BA', position: 1, placeholder: 'Sub-Group A Position 1' },
    teamB: { type: 'seed', slotKey: 'BC', position: 2, placeholder: 'Sub-Group C Position 2' },
    feeds: [{ fixtureKey: 'sf1', side: 'teamA', outcome: 'winner' }],
  },
  {
    fixtureKey: 'qf2',
    roundName: 'QF2',
    teamA: { type: 'seed', slotKey: 'BA', position: 2, placeholder: 'Sub-Group A Position 2' },
    teamB: { type: 'seed', slotKey: 'BC', position: 1, placeholder: 'Sub-Group C Position 1' },
    feeds: [{ fixtureKey: 'sf2', side: 'teamA', outcome: 'winner' }],
  },
  {
    fixtureKey: 'qf3',
    roundName: 'QF3',
    teamA: { type: 'seed', slotKey: 'BB', position: 1, placeholder: 'Sub-Group B Position 1' },
    teamB: { type: 'seed', slotKey: 'BD', position: 2, placeholder: 'Sub-Group D Position 2' },
    feeds: [{ fixtureKey: 'sf2', side: 'teamB', outcome: 'winner' }],
  },
  {
    fixtureKey: 'qf4',
    roundName: 'QF4',
    teamA: { type: 'seed', slotKey: 'BB', position: 2, placeholder: 'Sub-Group B Position 2' },
    teamB: { type: 'seed', slotKey: 'BD', position: 1, placeholder: 'Sub-Group D Position 1' },
    feeds: [{ fixtureKey: 'sf1', side: 'teamB', outcome: 'winner' }],
  },
  {
    fixtureKey: 'sf1',
    roundName: 'SF1',
    teamA: { type: 'source', fixtureKey: 'qf1', outcome: 'winner', placeholder: 'Winner QF1' },
    teamB: { type: 'source', fixtureKey: 'qf4', outcome: 'winner', placeholder: 'Winner QF4' },
    feeds: [{ fixtureKey: 'final', side: 'teamA', outcome: 'winner' }],
  },
  {
    fixtureKey: 'sf2',
    roundName: 'SF2',
    teamA: { type: 'source', fixtureKey: 'qf2', outcome: 'winner', placeholder: 'Winner QF2' },
    teamB: { type: 'source', fixtureKey: 'qf3', outcome: 'winner', placeholder: 'Winner QF3' },
    feeds: [{ fixtureKey: 'final', side: 'teamB', outcome: 'winner' }],
  },
  {
    fixtureKey: 'final',
    roundName: 'Group B Final',
    teamA: { type: 'source', fixtureKey: 'sf1', outcome: 'winner', placeholder: 'Winner SF1' },
    teamB: { type: 'source', fixtureKey: 'sf2', outcome: 'winner', placeholder: 'Winner SF2' },
    feeds: [],
  },
])

export function groupBFixtureByKey(fixtureKey) {
  return GROUP_B_FIXTURES.find((fixture) => fixture.fixtureKey === fixtureKey) || null
}
