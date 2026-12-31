# Database Schema

This document describes the MongoDB design for Badminton Tournament Management Software. The collections are defined with Mongoose models in `backend/src/models`. Tournament, player, team, match, and live scoring CRUD APIs are reserved for later steps.

## Relationship diagram

```mermaid
erDiagram
    USER ||--o{ TOURNAMENT : creates
    USER ||--o{ TEAM : creates
    USER ||--o{ MATCH : creates
    USER ||--o{ SCORE_EVENT : records
    TOURNAMENT ||--o{ TEAM : contains
    TOURNAMENT ||--o{ MATCH : schedules
    TOURNAMENT ||--o{ SCORE_EVENT : audits
    PLAYER }o--o{ TEAM : plays_in
    TEAM ||--o{ MATCH : teamA_or_teamB
    MATCH ||--o{ GAME : contains
    MATCH ||--o{ SCORE_EVENT : records
    GAME ||--o{ SCORE_EVENT : records
    TEAM ||--o{ SCORE_EVENT : receives
    PLAYER ||--o{ SCORE_EVENT : credited
    SCORE_EVENT ||--o| SCORE_EVENT : corrects_or_undoes

    USER {
        ObjectId _id
        string email
        string role
        string passwordHash
    }
    TOURNAMENT {
        ObjectId _id
        string status
        object scoringConfig
    }
    PLAYER {
        ObjectId _id
        string name
        string employeeId
    }
    TEAM {
        ObjectId _id
        ObjectId tournamentId
        ObjectId[] players
    }
    MATCH {
        ObjectId _id
        ObjectId tournamentId
        ObjectId teamA
        ObjectId teamB
        string status
    }
    GAME {
        ObjectId _id
        ObjectId matchId
        number gameNumber
    }
    SCORE_EVENT {
        ObjectId _id
        ObjectId playerId
        ObjectId teamId
        string eventType
    }
```

## Collections

### Users

Stores system users and the role that future authorization will use. Passwords are stored only as `passwordHash`. The schema does not contain a plain-text password field.

| Field | Type | Rules |
|---|---|---|
| name | String | Required |
| email | String | Required, unique, lowercase |
| passwordHash | String | Required, excluded from queries by default |
| role | String | Required: `super_admin`, `tournament_admin`, `scorekeeper`, `viewer` |
| employeeId | String | Optional |
| profileImage | String | Optional |
| isActive | Boolean | Defaults to `true` |
| lastLoginAt | Date | Optional |
| authorizedTournamentIds | ObjectId[] | Optional tournament scope for `tournament_admin`. Empty means unrestricted until tournament assignment is implemented. |
| tokenVersion | Number | Defaults to `0`. Incremented when role or account status changes so existing access tokens stop working. |
| createdAt / updatedAt | Date | Automatic timestamps |

Passwords are hashed with `hashPassword()` before saving a user. Refresh tokens are stored in a separate collection as hashes only.

### Tournaments

Stores one tournament and its scoring rules. Teams and matches reference a tournament; players do not.

| Field | Type | Rules |
|---|---|---|
| name | String | Required |
| shortName | String | Optional |
| description | String | Optional |
| logo | String | Optional |
| startDate | Date | Required tournament date |
| endDate | Date | Optional, cannot be earlier than `startDate` when present |
| registrationStartDate | Date | Required by the tournament API |
| registrationEndDate | Date | Required by the tournament API, cannot be after `startDate` |
| venue | String | Required |
| organizer | String | Optional |
| bannerUrl | String | Optional image URL |
| status | String | `draft`, `upcoming`, `ongoing`, `completed`, `cancelled`. Legacy `registration` remains readable. |
| scoringConfig | Object | Defaults below |
| assignedAdminIds | ObjectId[] | Active `tournament_admin` users assigned to this tournament |
| createdBy | ObjectId | Required reference to User |
| createdAt / updatedAt | Date | Automatic timestamps |

Default `scoringConfig`:

| Setting | Default |
|---|---|
| bestOf | 3 |
| pointsPerGame | 15 |
| winByTwo | true |
| winBy | 2 |
| maximumPoints | 21 |
| scoringSystem | `rally_point` |

`maximumPoints` cannot be lower than `pointsPerGame`. Future tournaments can override the whole scoring configuration.

### Players

Stores a person independently of any tournament. Optional employee and contact fields stay optional.

| Field | Type | Rules |
|---|---|---|
| name | String | Required |
| employeeId | String | Optional, unique when present |
| department | String | Optional |
| designation | String | Optional |
| profileImage | String | Optional |
| phone | String | Optional |
| isActive | Boolean | Defaults to `true` |
| createdAt / updatedAt | Date | Automatic timestamps |

Search is prepared through `buildPlayerSearchFilter()` on name, employee ID, and department. Empty employee IDs are stored as missing values so they do not collide with the sparse unique index.

### Teams

A team is a registration inside one tournament and must contain exactly two different players.

| Field | Type | Rules |
|---|---|---|
| tournamentId | ObjectId | Required reference to Tournament |
| name | String | Required |
| shortName | String | Optional |
| players | ObjectId[2] | Required references to Player |
| registrationStatus | String | `registered`, `withdrawn`, `disqualified` |
| qualificationStatus | String | `pending`, `qualified`, `eliminated`, `withdrawn` |
| createdBy | ObjectId | Required reference to User |
| createdAt / updatedAt | Date | Automatic timestamps |

### Matches

A match is manually created. The system does not generate knockout brackets or advance winners automatically.

| Field | Type | Rules |
|---|---|---|
| tournamentId | ObjectId | Required reference to Tournament |
| matchNumber | Number | Required, unique within the tournament |
| roundName | String | Optional |
| matchType | String | Optional |
| courtId | String | Optional court identifier |
| teamA | ObjectId | Required reference to Team |
| teamB | ObjectId | Required reference to Team, different from `teamA` |
| status | String | `scheduled`, `live`, `completed`, `cancelled` |
| winnerTeamId | ObjectId | Optional reference to Team |
| scheduledAt | Date | Optional |
| startedAt | Date | Optional |
| completedAt | Date | Optional |
| assignedScorekeeperId | ObjectId | Optional reference to the scorekeeper assigned to this match |
| createdBy | ObjectId | Required reference to User |
| createdAt / updatedAt | Date | Automatic timestamps |

Multiple matches can be live at the same time on different courts. Completed and cancelled matches stay in the collection.

### Refresh tokens

Stores hashed refresh tokens for session rotation and reuse detection. Raw refresh tokens are never saved.

| Field | Type | Rules |
|---|---|---|
| userId | ObjectId | Required reference to User |
| tokenHash | String | Required, unique SHA-256 hash |
| familyId | String | Required token family used for reuse detection |
| expiresAt | Date | Required, TTL index removes expired documents |
| revokedAt | Date | Optional |
| replacedByHash | String | Optional hash of the rotated replacement token |
| createdByIp | String | Optional |
| userAgent | String | Optional |
| createdAt / updatedAt | Date | Automatic timestamps |

### Games

Each match contains one or more games. The highest allowed `gameNumber` is the tournament's `scoringConfig.bestOf`.

| Field | Type | Rules |
|---|---|---|
| matchId | ObjectId | Required reference to Match |
| gameNumber | Number | Required, unique within the match |
| teamAScore | Number | Defaults to 0, cannot be negative |
| teamBScore | Number | Defaults to 0, cannot be negative |
| winnerTeamId | ObjectId | Optional reference to Team |
| status | String | `pending`, `live`, `completed` |
| startedAt | Date | Optional until the game starts |
| completedAt | Date | Optional until the game finishes |
| createdAt / updatedAt | Date | Automatic timestamps |

Stored game scores are summaries. Future scoring must calculate them from active score events rather than treating them as a separately editable source of truth.

### Score events

Every rally, undo, and correction is an append-only record. Historical events are never deleted.

| Field | Type | Rules |
|---|---|---|
| tournamentId | ObjectId | Required reference to Tournament |
| matchId | ObjectId | Required reference to Match |
| gameId | ObjectId | Required reference to Game |
| teamId | ObjectId | Required reference to Team |
| playerId | ObjectId | Required reference to Player |
| pointNumber | Number | Required |
| eventType | String | `point`, `undo`, `correction` |
| action | String | `point_awarded`, `point_undone`, `point_corrected` |
| recordedBy | ObjectId | Required reference to User |
| recordedAt | Date | Defaults to the current time |
| correctionReason | String | Required for corrections |
| relatedEventId | ObjectId | Required for undo and correction; forbidden for a normal point |
| createdAt / updatedAt | Date | Automatic timestamps |

## Relationships

- A tournament has many teams, matches, and score events.
- A team belongs to one tournament and references exactly two players.
- A match belongs to one tournament and references two teams.
- A game belongs to one match.
- A score event references one tournament, match, game, team, player, and recording user.
- An undo or correction references the earlier score event it changes.

## Indexes

| Collection | Index | Purpose |
|---|---|---|
| User | unique `email` | One account per email |
| Player | unique sparse `employeeId` | Duplicate employee IDs are rejected only when an ID is supplied |
| Player | `name` | Name search |
| Tournament | `status` | Filter tournaments by lifecycle |
| Team | `tournamentId` | Teams for a tournament |
| Team | `players` | Teams containing a player |
| Team | unique partial `tournamentId + players` where `registrationStatus = registered` | A player can occupy only one registered team in a tournament |
| Match | unique `tournamentId + matchNumber` | One match number per tournament |
| Match | `tournamentId + status` | Tournament match boards |
| Match | `courtId + status` | Simultaneous matches by court |
| Game | unique `matchId + gameNumber` | One game number per match |
| ScoreEvent | `matchId + gameId + recordedAt` | Ordered game history |
| ScoreEvent | `playerId + tournamentId` | Individual player points |
| ScoreEvent | unique partial `relatedEventId` for `undo` and `correction` | A scoring event can be reversed only once |

## Validation layers

Mongoose enforces field types, enums, required values, date order, team size, and distinct match teams.

Cross-collection rules live in services because one schema cannot prove that related documents exist:

- `assertTeamRegistrationIntegrity()` checks that both players exist and that a registered player is not already on another registered team in the same tournament.
- `assertMatchIntegrity()` checks that both teams exist and belong to the match tournament.
- `assertGameIntegrity()` checks that the game number does not exceed `bestOf` and is not duplicated.
- `assertScoreEventIntegrity()` checks that the team is in the match, the team belongs to the match tournament, and the player belongs to that team.
- `assertReversalAgainstHistory()` rejects undo or correction of a missing, unrelated, inactive, or already reversed event.

A normal `point` event awards exactly one team point and one individual player point. A valid `correction` replaces the reversed event and awards one team point and one individual player point to the corrected player and team. An `undo` awards nothing.

## Player points and audit strategy

Individual player points are derived from score events. They are not stored as an independent editable total.

`deriveScoreboard()` replays events in `recordedAt` order:

- A `point` becomes active.
- An `undo` deactivates the referenced active scoring event and does not add a point.
- A `correction` deactivates the referenced active scoring event and becomes the replacement scoring record.
- Invalid, unrelated, or repeated reversals are ignored during replay so they cannot drive a score below the remaining valid events.

The original event remains in the collection. Future undo and correction APIs must insert new events instead of deleting or rewriting history. A point or correction cannot be reversed more than once.

## Team registration status

Only `registered` teams occupy a tournament roster. A player on a `withdrawn` or `disqualified` team may be registered on a new team in the same tournament. Service checks and the partial unique index both apply this rule.

Two concurrent registrations can still pass a read-then-write service check at the same time. The Team Registration implementation step must re-check roster uniqueness inside `withTransaction()` and rely on the unique index as the final guard. The unique index rejects the second write even if both requests passed the earlier service check.

## Manual qualification workflow

Tournament administrators create the next match manually and choose the qualified teams. The schema does not store bracket links, automatic advancement, or generated knockout rounds. `roundName` is only a label.

Qualification decisions are stored on the team as `qualificationStatus`. Every change is also written to the append-only `QualificationEvent` collection with the previous status, new status, optional reason, actor, and timestamp. Historical qualification records are never deleted.

| Field | Type | Rules |
|---|---|---|
| tournamentId | ObjectId | Required reference to Tournament |
| teamId | ObjectId | Required reference to Team |
| previousStatus | String | `pending`, `qualified`, `eliminated`, `withdrawn` |
| newStatus | String | `pending`, `qualified`, `eliminated`, `withdrawn` |
| action | String | `status_changed`, `status_restored` |
| reason | String | Optional, max 500 characters |
| changedBy | ObjectId | Required reference to User |
| changedAt | Date | Decision timestamp |

## Transactions

`withTransaction()` is available for future operations that must update several documents together, such as recording a point and updating the game summary, or registering a team after a roster uniqueness check.

MongoDB transactions require a replica set or a transaction-capable deployment such as MongoDB Atlas. A standalone local `mongod` process cannot run them. Do not assume a transaction succeeded on a standalone local server.

## Local MongoDB

Development can start with `MONGODB_URI` empty. The API then reports the database as disconnected.

To use a local database, install MongoDB Community Server and set:

```text
MONGODB_URI=mongodb://127.0.0.1:27017/badminton_tournament_dev
```

For transaction testing, run MongoDB as a single-node replica set, or use a local Atlas deployment. Do not point this project at a production database.
