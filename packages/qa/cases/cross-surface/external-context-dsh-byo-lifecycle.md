---
id: external-context-dsh-byo-lifecycle
description: Validate deepseek-harness BYO external Context persistent enable, current-session handoff, status, repair, and disable against a shared skills root.
areas: [cross-surface]
surfaces: [web, server, cli, deepseek-harness, context-tree]
---

# External Context deepseek-harness BYO Lifecycle

## Goal

Confirm that a deepseek-harness (dsh) user can enable First Tree Context with
`--scope global` or `directory`, adopt the current-session handoff in the same
session, and read `status`, `repair`, and `disable` results without depending
on a plugin-cache launcher or hook. Prove that only First Tree's three
projection Skills are materialized and verified; a user-owned Skill in the
same dsh skills root must remain byte-identical throughout the lifecycle.

Use this case for preview and release QA whenever the dsh BYO Context provider,
payload integrity contract, or installer path changes. Stable byte-level and
rollback assertions belong in product tests; this case validates the real
provider home, CLI artifact, Server/Team boundary, and same-session behavior.

## Preconditions

- Use an isolated disposable dsh home and a disposable staging Team with a
  uniquely identifiable Context Tree decision. Keep a user-owned, unrelated
  Skill in `$DSH_HOME/skills` with a known digest.
- Use the exact preview/release CLI artifact under test and a dsh version at
  or above the release minimum. Do not point `DSH_HOME` at an operator's real
  harness home.
- Keep Team data, receipts, credentials, and private Tree content redacted in
  all retained evidence.

## Operate And Observe

- Run `first-tree context enable --provider deepseek-harness --team ID --plan`
  and apply the exact generated global (or directory) command with `--yes`.
  Confirm setup completes with no ENOENT and no launcher/hook requirement.
- Inspect the returned schema-v3 handoff. In the same dsh session, run a Read
  task and then a Write task using the loader commands. Confirm each task
  invokes the loader anew and follows the exact release paths and digests it
  returns.
- With the user-owned Skill still present, run `context status` and a second
  identical `enable`. Both must report healthy/unchanged and the user Skill's
  digest must not change.
- Tamper one projected `SKILL.md`. Confirm `status` and `repair` fail closed
  with a payload mismatch, do not hash or delete the user Skill, and only
  restore the three Skills recorded by the First Tree dsh install manifest.
- Remove the Team grant with `context disable --provider deepseek-harness ...`.
  Confirm the projected Skills and install manifest are removed while the
  user-owned Skill remains byte-identical and in place.

## Expected Result

`PASS`: all five lifecycle steps complete through the real CLI and dsh home;
the same-session handoff works; First Tree files are byte-verified against the
release; the tamper path is rejected; and the user-owned Skill is untouched.

`FAIL`: persistent enable or repair reports ENOENT, verification hashes the
shared skills tree, tamper is accepted, or disable removes a user-owned Skill.

`BLOCKED`: dsh, a staging Team, or the exact preview/release artifact cannot
be prepared in the run cell.

`INCONCLUSIVE`: only mocks/product tests were observed, or the handoff was not
adopted in the same dsh session where enable ran.

## Evidence

Keep redacted enable/status/repair/disable envelopes, the exact handoff
schema-v3 output, before/after digests of all four Skills, the dsh home path,
and the tamper failure output. Record the CLI version, dsh version, Team id,
session id, timestamps, and task reset state.
