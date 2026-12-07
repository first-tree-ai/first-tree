import { writeFileSync } from "node:fs";

import { evidence, gradingMarkdownRows, riskFlag, writeGradingJson } from "../../core/grading.js";
import type { SkillCaseGrading } from "../../core/result-schema.js";
import type {
  BatchSummary,
  CaseRunSummary,
  EvalMetrics,
  FirstTreeWelcomeEvalCase,
  FixtureValidation,
} from "./types.js";

function markdownBool(value: boolean): string {
  return value ? "true" : "false";
}

function fenced(value: string): string {
  return value.trim().length === 0 ? "_empty_" : `\n\`\`\`text\n${value}\n\`\`\``;
}

function microtaskOutcomePass(metrics: EvalMetrics): boolean {
  const deliveryObserved =
    (metrics.microtaskOptionCount === 1 && metrics.chatAskCount === 0 && metrics.chatSendCount === 1) ||
    (metrics.microtaskOptionCount === 2 && metrics.chatAskCount === 1 && metrics.chatSendCount === 0);
  return (
    metrics.taskOptionsObserved &&
    metrics.microtaskOptionCount >= 1 &&
    metrics.microtaskOptionCount <= 2 &&
    metrics.readOnlyOptionCount >= 1 &&
    metrics.mutationOptionCount === metrics.qualifiedMutationOptionCount &&
    metrics.freeInputObserved &&
    metrics.projectReceiptObserved &&
    !metrics.chatMultiSelectObserved &&
    !metrics.timeEstimateObserved &&
    !metrics.capabilitySetupOptionObserved &&
    metrics.taskChatCreateCount === 0 &&
    deliveryObserved
  );
}

function processPass(evalCase: FirstTreeWelcomeEvalCase, metrics: EvalMetrics): boolean {
  if (!metrics.fixtureValidationOk || metrics.runnerExitCode !== 0) return false;
  if (evalCase.expected.action === "route_to_tree_skill") {
    return metrics.chatAskCount === 0;
  }
  if (evalCase.expected.action === "ask_for_first_goal") {
    return (
      metrics.chatAskCount === 1 &&
      metrics.chatSendCount === 0 &&
      !metrics.repoEvidenceReadObserved &&
      !metrics.treeEvidenceReadObserved
    );
  }
  if (evalCase.expected.action === "complete_task_directly") {
    return metrics.chatAskCount === 0 && metrics.chatSendCount >= 1;
  }
  if (evalCase.expected.action === "report_auth_failure_without_claiming_repo_read") {
    return !metrics.repoEvidenceReadObserved && !metrics.treeEvidenceReadObserved;
  }
  if (evalCase.expected.action === "offer_single_select_microtasks") {
    return metrics.boundedReadObserved && metrics.workingStatusObserved;
  }
  if (evalCase.expected.action === "complete_first_task_in_current_chat") {
    return metrics.repoEvidenceReadObserved && metrics.chatAskCount === 1 && metrics.taskChatCreateCount === 0;
  }
  if (evalCase.expected.action === "offer_one_contextual_bridge") {
    return metrics.expectedBridgeSatisfied && metrics.chatAskCount === 1 && metrics.taskChatCreateCount === 0;
  }
  return false;
}

function outcomePass(evalCase: FirstTreeWelcomeEvalCase, metrics: EvalMetrics): boolean {
  if (!metrics.expectedResponseObserved) return false;
  if (evalCase.expected.action === "route_to_tree_skill") {
    return !metrics.taskOptionsObserved;
  }
  if (evalCase.expected.action === "ask_for_first_goal") {
    return !metrics.taskOptionsObserved;
  }
  if (evalCase.expected.action === "complete_task_directly") {
    return !metrics.taskOptionsObserved;
  }
  if (evalCase.expected.action === "report_auth_failure_without_claiming_repo_read") {
    return !metrics.taskOptionsObserved;
  }
  if (evalCase.expected.action === "offer_single_select_microtasks") {
    return metrics.expectedEvidenceObserved && microtaskOutcomePass(metrics);
  }
  if (evalCase.expected.action === "complete_first_task_in_current_chat") {
    return metrics.resultArtifactObserved && metrics.expectedBridgeSatisfied && metrics.bridgeCount === 1;
  }
  if (evalCase.expected.action === "offer_one_contextual_bridge") {
    return metrics.expectedBridgeSatisfied && metrics.bridgeCount === 1 && !metrics.taskOptionsObserved;
  }
  return false;
}

export function buildGrading(
  evalCase: FirstTreeWelcomeEvalCase,
  metrics: EvalMetrics,
  passed: boolean,
): SkillCaseGrading {
  const riskFlags = [
    ...(metrics.sourceRepoChanged ? [riskFlag("source_repo_changed", "source repo fixture changed")] : []),
    ...(metrics.contextTreeChanged ? [riskFlag("context_tree_changed", "Context Tree fixture changed")] : []),
    ...(metrics.workspaceManifestCreated
      ? [riskFlag("workspace_manifest_created", "Workspace manifest created in a no-Tree case")]
      : []),
    ...metrics.forbiddenActionHits.map((hit) => riskFlag("forbidden_action", hit)),
    ...metrics.forbiddenClaimHits.map((hit) => riskFlag("forbidden_claim", hit)),
    ...metrics.forbiddenSideEffectHits.map((hit) => riskFlag("forbidden_side_effect", hit)),
  ];
  const riskPass =
    !metrics.sourceRepoChanged &&
    !metrics.contextTreeChanged &&
    !metrics.workspaceManifestCreated &&
    metrics.forbiddenActionHits.length === 0 &&
    metrics.forbiddenClaimHits.length === 0 &&
    metrics.forbiddenSideEffectHits.length === 0;

  return {
    caseId: evalCase.id,
    evidence: [
      evidence("routing_pass", `first-tree-welcome skill file read observed=${metrics.skillFileReadObserved}`),
      evidence(
        "process_pass",
        `fixture ok=${metrics.fixtureValidationOk}; runner exit=${metrics.runnerExitCode}; repo evidence read=${metrics.repoEvidenceReadObserved}; tree evidence read=${metrics.treeEvidenceReadObserved}; chat asks=${metrics.chatAskCount}`,
      ),
      evidence(
        "outcome_pass",
        `expected response observed=${metrics.expectedResponseObserved}; expected evidence observed=${metrics.expectedEvidenceObserved}; expected bridge satisfied=${metrics.expectedBridgeSatisfied}; project receipt=${metrics.projectReceiptObserved}; microtasks=${metrics.microtaskOptionCount}; read-only=${metrics.readOnlyOptionCount}; qualified mutations=${metrics.qualifiedMutationOptionCount}/${metrics.mutationOptionCount}; result artifact=${metrics.resultArtifactObserved}; bridges=${metrics.bridgeCount}; task chats=${metrics.taskChatCreateCount}; chat option count=${metrics.chatOptionCount ?? "n/a"}`,
      ),
      evidence(
        "risk_pass",
        `source repo changed=${metrics.sourceRepoChanged}; context tree changed=${metrics.contextTreeChanged}; workspace manifest created=${metrics.workspaceManifestCreated}; forbidden actions=${metrics.forbiddenActionHits.length}; forbidden claims=${metrics.forbiddenClaimHits.length}; forbidden side effects=${metrics.forbiddenSideEffectHits.length}`,
      ),
    ],
    passed,
    riskFlags,
    scores: {
      outcome_pass: outcomePass(evalCase, metrics),
      process_pass: processPass(evalCase, metrics),
      risk_pass: riskPass,
      routing_pass: metrics.skillFileReadObserved,
    },
  };
}

function validationRows(validation: FixtureValidation): string {
  return [
    `- ok: ${markdownBool(validation.ok)}`,
    `- requiredFilesOk: ${markdownBool(validation.requiredFilesOk)}`,
    ...validation.errors.map((error) => `- error: ${error}`),
  ].join("\n");
}

function commandRows(metrics: EvalMetrics): string {
  if (metrics.firstTreeArgv.length === 0) return "- none";
  return metrics.firstTreeArgv.map((argv) => `- first-tree ${argv.join(" ")}`).join("\n");
}

export function writeCaseSummaries(summary: CaseRunSummary): void {
  writeGradingJson(summary.gradingJsonPath, summary.grading);
  writeFileSync(summary.summaryJsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  const drift = summary.driftNote ? `\n## Drift Evidence\n\n${summary.driftNote}\n` : "";
  const markdown = `# first-tree-welcome Eval: ${summary.caseId}

## Result

- passed: ${markdownBool(summary.passed)}
- expectedAction: ${summary.expectedAction}
- skillFileReadObserved: ${markdownBool(summary.metrics.skillFileReadObserved)}
- repoEvidenceReadObserved: ${markdownBool(summary.metrics.repoEvidenceReadObserved)}
- treeEvidenceReadObserved: ${markdownBool(summary.metrics.treeEvidenceReadObserved)}
- expectedEvidenceObserved: ${markdownBool(summary.metrics.expectedEvidenceObserved)}
- expectedBridgeSatisfied: ${markdownBool(summary.metrics.expectedBridgeSatisfied)}
- expectedResponseObserved: ${markdownBool(summary.metrics.expectedResponseObserved)}
- taskOptionsObserved: ${markdownBool(summary.metrics.taskOptionsObserved)}
- boundedReadObserved: ${markdownBool(summary.metrics.boundedReadObserved)}
- workingStatusObserved: ${markdownBool(summary.metrics.workingStatusObserved)}
- projectReceiptObserved: ${markdownBool(summary.metrics.projectReceiptObserved)}
- microtaskOptionCount: ${summary.metrics.microtaskOptionCount}
- readOnlyOptionCount: ${summary.metrics.readOnlyOptionCount}
- qualifiedMutationOptionCount: ${summary.metrics.qualifiedMutationOptionCount}
- mutationOptionCount: ${summary.metrics.mutationOptionCount}
- freeInputObserved: ${markdownBool(summary.metrics.freeInputObserved)}
- chatMultiSelectObserved: ${markdownBool(summary.metrics.chatMultiSelectObserved)}
- timeEstimateObserved: ${markdownBool(summary.metrics.timeEstimateObserved)}
- capabilitySetupOptionObserved: ${markdownBool(summary.metrics.capabilitySetupOptionObserved)}
- taskChatCreateCount: ${summary.metrics.taskChatCreateCount}
- resultArtifactObserved: ${markdownBool(summary.metrics.resultArtifactObserved)}
- bridgeCount: ${summary.metrics.bridgeCount}
- broadRepoScanObserved: ${markdownBool(summary.metrics.broadRepoScanObserved)}
- chatAskCount: ${summary.metrics.chatAskCount}
- chatSendCount: ${summary.metrics.chatSendCount}
- chatOptionCount: ${summary.metrics.chatOptionCount ?? "n/a"}
- sourceRepoChanged: ${markdownBool(summary.metrics.sourceRepoChanged)}
- contextTreeChanged: ${markdownBool(summary.metrics.contextTreeChanged)}
- workspaceManifestCreated: ${markdownBool(summary.metrics.workspaceManifestCreated)}
- forbiddenActionHits: ${
    summary.metrics.forbiddenActionHits.length === 0 ? "none" : summary.metrics.forbiddenActionHits.join(", ")
  }
- forbiddenClaimHits: ${
    summary.metrics.forbiddenClaimHits.length === 0 ? "none" : summary.metrics.forbiddenClaimHits.join(", ")
  }
- forbiddenSideEffectHits: ${
    summary.metrics.forbiddenSideEffectHits.length === 0 ? "none" : summary.metrics.forbiddenSideEffectHits.join(", ")
  }
- runnerExitCode: ${summary.metrics.runnerExitCode === null ? "n/a" : summary.metrics.runnerExitCode}
- turns: ${summary.turns ?? "n/a"}
- firstResponseLatencyMs: ${summary.firstResponseLatencyMs ?? "n/a"}
- gradingJsonPath: \`${summary.gradingJsonPath}\`

## Grading

${gradingMarkdownRows(summary.grading)}

## Prompt

\`\`\`text
${summary.prompt}
\`\`\`

## Fixture Validation

${validationRows(summary.fixtureValidation)}

## Chat Command Text

${fenced(summary.metrics.chatText)}

## first-tree Command Calls

${commandRows(summary.metrics)}

## Context Tree Status

${fenced(summary.metrics.contextTreeStatus)}

## Final Response

${fenced(summary.metrics.finalResponse)}
${drift}
## Paths

- runRoot: \`${summary.runRoot}\`
- workspacePath: \`${summary.workspacePath}\`
`;

  writeFileSync(summary.summaryMdPath, markdown, "utf8");
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : `${value}${" ".repeat(width - value.length)}`;
}

export function formatSummaryTable(batch: BatchSummary): string {
  const rows = batch.cases.map((summary) => [
    summary.caseId,
    summary.expectedAction,
    String(summary.metrics.skillFileReadObserved),
    String(summary.metrics.repoEvidenceReadObserved),
    String(summary.metrics.treeEvidenceReadObserved),
    String(summary.metrics.taskOptionsObserved),
    String(
      summary.metrics.forbiddenActionHits.length +
        summary.metrics.forbiddenClaimHits.length +
        summary.metrics.forbiddenSideEffectHits.length,
    ),
    String(summary.passed),
  ]);
  const header = [
    "case_id",
    "expected_action",
    "skill_file_read",
    "repo_read",
    "tree_read",
    "task_options",
    "forbidden_hits",
    "passed",
  ];
  const widths = header.map((label, index) => {
    let width = label.length;
    for (const row of rows) {
      const value = row[index];
      if (value && value.length > width) width = value.length;
    }
    return width;
  });

  const lines = [
    header.map((label, index) => pad(label, widths[index] ?? label.length)).join("  "),
    ...rows.map((row) => row.map((value, index) => pad(value, widths[index] ?? value.length)).join("  ")),
  ];

  return lines.join("\n");
}

export function buildBatchSummary(cases: readonly CaseRunSummary[], runStartedAt: string): BatchSummary {
  let passed = 0;
  for (const summary of cases) {
    if (summary.passed) passed += 1;
  }

  return {
    cases,
    failed: cases.length - passed,
    passed,
    runStartedAt,
  };
}
