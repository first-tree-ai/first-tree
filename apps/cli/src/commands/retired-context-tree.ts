import type { Command } from "commander";
import { fail } from "../cli/output.js";

/**
 * `tree` and `context` were First Tree's built-in Context Tree commands. The
 * `@first-tree-ai/context-tree` package replaced them. The names stay
 * registered (hidden) only so a script or habit that still calls them gets a
 * pointer to the replacement instead of a bare "unknown command".
 */
export const RETIRED_CONTEXT_TREE_MESSAGE =
  "First Tree's built-in Context Tree commands were removed. Agents use the `context-tree-*` Skills " +
  "and the `context-tree` CLI from @first-tree-ai/context-tree. To convert a tree created by an earlier " +
  "First Tree release, ask an Agent to run the `context-tree-migrate` Skill.";

export function registerRetiredContextTreeCommands(program: Command): void {
  for (const name of ["tree", "context"]) {
    program
      .command(name, { hidden: true })
      .description("Removed; use the context-tree CLI")
      .allowUnknownOption(true)
      .allowExcessArguments(true)
      .helpOption(false)
      .argument("[args...]")
      .action(() => {
        fail("COMMAND_REMOVED", `\`${name}\`: ${RETIRED_CONTEXT_TREE_MESSAGE}`);
      });
  }
}
