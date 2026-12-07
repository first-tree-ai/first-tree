/**
 * Files written into a freshly provisioned Team Context Tree repository by the
 * one-click bootstrap. They follow the @first-tree-ai/context-tree format, so
 * `context-tree verify` accepts the repository as created.
 */

export const CONTEXT_TREE_ROOT_NODE_PATH = "NODE.md";
export const CONTEXT_TREE_VALIDATE_WORKFLOW_PATH = ".github/workflows/validate-tree.yml";

export const CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT = `name: Validate Context Tree

on:
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Validate Context Tree
        run: npx -y @first-tree-ai/context-tree verify --tree-path .
`;

export function contextTreeRootNode(teamName: string): string {
  const title = `${teamName} Context Tree`;
  const description = `Shared context, decisions, ownership, and operating knowledge for ${teamName}.`;
  // Root node in the @first-tree-ai/context-tree format: `schemaVersion: 1`,
  // a required `title`, and a nonempty body. Owners are optional there.
  return `---
schemaVersion: 1
title: ${yamlDoubleQuote(title)}
description: ${yamlDoubleQuote(description)}
---

# ${title}

${description}

Ask an Agent connected to this tree to use the \`context-tree-write\` Skill to record decisions here, and \`context-tree-read\` to look them up.
`;
}

function yamlDoubleQuote(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, " ").trim());
}
