function publicTeam(team) {
  if (!team) {
    return null
  }

  return {
    id: team.id || null,
    name: team.name || '',
    pairName: team.pairName || '',
    officialTeamId: team.officialTeamId || null,
    players: (team.players || []).map((player) => ({
      id: player.id,
      name: player.name || '',
      department: player.department || '',
      profileImage: player.profileImage || '',
      isActive: player.isActive !== false,
    })),
    leaderPlayerId: team.leaderPlayerId || null,
  }
}

export function toPublicResultItem(match) {
  if (!match) {
    return null
  }

  return {
    id: match.id,
    tournamentId: match.tournamentId,
    tournamentName: match.tournamentName || '',
    matchNumber: match.matchNumber,
    matchCode: match.matchCode,
    competition: match.competition || '',
    competitionLabel: match.competitionLabel || '',
    roundName: match.roundName || '',
    groupId: match.groupId || null,
    groupName: match.groupName || '',
    subGroupId: match.subGroupId || null,
    subGroupName: match.subGroupName || '',
    teamA: publicTeam(match.teamA),
    teamB: publicTeam(match.teamB),
    teamAPlaceholder: match.teamAPlaceholder || '',
    teamBPlaceholder: match.teamBPlaceholder || '',
    status: match.status,
    matchDate: match.matchDate || '',
    startTime: match.startTime || '',
    court: match.court
      ? {
          id: match.court.id,
          name: match.court.name || '',
          code: match.court.code || '',
        }
      : null,
    winnerTeamId: match.winnerTeamId || null,
    sets: match.sets || [],
    teamATournamentPoints: match.teamATournamentPoints,
    teamBTournamentPoints: match.teamBTournamentPoints,
    tournamentPointsFinal: Boolean(match.tournamentPointsFinal),
    tournamentPointsStatus: match.tournamentPointsStatus || '',
    tournamentPointsLabel: match.tournamentPointsLabel || null,
  }
}

export function toPublicDashboardSummary(summary = {}) {
  return {
    ...summary,
    permissions: {
      canManage: false,
      canScore: false,
    },
  }
}

export function toPublicGroups(result = {}) {
  return {
    groups: (result.groups || []).map((group) => ({
      id: group.id,
      name: group.name,
      hasSubGroups: Boolean(group.hasSubGroups),
      teamCount: group.teamCount || 0,
      subGroups: (group.subGroups || []).map((subGroup) => ({
        id: subGroup.id,
        name: subGroup.name,
        teamCount: subGroup.teamCount || 0,
      })),
    })),
    ungroupedTeamCount: result.ungroupedTeamCount || 0,
  }
}

function publicStandingRow(row = {}) {
  return {
    teamId: row.teamId || null,
    teamName: row.teamName || '',
    pairName: row.pairName || '',
    officialTeamId: row.officialTeamId || null,
    matchesPlayed: row.matchesPlayed || 0,
    matchesWon: row.matchesWon || 0,
    matchesLost: row.matchesLost || 0,
    tournamentPoints: row.tournamentPoints ?? 0,
    setsPlayed: row.setsPlayed || 0,
    setsWon: row.setsWon || 0,
    setsLost: row.setsLost || 0,
    totalPointsScored: row.totalPointsScored || 0,
    totalPointsConceded: row.totalPointsConceded || 0,
    totalScore: row.totalScore || 0,
    extra: row.extra ?? 0,
    position: row.position ?? null,
    rankingTied: Boolean(row.rankingTied),
    requiresAdminReview: Boolean(row.requiresAdminReview),
  }
}

function publicReviewTeam(team = {}) {
  return {
    teamId: team.teamId || null,
    pairName: team.pairName || '',
    officialTeamId: team.officialTeamId || null,
    groupId: team.groupId || null,
    subGroupId: team.subGroupId || null,
  }
}

export function toPublicStandings(result = {}) {
  return {
    tournament: result.tournament
      ? {
          id: result.tournament.id,
          name: result.tournament.name || '',
          status: result.tournament.status || '',
        }
      : null,
    standings: (result.standings || []).map(publicStandingRow),
    leagueTables: (result.leagueTables || []).map((table) => ({
      key: table.key,
      title: table.title || '',
      prefix: table.prefix || '',
      groupId: table.groupId || null,
      subGroupId: table.subGroupId || null,
      configured: Boolean(table.configured),
      standings: (table.standings || []).map(publicStandingRow),
    })),
    leagueReview: result.leagueReview
      ? {
          ungroupedTeams: (result.leagueReview.ungroupedTeams || []).map(publicReviewTeam),
          conflictingTeams: (result.leagueReview.conflictingTeams || []).map(publicReviewTeam),
          teamsMissingOfficialId: (result.leagueReview.teamsMissingOfficialId || []).map(publicReviewTeam),
          unrecognizedGroups: (result.leagueReview.unrecognizedGroups || []).map((group) => ({
            id: group.id,
            name: group.name || '',
          })),
          duplicateOfficialTeamIds: result.leagueReview.duplicateOfficialTeamIds || [],
          unlinkedLeagueMatches: result.leagueReview.unlinkedLeagueMatches || 0,
          unlinkedLeagueMatchDetails: (result.leagueReview.unlinkedLeagueMatchDetails || []).map((match) => ({
            matchId: match.matchId,
            matchNumber: match.matchNumber || '',
            status: match.status || '',
            stage: match.stage || '',
            reason: match.reason || '',
          })),
        }
      : null,
    leagueSetup: result.leagueSetup
      ? {
          groupCount: result.leagueSetup.groupCount || 0,
          groupB: result.leagueSetup.groupB
            ? {
                id: result.leagueSetup.groupB.id,
                name: result.leagueSetup.groupB.name || '',
                subGroupCount: result.leagueSetup.groupB.subGroupCount || 0,
              }
            : null,
        }
      : null,
  }
}
