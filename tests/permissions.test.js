import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import mongoose from 'mongoose'
import { USER_ROLES } from '../src/constants/roles.js'
import {
  canAccessMatch,
  canAssignRole,
  canManageUsers,
  canWriteApplicationData,
} from '../src/services/permissionService.js'

const tournamentId = new mongoose.Types.ObjectId()
const otherTournamentId = new mongoose.Types.ObjectId()
const scorekeeperId = new mongoose.Types.ObjectId()
const otherScorekeeperId = new mongoose.Types.ObjectId()

describe('role permissions', () => {
  test('only administrators can manage users', () => {
    assert.equal(canManageUsers({ role: USER_ROLES.SUPER_ADMIN }), true)
    assert.equal(canManageUsers({ role: USER_ROLES.TOURNAMENT_ADMIN }), true)
    assert.equal(canManageUsers({ role: USER_ROLES.SCOREKEEPER }), false)
    assert.equal(canManageUsers({ role: USER_ROLES.VIEWER }), false)
  })

  test('tournament admins cannot create or promote a super admin', () => {
    const actor = { role: USER_ROLES.TOURNAMENT_ADMIN }
    assert.equal(canAssignRole(actor, USER_ROLES.VIEWER), true)
    assert.equal(canAssignRole(actor, USER_ROLES.SUPER_ADMIN), false)
    assert.equal(canAssignRole(actor, USER_ROLES.TOURNAMENT_ADMIN, USER_ROLES.SUPER_ADMIN), false)
  })

  test('viewers cannot write application data', () => {
    assert.equal(canWriteApplicationData({ role: USER_ROLES.VIEWER, isActive: true }), false)
    assert.equal(canWriteApplicationData({ role: USER_ROLES.SCOREKEEPER, isActive: true }), true)
  })

  test('scorekeepers can score only matches assigned to them', () => {
    const scorekeeper = { _id: scorekeeperId, role: USER_ROLES.SCOREKEEPER, isActive: true }
    const assignedMatch = { tournamentId, assignedScorekeeperId: scorekeeperId }
    const unassignedMatch = { tournamentId, assignedScorekeeperId: otherScorekeeperId }

    assert.equal(canAccessMatch(scorekeeper, assignedMatch, { write: true }), true)
    assert.equal(canAccessMatch(scorekeeper, unassignedMatch, { write: true }), false)
    assert.equal(canAccessMatch(scorekeeper, unassignedMatch, { write: false }), true)
    assert.equal(canAccessMatch({ role: USER_ROLES.VIEWER, isActive: true }, unassignedMatch, { write: true }), false)
  })

  test('tournament admins are limited to authorized tournaments when a list is set', () => {
    const admin = {
      role: USER_ROLES.TOURNAMENT_ADMIN,
      isActive: true,
      authorizedTournamentIds: [tournamentId],
    }

    assert.equal(canAccessMatch(admin, { tournamentId }, { write: true }), true)
    assert.equal(canAccessMatch(admin, { tournamentId: otherTournamentId }, { write: true }), false)
  })
})
