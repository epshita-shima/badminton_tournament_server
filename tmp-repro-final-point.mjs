import 'dotenv/config'
import mongoose from 'mongoose'
import { User } from './src/models/User.js'
import { Player } from './src/models/Player.js'
import { Team } from './src/models/Team.js'
import { Tournament } from './src/models/Tournament.js'
import { Court } from './src/models/Court.js'
import { Match } from './src/models/Match.js'
import { Game } from './src/models/Game.js'
import { ScoreEvent } from './src/models/ScoreEvent.js'

const stamp = Date.now()
const created = {
  tournamentId: null,
  playerIds: [],
  teamIds: [],
  courtId: null,
  matchId: null,
}

async function request(path, { method = 'GET', body, token } = {}) {
  const started = Date.now()
  const response = await fetch(`http://localhost:5001/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const payload = await response.json().catch(() => ({}))
  return { status: response.status, payload, ms: Date.now() - started }
}

async function cleanup() {
  if (created.matchId) {
    await ScoreEvent.deleteMany({ matchId: created.matchId })
    await Game.deleteMany({ matchId: created.matchId })
    await Match.deleteOne({ _id: created.matchId })
  }
  if (created.teamIds.length) await Team.deleteMany({ _id: { $in: created.teamIds } })
  if (created.playerIds.length) await Player.deleteMany({ _id: { $in: created.playerIds } })
  if (created.courtId) await Court.deleteOne({ _id: created.courtId })
  if (created.tournamentId) await Tournament.deleteOne({ _id: created.tournamentId })
}

await mongoose.connect(process.env.MONGODB_URI)

try {
  const admin = await User.findOne({ email: process.env.SUPER_ADMIN_EMAIL, role: 'super_admin' })
  if (!admin) throw new Error('Super admin was not found.')

  const login = await request('/v1/auth/login', {
    method: 'POST',
    body: { email: process.env.SUPER_ADMIN_EMAIL, password: process.env.SUPER_ADMIN_PASSWORD },
  })
  if (login.status !== 200) {
    throw new Error(`Login failed: ${login.status} ${login.payload.message || ''}`)
  }
  const token = login.payload.accessToken

  const tournament = await Tournament.create({
    name: `Scoring Repro ${stamp}`,
    startDate: new Date('2027-01-02'),
    venue: 'Temp Hall',
    status: 'ongoing',
    createdBy: admin._id,
  })
  created.tournamentId = tournament._id

  const players = await Player.create([
    { name: `Repro A1 ${stamp}`, employeeId: `RP-A1-${stamp}` },
    { name: `Repro A2 ${stamp}`, employeeId: `RP-A2-${stamp}` },
    { name: `Repro B1 ${stamp}`, employeeId: `RP-B1-${stamp}` },
    { name: `Repro B2 ${stamp}`, employeeId: `RP-B2-${stamp}` },
  ])
  created.playerIds = players.map((player) => player._id)

  const teamA = await Team.create({
    tournamentId: tournament._id,
    name: `Repro Team A ${stamp}`,
    players: [players[0]._id, players[1]._id],
    leaderPlayerId: players[0]._id,
    createdBy: admin._id,
    registrationStatus: 'registered',
  })
  const teamB = await Team.create({
    tournamentId: tournament._id,
    name: `Repro Team B ${stamp}`,
    players: [players[2]._id, players[3]._id],
    leaderPlayerId: players[2]._id,
    createdBy: admin._id,
    registrationStatus: 'registered',
  })
  created.teamIds = [teamA._id, teamB._id]

  const court = await Court.create({
    name: `Repro Court ${stamp}`,
    code: `RP${String(stamp).slice(-6)}`,
    createdBy: admin._id,
  })
  created.courtId = court._id

  const match = await Match.create({
    tournamentId: tournament._id,
    matchNumber: `RP${String(stamp).slice(-6)}`,
    teamA: teamA._id,
    teamB: teamB._id,
    courtId: court._id,
    createdBy: admin._id,
    status: 'ready',
  })
  created.matchId = match._id

  const started = await request(`/v1/matches/${match._id}/scoring/start`, { method: 'POST', token })
  const results = [{ step: 'start', status: started.status, message: started.payload.message || null, ms: started.ms }]

  for (let i = 1; i <= 14; i += 1) {
    const point = await request(`/v1/matches/${match._id}/scoring/points`, {
      method: 'POST',
      token,
      body: {
        teamId: String(teamA._id),
        playerId: String(players[0]._id),
        clientEventId: `repro-${stamp}-${i}`,
      },
    })
    results.push({
      step: `point-${i}`,
      status: point.status,
      message: point.payload.message || null,
      score: point.payload.scoreboard
        ? `${point.payload.scoreboard.teamA.currentScore}-${point.payload.scoreboard.teamB.currentScore}`
        : null,
      ms: point.ms,
    })
    if (point.status !== 200) break
  }

  const setPoint = await request(`/v1/matches/${match._id}/scoring/points`, {
    method: 'POST',
    token,
    body: {
      teamId: String(teamA._id),
      playerId: String(players[0]._id),
      clientEventId: `repro-${stamp}-15`,
    },
  })
  results.push({
    step: 'set-point-15',
    status: setPoint.status,
    message: setPoint.payload.message || null,
    score: setPoint.payload.scoreboard
      ? `${setPoint.payload.scoreboard.teamA.currentScore}-${setPoint.payload.scoreboard.teamB.currentScore}`
      : null,
    setStatus: setPoint.payload.scoreboard?.currentGame?.status || null,
    matchStatus: setPoint.payload.scoreboard?.match?.status || null,
    ms: setPoint.ms,
  })

  if (setPoint.status === 200 && setPoint.payload.scoreboard?.permissions?.canStartNextGame) {
    const next = await request(`/v1/matches/${match._id}/scoring/next-game`, { method: 'POST', token })
    results.push({ step: 'next-game', status: next.status, message: next.payload.message || null, ms: next.ms })
    for (let i = 1; i <= 15; i += 1) {
      const point = await request(`/v1/matches/${match._id}/scoring/points`, {
        method: 'POST',
        token,
        body: {
          teamId: String(teamA._id),
          playerId: String(players[0]._id),
          clientEventId: `repro-${stamp}-s2-${i}`,
        },
      })
      results.push({
        step: `set2-point-${i}`,
        status: point.status,
        message: point.payload.message || null,
        matchStatus: point.payload.scoreboard?.match?.status || null,
        winner: point.payload.scoreboard?.match?.winnerTeamId || null,
        ms: point.ms,
      })
      if (point.status !== 200) break
    }
  }

  const failed = results.filter((row) => row.status !== 200)
  console.log(JSON.stringify({ failedCount: failed.length, failed, last: results.at(-1), sample: results.slice(0, 3) }, null, 2))
} catch (error) {
  console.log(JSON.stringify({ error: error.message }, null, 2))
} finally {
  await cleanup()
  await mongoose.disconnect()
}
