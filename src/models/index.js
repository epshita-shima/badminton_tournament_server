import { User } from './User.js'
import { Tournament } from './Tournament.js'
import { Player } from './Player.js'
import { Team } from './Team.js'
import { Match } from './Match.js'
import { Series } from './Series.js'
import { Court } from './Court.js'
import { Game } from './Game.js'
import { ScoreEvent } from './ScoreEvent.js'
import { QualificationEvent } from './QualificationEvent.js'
import { RefreshToken } from './RefreshToken.js'

export { User, Tournament, Player, Team, Match, Series, Court, Game, ScoreEvent, QualificationEvent, RefreshToken }

export function registerModels() {
  return {
    User,
    Tournament,
    Player,
    Team,
    Match,
    Series,
    Court,
    Game,
    ScoreEvent,
    QualificationEvent,
    RefreshToken,
  }
}

export function getModelIndexes() {
  return {
    User: User.schema.indexes(),
    Tournament: Tournament.schema.indexes(),
    Player: Player.schema.indexes(),
    Team: Team.schema.indexes(),
    Match: Match.schema.indexes(),
    Series: Series.schema.indexes(),
    Court: Court.schema.indexes(),
    Game: Game.schema.indexes(),
    ScoreEvent: ScoreEvent.schema.indexes(),
    QualificationEvent: QualificationEvent.schema.indexes(),
    RefreshToken: RefreshToken.schema.indexes(),
  }
}
