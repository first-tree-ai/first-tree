import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderCommandRunner } from "../core/context-integration/provider-driver.js";
import { OpenCodeContextIntegrationDriver } from "../core/context-integration/providers/opencode.js";

/**
 * Regressions for the two OpenCode install-lifecycle blockers in PR #2465.
 *
 * OpenCode 1.18.7 loads the SINGULAR `plugin` field
 * (packages/opencode/src/config/config.ts, resolveLoadedPlugins), so a merge
 * that writes `plugins` registers nothing while the probe still reports an
 * install. The merge must also stay additive and reversible: every key this
 * driver did not author survives, an unparseable file is left byte-identical,
 * and uninstall removes only what the install recorded as its own.
 */

const SKILLS = ["first-tree", "first-tree-read", "first-tree-write"] as const;
const PLUGIN_NAME = "first-tree-context";
const MARKETPLACE_NAME = "first-tree-dev";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryRoots.push(dir);
  return dir;
}

function buildMarketplace(): string {
  const root = temporaryDir("first-tree-opencode-marketplace-");
  for (const skill of SKILLS) {
    const dir = join(root, "plugins", PLUGIN_NAME, "skills", skill);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${skill}\ndescription: ${skill} loader\n---\n`, "utf8");
  }
  return root;
}

function versionRunner(version = "1.18.9"): ProviderCommandRunner {
  return (_executable, args) =>
    args[0] === "--version" ? { stdout: `opencode ${version}\n`, stderr: "" } : { stdout: "{}\n", stderr: "" };
}

function driverFor(configDir: string, version = "1.18.9"): OpenCodeContextIntegrationDriver {
  return new OpenCodeContextIntegrationDriver(versionRunner(version), { configDir });
}

function configPathOf(configDir: string): string {
  return join(configDir, "opencode.json");
}

function writeConfig(configDir: string, value: unknown): void {
  writeFileSync(configPathOf(configDir), JSON.stringify(value, null, 2), "utf8");
}

function readConfig(configDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(configPathOf(configDir), "utf8")) as Record<string, unknown>;
}

function pluginList(configDir: string): unknown[] {
  const value = readConfig(configDir).plugin;
  return Array.isArray(value) ? value : [];
}

function installInto(configDir: string, marketplaceRoot: string): void {
  driverFor(configDir).install({
    marketplaceRoot,
    marketplaceName: MARKETPLACE_NAME,
    pluginName: PLUGIN_NAME,
  });
}

function uninstallFrom(configDir: string): void {
  driverFor(configDir).uninstall({ marketplaceName: MARKETPLACE_NAME, pluginName: PLUGIN_NAME });
}

describe("OpenCode install lifecycle", () => {
  it("registers the plugin in the singular field OpenCode 1.18.7 loads and keeps existing settings", () => {
    const configDir = temporaryDir("first-tree-opencode-singular-");
    const marketplaceRoot = buildMarketplace();
    writeConfig(configDir, {
      model: "anthropic/claude-sonnet-4",
      instructions: ["AGENTS.md"],
      plugin: ["existing-plugin-a"],
    });

    installInto(configDir, marketplaceRoot);

    const config = readConfig(configDir);
    const expectedSpec = join(marketplaceRoot, "plugins", PLUGIN_NAME);
    expect(pluginList(configDir)).toContain(expectedSpec);
    // `plugins` is not a field OpenCode reads; writing it is the bug.
    expect(config.plugins).toBeUndefined();
    expect(config.model).toBe("anthropic/claude-sonnet-4");
    expect(config.instructions).toEqual(["AGENTS.md"]);
    expect(pluginList(configDir)).toContain("existing-plugin-a");
  });

  it("refuses to write when the existing config does not parse", () => {
    const configDir = temporaryDir("first-tree-opencode-broken-");
    const marketplaceRoot = buildMarketplace();
    const original = '{ "model": "anthropic/claude-sonnet-4", "plugin": [ BROKEN ';
    writeFileSync(configPathOf(configDir), original, "utf8");

    expect(() => installInto(configDir, marketplaceRoot)).toThrow(/not valid JSON/u);
    // The user file must survive byte-identical.
    expect(readFileSync(configPathOf(configDir), "utf8")).toBe(original);
  });

  it("preserves a model, instructions, a pre-existing plugin list and user skill files, then restores them", () => {
    const configDir = temporaryDir("first-tree-opencode-profile-");
    const marketplaceRoot = buildMarketplace();
    const userSkill = "first-tree-read";
    const userSkillDir = join(configDir, "skills", userSkill);
    const userSkillFile = join(userSkillDir, "SKILL.md");
    const userReferenceFile = join(userSkillDir, "reference.md");
    const userSkillContent = `---\nname: ${userSkill}\ndescription: user-owned version\n---\n`;
    const original = {
      model: "anthropic/claude-sonnet-4",
      instructions: ["AGENTS.md", "docs/rules.md"],
      plugin: ["existing-plugin-a", ["existing-plugin-b", { option: true }]],
    };
    mkdirSync(userSkillDir, { recursive: true });
    writeFileSync(userSkillFile, userSkillContent, "utf8");
    writeFileSync(userReferenceFile, "user-owned reference\n", "utf8");
    writeConfig(configDir, original);

    installInto(configDir, marketplaceRoot);

    // Install is additive: nothing the user authored disappears.
    const afterInstall = readConfig(configDir);
    expect(afterInstall.model).toBe(original.model);
    expect(afterInstall.instructions).toEqual(original.instructions);
    expect(pluginList(configDir).slice(0, original.plugin.length)).toEqual(original.plugin);
    expect(pluginList(configDir)).toContain(join(marketplaceRoot, "plugins", PLUGIN_NAME));
    expect(readFileSync(userReferenceFile, "utf8")).toBe("user-owned reference\n");

    uninstallFrom(configDir);

    // Uninstall is reversible: the profile is what it was before install.
    expect(readConfig(configDir)).toEqual(original);
    expect(readFileSync(userSkillFile, "utf8")).toBe(userSkillContent);
    expect(readFileSync(userReferenceFile, "utf8")).toBe("user-owned reference\n");
  });

  it("removes only its own entry, never a plugin whose name merely contains it", () => {
    const configDir = temporaryDir("first-tree-opencode-substring-");
    const marketplaceRoot = buildMarketplace();
    const unrelated = ["first-tree-context-extras", "other-plugin", "first-tree-context-v2"];
    writeConfig(configDir, { plugin: unrelated });

    installInto(configDir, marketplaceRoot);
    uninstallFrom(configDir);

    expect(pluginList(configDir)).toEqual(unrelated);
  });

  it("keeps a skill directory that still holds user files", () => {
    const configDir = temporaryDir("first-tree-opencode-skillfiles-");
    const marketplaceRoot = buildMarketplace();
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4" });

    installInto(configDir, marketplaceRoot);
    const userFile = join(configDir, "skills", "first-tree-write", "notes.md");
    writeFileSync(userFile, "keep me\n", "utf8");

    uninstallFrom(configDir);

    expect(existsSync(userFile)).toBe(true);
    expect(existsSync(join(configDir, "skills", "first-tree-write", "SKILL.md"))).toBe(false);
  });

  it("does not report installed from a legacy plugins array OpenCode never reads", () => {
    const configDir = temporaryDir("first-tree-opencode-legacy-");
    const marketplaceRoot = buildMarketplace();
    writeConfig(configDir, { plugins: [join(marketplaceRoot, "plugins", PLUGIN_NAME)] });

    const probe = driverFor(configDir).probe(MARKETPLACE_NAME, PLUGIN_NAME);

    expect(probe.installed).toBe(false);
    expect(probe.installedPath).toBeNull();
  });

  it("merges into a JSONC config without dropping comments-tolerant syntax", () => {
    const configDir = temporaryDir("first-tree-opencode-jsonc-");
    const marketplaceRoot = buildMarketplace();
    // OpenCode configs are JSONC in practice: line comments and trailing
    // commas must be tolerated, and the settings inside must survive.
    writeFileSync(
      configPathOf(configDir),
      [
        "{",
        "  // the model this user picked",
        '  "model": "anthropic/claude-sonnet-4",',
        '  "plugin": ["existing-plugin-a",],',
        "}",
      ].join("\n"),
      "utf8",
    );

    installInto(configDir, marketplaceRoot);

    const config = readConfig(configDir);
    expect(config.model).toBe("anthropic/claude-sonnet-4");
    expect(pluginList(configDir)).toContain("existing-plugin-a");
    expect(pluginList(configDir)).toContain(join(marketplaceRoot, "plugins", PLUGIN_NAME));
  });

  it("replaces its own registration when a later install uses a different payload", () => {
    const configDir = temporaryDir("first-tree-opencode-replace-");
    const first = buildMarketplace();
    const second = buildMarketplace();
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4" });

    installInto(configDir, first);
    installInto(configDir, second);

    // The first payload path must be gone, and the second present exactly once.
    expect(pluginList(configDir)).not.toContain(join(first, "plugins", PLUGIN_NAME));
    expect(pluginList(configDir).filter((entry) => entry === join(second, "plugins", PLUGIN_NAME))).toHaveLength(1);

    uninstallFrom(configDir);
    // Uninstall still restores the profile the user started from.
    expect(readConfig(configDir)).toEqual({ model: "anthropic/claude-sonnet-4" });
  });

  it("registers the plugin exactly once across repeated installs", () => {
    const configDir = temporaryDir("first-tree-opencode-repeat-");
    const marketplaceRoot = buildMarketplace();
    const spec = join(marketplaceRoot, "plugins", PLUGIN_NAME);
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4" });

    installInto(configDir, marketplaceRoot);
    installInto(configDir, marketplaceRoot);

    expect(pluginList(configDir).filter((entry) => entry === spec)).toHaveLength(1);
  });

  it("leaves a user's own tuple entry alone when uninstalling an install that never added it", () => {
    const configDir = temporaryDir("first-tree-opencode-user-tuple-");
    const marketplaceRoot = buildMarketplace();
    const spec = join(marketplaceRoot, "plugins", PLUGIN_NAME);
    const original = { model: "anthropic/claude-sonnet-4", plugin: [[spec, { userOption: true }]] };
    writeConfig(configDir, original);

    installInto(configDir, marketplaceRoot);
    uninstallFrom(configDir);

    // The entry and its options are the user's, so they survive untouched.
    expect(pluginList(configDir)).toEqual(original.plugin);
  });

  it("leaves a user's own bare-string entry alone when uninstalling an install that never added it", () => {
    const configDir = temporaryDir("first-tree-opencode-user-string-");
    const marketplaceRoot = buildMarketplace();
    const spec = join(marketplaceRoot, "plugins", PLUGIN_NAME);
    const original = { model: "anthropic/claude-sonnet-4", plugin: [spec] };
    writeConfig(configDir, original);

    installInto(configDir, marketplaceRoot);
    uninstallFrom(configDir);

    expect(pluginList(configDir)).toEqual(original.plugin);
  });

  it("keeps a skill file the user edited between installs and leaves it after uninstall", () => {
    const configDir = temporaryDir("first-tree-opencode-edited-skill-");
    const marketplaceRoot = buildMarketplace();
    const skillFile = join(configDir, "skills", "first-tree-read", "SKILL.md");
    const edited = "---\nname: first-tree-read\ndescription: user-edited loader\n---\n";
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4" });

    installInto(configDir, marketplaceRoot);
    writeFileSync(skillFile, edited, "utf8");
    installInto(configDir, marketplaceRoot);

    expect(readFileSync(skillFile, "utf8")).toBe(edited);

    uninstallFrom(configDir);

    expect(existsSync(skillFile)).toBe(true);
    expect(readFileSync(skillFile, "utf8")).toBe(edited);
  });

  it("does not rewrite commas that live inside JSON strings", () => {
    const configDir = temporaryDir("first-tree-opencode-string-comma-");
    const marketplaceRoot = buildMarketplace();
    writeFileSync(
      configPathOf(configDir),
      [
        "{",
        "  // keep this value verbatim",
        '  "model": "anthropic/claude-sonnet-4",',
        '  "instructions": ["notes/review,].md"],',
        "}",
      ].join("\n"),
      "utf8",
    );

    installInto(configDir, marketplaceRoot);

    const config = readConfig(configDir);
    expect(config.instructions).toEqual(["notes/review,].md"]);
    expect(config.model).toBe("anthropic/claude-sonnet-4");
  });

  it("preserves user-owned entry when payload changes and uninstall leaves it intact", () => {
    const configDir = temporaryDir("first-tree-opencode-payload-switch-user-entry-");
    const marketplaceRootA = buildMarketplace();
    const marketplaceRootB = buildMarketplace();
    const specA = join(marketplaceRootA, "plugins", PLUGIN_NAME);
    const userEntryA = [specA, { customOption: true }];
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4", plugin: [userEntryA] });

    // Install against A (user already owned [A, options])
    installInto(configDir, marketplaceRootA);

    // Install against B
    installInto(configDir, marketplaceRootB);

    // Entry A should still exist because it was user-owned
    const specB = resolve(join(marketplaceRootB, "plugins", PLUGIN_NAME));
    expect(pluginList(configDir)).toEqual([userEntryA, specB]);

    // Uninstall should only remove B, leaving userEntryA
    uninstallFrom(configDir);
    expect(pluginList(configDir)).toEqual([userEntryA]);
  });

  it("does not transfer ownership to manually added entry B and preserves it on uninstall", () => {
    const configDir = temporaryDir("first-tree-opencode-manual-b-entry-");
    const marketplaceRootA = buildMarketplace();
    const marketplaceRootB = buildMarketplace();
    const specA = resolve(join(marketplaceRootA, "plugins", PLUGIN_NAME));
    const specB = resolve(join(marketplaceRootB, "plugins", PLUGIN_NAME));
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4" });

    // Install against A (First Tree-owned A)
    installInto(configDir, marketplaceRootA);
    expect(pluginList(configDir)).toEqual([specA]);

    // User manually adds [B, options]
    const userEntryB = [specB, { timeout: 5000 }];
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4", plugin: [specA, userEntryB] });

    // Now install against B
    installInto(configDir, marketplaceRootB);

    // A was owned, so switching to B dropped A. userEntryB was user-created so it was not owned by First Tree.
    // The list should retain userEntryB
    expect(pluginList(configDir)).toEqual([userEntryB]);

    // Uninstalling should leave userEntryB intact
    uninstallFrom(configDir);
    expect(pluginList(configDir)).toEqual([userEntryB]);
  });

  it("preserves entry when user customizes installed string into tuple with options", () => {
    const configDir = temporaryDir("first-tree-opencode-user-customized-tuple-");
    const marketplaceRoot = buildMarketplace();
    const spec = resolve(join(marketplaceRoot, "plugins", PLUGIN_NAME));
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4" });

    // Install
    installInto(configDir, marketplaceRoot);
    expect(pluginList(configDir)).toEqual([spec]);

    // User edits entry to include custom options
    const customizedEntry = [spec, { retries: 3 }];
    writeConfig(configDir, { model: "anthropic/claude-sonnet-4", plugin: [customizedEntry] });

    // Uninstall should recognize the entry was customized by the user and preserve it
    uninstallFrom(configDir);
    expect(pluginList(configDir)).toEqual([customizedEntry]);
  });
});
