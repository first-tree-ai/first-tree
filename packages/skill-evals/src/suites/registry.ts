import type { SkillEvalSuiteDefinition } from "../core/coverage.js";
import { FIRST_TREE_QA_SUITE } from "./first-tree-qa/cases.js";
import { FIRST_TREE_WELCOME_SUITE } from "./first-tree-welcome/cases.js";

export const SKILL_EVAL_SUITES: readonly SkillEvalSuiteDefinition[] = [FIRST_TREE_QA_SUITE, FIRST_TREE_WELCOME_SUITE];
