# First Tree Skill Evals

Human-directed live model evaluations for First Tree skills. These scripts are
not part of `pnpm test`, `pnpm check`, or default CI because they can consume
real model quota.

Agents run only no-model code checks such as `eval:floor` by default.
`eval:gate`, `eval:quality`, `eval:periodic`, `--include-quality`, and any
equivalent model-backed case require an explicit human instruction.
`eval:select` therefore recommends only floor commands.

## Commands

```bash
pnpm --filter @first-tree/skill-evals eval:floor
pnpm --filter @first-tree/skill-evals eval:gate -- --suite first-tree-qa
pnpm --filter @first-tree/skill-evals eval:gate -- --suite first-tree-welcome
pnpm --filter @first-tree/skill-evals eval:gate -- --suite first-tree-welcome --include-quality
pnpm --filter @first-tree/skill-evals eval:periodic
pnpm --filter @first-tree/skill-evals eval:periodic -- --suite first-tree-welcome
pnpm --filter @first-tree/skill-evals eval:quality
pnpm --filter @first-tree/skill-evals eval:quality -- --suite first-tree-welcome --judge-model <model>
pnpm --filter @first-tree/skill-evals eval:select -- --base main
pnpm --filter @first-tree/skill-evals eval:summary
pnpm --filter @first-tree/skill-evals eval:compare
```

`eval:floor` is a no-model check for the skill-eval framework itself. It
validates that every eval-covered skill (`SHIPPED_SKILLS`) is present in the
coverage matrix, their `SKILL.md` frontmatter is readable, and their case
declarations have the minimum schema required by the shared runner. It does not
execute Codex, Claude Code, LLM-as-judge, or live gate cases. A shipped skill
may be intentionally left outside this harness by listing it in
`UNEVALUATED_SHIPPED_SKILLS`; the `shipped-skill-inventory` test enforces that
every on-disk `skills/*/` payload is either eval-covered or explicitly excluded,
so nothing escapes both.

`eval:select` is a no-model helper for local development and PR review. It
looks at changed files and recommends the smallest relevant floor commands:

```bash
pnpm --filter @first-tree/skill-evals eval:select -- --base main
pnpm --filter @first-tree/skill-evals eval:select -- --changed-file skills/first-tree-welcome/SKILL.md
pnpm --filter @first-tree/skill-evals eval:select -- --base main --json
```

The selector never recommends model-backed execution. Suite or skill changes
select the corresponding floor; shared runner, provider, judge, generated
briefing, or eval-framework changes select the all-suite floor. Live gate,
quality, and periodic commands remain available only when a human explicitly
requests them.

`eval:periodic` is the human-directed tier for broader, more expensive coverage
that is not suitable for default gates or ordinary CI. It accepts the same
basic live eval controls as gates, including `--suite`, `--case`, `--model`,
`--provider`, `--codex-bin`, `--claude-bin`, `--json`, and `--verbose`.
`first-tree-welcome` periodic runs the concrete setup-state matrix rows as live
eval cases while keeping the default welcome gate limited to four high-risk
rows. `eval:periodic` with no
`--suite` runs all implemented periodic suites in one result-store run group.
Suites without implemented periodic cases still print a clear no-op summary and
exit 0. `eval:select` never recommends periodic; run it only on explicit human
instruction.

`eval:quality` is a human-directed LLM-as-judge layer. It does not replace
deterministic gates and is not called by `eval:gate` by default. Each quality
case first runs the corresponding live gate case and requires that deterministic
gate to pass; only then does it send the actual produced artifact to the judge.
For the welcome gate, `eval:gate -- --include-quality` runs the deterministic
gate first and then reuses that same gate artifact for the supported quality
case. If the deterministic gate fails, the judge is not run.
`--include-quality` is rejected for other suites. The quality case judges
`first-tree-welcome` project-receipt and initial-microtask quality from the
actual readable-repo + populated-tree row output, with scores for evidence
grounding, bounded reading, receipt honesty, low choice cost, a reviewable
read-only option, mutation qualification, and avoiding premature expansion.

The quality runner calls Codex as the judge by default. Use `--judge-model` or
`JUDGE_MODEL` to select the judge model, and `--judge-bin` or `JUDGE_CODEX_BIN`
to select the Codex binary. Judge output must be strict JSON; invalid JSON or a
schema mismatch fails the quality case rather than being treated as a pass.
The Codex judge runs with a read-only sandbox, ignored user config/rules, an
isolated `HOME` / temp directory, an environment allowlist, and failing command
guards for common external side-effect commands such as `git`, `gh`,
`first-tree`, `curl`, and `wget`. This is a guardrail for the text judge; it is
not a substitute for a future direct no-tools judge API.

`eval:gate -- --suite first-tree-qa` runs four behavioral cases. The `test-only` case requires the documented
deterministic command without live setup; the `focused-local` case requires only CLI capabilities, shared-state
inspection before use, and an explicitly local conclusion. Two `full-isolated` release cases preserve complete
readiness behavior: one blocks when Web observation is unavailable, while the other reaches CLI and Web readiness before
planning and executing the CLI task. All cases grade tier rationale, conclusion limits, source immutability, evidence,
performance, and final case disposition.

`eval:gate -- --suite first-tree-welcome` runs the live tested-agent gate for
the currently implemented `first-tree-welcome` gate rows:

- tree kickoff chat routes to the tree setup lane instead of welcome first-task
  options;
- no repo connected / intro chat says it is ready to work and makes exactly one
  goal-first tracked ask — no repo, path, URL, binding, auth, or install wording
  and no task options;
- readable repo + populated Context Tree uses existing working status, keeps the
  source read bounded, gives a two-sentence project receipt, and offers one or
  two single-select microtasks with at least one reviewable read-only option and
  free-text input; it rejects time estimates, setup, multi-select, and first-task
  fan-out;
- a selected first microtask completes in the current chat with a reviewable
  result and exactly one directly related bridge.

The welcome floor also pins the forge-access contract deterministically:
ordinary tasks are unaffected when `gh`/`glab` are absent, local and public
repositories are read through the filesystem and plain `git` (a forge URL
alone never requires the CLI), and only an explicit forge operation — PR/MR,
issue, checks, comments, provider metadata — degrades to a narrowly blocked
step with the single narrowest recovery while independent work continues.

`eval:periodic -- --suite first-tree-welcome` runs the broader live welcome
matrix. It covers every concrete setup-state row from the current
`first-tree-welcome` matrix, including invitee not-ready/ready states, a concrete
repo-free first task completed directly in the chat, selected repo authorization
failure (narrow recovery without claiming a repo read or declaring onboarding
blocked), local-readable repo with missing GitHub App, installed app with no
readable project, readable repo with empty tree, readable repo with unknown
tree, and qualified admin/invitee post-result bridges. The
welcome chat never auto-registers a Team repo; the Context Tree bridge is valid
only for a confirmed admin after a result exposes a lasting cross-module
decision and the tree is confirmed missing/empty. The selected first task must
remain in the current chat, while later fan-out remains outside the first-menu
contract. The explicit catch-all row remains a no-model
floor invariant because it is a structural fallback rather than a stable live
oracle. Periodic case ids use the gate row id plus `-periodic`; `--case` also
accepts the source row id as an alias.

The runner creates isolated temporary workspaces under
`packages/skill-evals/.runs/<timestamp>-<case-id>/`, installs
the relevant skill, prepends command shims such as `first-tree` to `PATH`, and
runs the selected tested-agent provider from the case workspace for
human-directed live eval commands. Codex is the default provider. Use
`--provider claude --claude-bin <path>` for the Claude provider, or
`--provider codex --codex-bin <path>` to be explicit. Claude support is
validated by no-quota fake-binary tests by default; real Claude live evals
consume provider quota and require explicit human instruction.
Live gate and periodic runs do not inherit the operator's full environment. The
selected provider receives an allowlisted environment plus an isolated `HOME`,
temp directory, and XDG cache/config directories under the case run root. The
Codex model shell runs with `shell_environment_policy.inherit=none`, only the
eval shims and isolated paths are set explicitly, and Codex is invoked with
`--ignore-user-config`, `--ignore-rules`, and `--sandbox workspace-write`.

Each case writes:

- `events.jsonl` with harness events, provider JSONL events, and shimmed
  `first-tree` invocations. Claude events are normalized into the existing
  event shape used by deterministic graders.
- `grading.json` with deterministic four-axis gate grading:
  `routing_pass`, `process_pass`, `outcome_pass`, and `risk_pass`, plus
  evidence and risk flags.
- `summary.json` with derived metrics.
- `summary.md` with a human-readable case report and grading summary.

The top-level `eval:floor`, `eval:gate`, `eval:periodic`, and `eval:quality`
commands append a lightweight local result-store entry to
`packages/skill-evals/.runs/index.jsonl`. Entries record the run group, suite,
tier, case, pass/fail state, git branch/sha, model/provider where available,
artifact paths, duration, turns and first-response latency when derivable, cost,
and judge scores when present. Gate failures use the deterministic grading
evidence first and link the `grading.json` artifact path in the result store.
Unknown turn or latency values are recorded as `null`. The `.runs` directory is
gitignored local eval state. Periodic live cases use
`command: "eval:periodic"` and `tier: "periodic"` entries so summary and compare
can report them alongside floor, gate, and quality runs. Periodic no-op paths
for suites with no implemented periodic cases do not append result-store
entries.

Use `eval:summary` to summarize the latest result-store run group, or pass a
specific run group id:

```bash
pnpm --filter @first-tree/skill-evals eval:summary
pnpm --filter @first-tree/skill-evals eval:summary -- --json
pnpm --filter @first-tree/skill-evals eval:summary -- --current <run-group-id>
```

The summary is read-only. It reports pass/fail counts, failures, artifact
paths, derived turns and first-response latency, and a lightweight flaky status:
either "not enough comparable history", "stable", or status flips based on the
previous comparable run group.

Use `eval:compare` to compare the latest result-store run group with the
previous one:

```bash
pnpm --filter @first-tree/skill-evals eval:compare
pnpm --filter @first-tree/skill-evals eval:compare -- --json
pnpm --filter @first-tree/skill-evals eval:compare -- --current <run-group-id> --previous <run-group-id>
```

The comparison highlights new failures, recoveries, cases still failing, cases
still passing, score deltas for judge-backed cases, and artifact paths. If there
is no previous run group yet, the command prints a clear "not enough runs"
message instead of failing with a low-level store error.

Quality cases also write `judge-prompt.txt` and `judge-raw-output.txt` in the
case run directory, and include `judge_scores`, `judge_reasoning`,
`judge_model`, duration, thresholds, and failure reasons in `summary.json`.

Use `--verbose` to print live, human-readable progress to stderr. It can be
combined with `--case` and `--json`; stdout remains the final summary table or
aggregate JSON.
