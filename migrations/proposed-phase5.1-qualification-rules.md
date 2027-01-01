# Proposed Phase 5.1 schema change — for review only

Do not run this against production. Qualification results are calculated from existing league standings.

## Optional Tournament fields

- `qualificationRules`: `{ groupId, subGroupId, qualifyCount }`
- `qualificationTieResolutions`: `{ groupId, subGroupId, teamIds, reason, resolvedBy, resolvedAt }`
- `qualificationRevision`: serializes concurrent rule and tie writes

If these fields are missing, the current official defaults are used: Group A top 4, and top 2 from each configured Group B sub-group.

No approval collection is required. No existing tournament, team, or match document needs to be rewritten.
