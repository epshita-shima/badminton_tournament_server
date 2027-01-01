export const GROUP_A_BRACKET_KEY = 'group-a'

export const GROUP_A_FIXTURES = Object.freeze([
  {
    fixtureKey: 'qualifier-1',
    roundName: 'Qualifier 1',
    teamA: { type: 'seed', position: 1 },
    teamB: { type: 'seed', position: 2 },
    feeds: [{ fixtureKey: 'qualifier-2', side: 'teamA', outcome: 'loser' }, { fixtureKey: 'final', side: 'teamA', outcome: 'winner' }],
  },
  {
    fixtureKey: 'eliminator',
    roundName: 'Eliminator',
    teamA: { type: 'seed', position: 3 },
    teamB: { type: 'seed', position: 4 },
    feeds: [{ fixtureKey: 'qualifier-2', side: 'teamB', outcome: 'winner' }],
  },
  {
    fixtureKey: 'qualifier-2',
    roundName: 'Qualifier 2',
    teamA: { type: 'source', fixtureKey: 'qualifier-1', outcome: 'loser', placeholder: 'Loser Qualifier 1' },
    teamB: { type: 'source', fixtureKey: 'eliminator', outcome: 'winner', placeholder: 'Winner Eliminator' },
    feeds: [{ fixtureKey: 'final', side: 'teamB', outcome: 'winner' }],
  },
  {
    fixtureKey: 'final',
    roundName: 'Final',
    teamA: { type: 'source', fixtureKey: 'qualifier-1', outcome: 'winner', placeholder: 'Winner Qualifier 1' },
    teamB: { type: 'source', fixtureKey: 'qualifier-2', outcome: 'winner', placeholder: 'Winner Qualifier 2' },
    feeds: [],
  },
])

export function groupAFixtureByKey(fixtureKey) {
  return GROUP_A_FIXTURES.find((fixture) => fixture.fixtureKey === fixtureKey) || null
}
