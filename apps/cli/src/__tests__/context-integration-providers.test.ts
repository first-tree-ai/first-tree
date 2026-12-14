import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  contextGrantStoreFingerprintAfterGrant,
  inspectContextGrantStore,
  readContextIntegrationConfig,
} from "../core/context-integration/context-binding-store.js";
import {
  contextIntegrationMarketplaceSourcePath,
  installContextIntegration,
  planContextIntegrationInstall,
  uninstallContextIntegration,
} from "../core/context-integration/installer.js";
import { readContextIntegrationInstallManifest } from "../core/context-integration/manifest.js";
import { enableContextIntegrationOperation } from "../core/context-integration/operation.js";
import type { ProviderCommandRunner } from "../core/context-integration/provider-driver.js";
import { createContextIntegrationProviderDriver } from "../core/context-integration/provider-factory.js";
import { ClaudeCodeContextIntegrationDriver } from "../core/context-integration/providers/claude-code.js";
import { CodexContextIntegrationDriver } from "../core/context-integration/providers/codex.js";
import { DshContextIntegrationDriver } from "../core/context-integration/providers/deepseek-harness.js";
import { OpenCodeContextIntegrationDriver } from "../core/context-integration/providers/opencode.js";
import { COMMAND_VERSION } from "../core/version.js";

const temporaryRoots: string[] = [];
const originalCodexHome = process.env.CODEX_HOME;
const originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
const originalFirstTreeHome = process.env.FIRST_TREE_HOME;

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = originalCodexHome;
  if (originalClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
  if (originalFirstTreeHome === undefined) delete process.env.FIRST_TREE_HOME;
  else process.env.FIRST_TREE_HOME = originalFirstTreeHome;
});

function fakeRunner(provider: "claude" | "codex") {
  const calls: Array<{ executable: string; args: readonly string[] }> = [];
  let installed = false;
  const run: ProviderCommandRunner = (executable, args) => {
    calls.push({ executable, args });
    if (args[0] === "--version") {
      return { stdout: provider === "claude" ? "2.1.212\n" : "codex-cli 0.144.1\n", stderr: "" };
    }
    if (args[0] === "plugin" && args[1] === "list") {
      return {
        stdout: JSON.stringify({
          installed: installed
            ? [
                {
                  pluginId: "first-tree-context@first-tree-dev",
                  name: "first-tree-context",
                  marketplaceName: "first-tree-dev",
                  installed: true,
                  enabled: true,
                  installedPath: "/provider/cache/first-tree-context",
                },
              ]
            : [],
        }),
        stderr: "",
      };
    }
    if (args[0] === "plugin" && (args[1] === "install" || args[1] === "add")) {
      installed = true;
    }
    if (
      args[0] === "plugin" &&
      (args[1] === "uninstall" || args[1] === "remove") &&
      args[2]?.startsWith("first-tree-context@")
    ) {
      installed = false;
    }
    if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "list") {
      return {
        stdout: JSON.stringify({ marketplaces: [{ name: "first-tree-dev" }] }),
        stderr: "",
      };
    }
    return { stdout: "{}\n", stderr: "" };
  };
  return { run, calls };
}

describe("Context provider drivers", () => {
  it("uses Claude Code's official user-scope marketplace and Plugin lifecycle", () => {
    const fake = fakeRunner("claude");
    const driver = new ClaudeCodeContextIntegrationDriver(fake.run);
    const probe = driver.install({
      marketplaceRoot: "/tmp/marketplace",
      marketplaceName: "first-tree-dev",
      pluginName: "first-tree-context",
    });
    expect(probe).toMatchObject({ installed: true, enabled: true, compatible: true });
    expect(fake.calls.map((call) => call.args)).toContainEqual([
      "plugin",
      "marketplace",
      "add",
      "/tmp/marketplace",
      "--scope",
      "user",
    ]);
    expect(fake.calls.map((call) => call.args)).toContainEqual([
      "plugin",
      "install",
      "first-tree-context@first-tree-dev",
      "--scope",
      "user",
    ]);
  });

  it("reports Claude Hook state only when the provider-managed Plugin exists", async () => {
    const driver = new ClaudeCodeContextIntegrationDriver(fakeRunner("claude").run);

    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: false, enabled: false },
      }),
    ).resolves.toEqual({
      trust: "unknown",
      enabled: null,
      source: "unavailable",
      issues: [],
    });
    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: true, enabled: false },
      }),
    ).resolves.toEqual({
      trust: "provider_managed",
      enabled: false,
      source: "provider_managed",
      issues: [],
    });
  });

  it("uses Codex JSON Plugin lifecycle without bypassing native Hook trust", () => {
    const fake = fakeRunner("codex");
    const driver = new CodexContextIntegrationDriver(fake.run);
    const probe = driver.install({
      marketplaceRoot: "/tmp/marketplace",
      marketplaceName: "first-tree-dev",
      pluginName: "first-tree-context",
    });
    expect(probe).toMatchObject({
      installed: true,
      enabled: true,
      compatible: true,
    });
    expect(fake.calls.map((call) => call.args)).toContainEqual([
      "plugin",
      "add",
      "first-tree-context@first-tree-dev",
      "--json",
    ]);
    expect(fake.calls.flatMap((call) => call.args)).not.toContain("--dangerously-bypass-hook-trust");
  });

  it("reads trusted and enabled Codex SessionStart state from the provider API", async () => {
    const fake = fakeRunner("codex");
    const driver = new CodexContextIntegrationDriver(fake.run, {
      readHookState: async () => ({
        data: [
          {
            cwd: "/work/repo",
            hooks: [
              {
                pluginId: "first-tree-context@first-tree-dev",
                eventName: "sessionStart",
                handlerType: "command",
                trustStatus: "trusted",
                enabled: true,
              },
            ],
            warnings: [],
            errors: [],
          },
        ],
      }),
    });

    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: true, enabled: true },
      }),
    ).resolves.toEqual({
      trust: "trusted",
      enabled: true,
      source: "provider_api",
      issues: [],
    });
  });

  it("distinguishes modified trust from a disabled Codex Hook", async () => {
    const fake = fakeRunner("codex");
    const driver = new CodexContextIntegrationDriver(fake.run, {
      readHookState: async () => ({
        data: [
          {
            cwd: "/work/repo",
            hooks: [
              {
                pluginId: "first-tree-context@first-tree-dev",
                eventName: "sessionStart",
                handlerType: "command",
                trustStatus: "modified",
                enabled: false,
              },
            ],
            warnings: [],
            errors: [],
          },
        ],
      }),
    });

    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: true, enabled: true },
      }),
    ).resolves.toMatchObject({
      trust: "modified",
      enabled: false,
    });
  });

  it("resolves Codex's provider-owned cache path for safe update rollback", () => {
    const codexHome = mkdtempSync(join(tmpdir(), "first-tree-codex-home-"));
    temporaryRoots.push(codexHome);
    process.env.CODEX_HOME = codexHome;
    const installedPath = join(codexHome, "plugins", "cache", "first-tree-dev", "first-tree-context", "0.5.17");
    mkdirSync(installedPath, { recursive: true });
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "codex-cli 0.145.0\n", stderr: "" };
      return {
        stdout: JSON.stringify({
          installed: [
            {
              pluginId: "first-tree-context@first-tree-dev",
              name: "first-tree-context",
              marketplaceName: "first-tree-dev",
              version: "0.5.17",
              installed: true,
              enabled: true,
            },
          ],
        }),
        stderr: "",
      };
    };

    expect(new CodexContextIntegrationDriver(run).probe("first-tree-dev", "first-tree-context").installedPath).toBe(
      installedPath,
    );
  });

  it("resolves Claude Code's provider-owned cache path when list omits it", () => {
    const claudeHome = mkdtempSync(join(tmpdir(), "first-tree-claude-home-"));
    temporaryRoots.push(claudeHome);
    process.env.CLAUDE_CONFIG_DIR = claudeHome;
    const installedPath = join(claudeHome, "plugins", "cache", "first-tree-dev", "first-tree-context", "0.5.17");
    mkdirSync(installedPath, { recursive: true });
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "2.1.212\n", stderr: "" };
      return {
        stdout: JSON.stringify({
          installed: [
            {
              pluginId: "first-tree-context@first-tree-dev",
              name: "first-tree-context",
              marketplaceName: "first-tree-dev",
              version: "0.5.17",
              installed: true,
              enabled: true,
            },
          ],
        }),
        stderr: "",
      };
    };

    expect(
      new ClaudeCodeContextIntegrationDriver(run).probe("first-tree-dev", "first-tree-context").installedPath,
    ).toBe(installedPath);
  });

  it("fails closed instead of forgetting an install when the provider cannot be inspected", () => {
    const unavailable: ProviderCommandRunner = () => {
      throw new Error("provider unavailable");
    };

    expect(() =>
      new CodexContextIntegrationDriver(unavailable).uninstall({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
      }),
    ).toThrow("Codex is unavailable");
    expect(() =>
      new ClaudeCodeContextIntegrationDriver(unavailable).uninstall({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
      }),
    ).toThrow("Claude Code is unavailable");
    expect(() =>
      new DshContextIntegrationDriver(unavailable).uninstall({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
      }),
    ).toThrow("deepseek-harness (dsh) is unavailable");
  });

  it("dispatches deepseek-harness through the provider factory to its own driver", () => {
    const driver = createContextIntegrationProviderDriver("deepseek-harness");
    expect(driver).toBeInstanceOf(DshContextIntegrationDriver);
    expect(driver.provider).toBe("deepseek-harness");
    expect(driver.executable).toBe("dsh");
    expect(driver.minimumVersion).toBe("0.2.2-rc.5");
  });

  it("probes dsh through --version and the install manifest", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-config-"));
    temporaryRoots.push(configRoot);
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "0.2.2-rc.5\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    };
    const driver = new DshContextIntegrationDriver(run, { configDir: configRoot });

    const probe = driver.probe("first-tree-dev", "first-tree-context");
    expect(probe).toMatchObject({
      provider: "deepseek-harness",
      binaryAvailable: true,
      version: "0.2.2-rc.5",
      compatible: true,
      installed: false,
      enabled: false,
    });

    const skills = ["first-tree", "first-tree-read", "first-tree-write"];
    for (const skill of skills) {
      mkdirSync(join(configRoot, "skills", skill), { recursive: true });
      writeFileSync(
        join(configRoot, "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: ${skill} loader\n---\n`,
        "utf8",
      );
    }
    const withoutManifest = new DshContextIntegrationDriver(run, { configDir: configRoot }).probe(
      "first-tree-dev",
      "first-tree-context",
    );
    expect(withoutManifest).toMatchObject({
      installed: false,
      enabled: false,
      installedPath: null,
    });

    mkdirSync(join(configRoot, ".first-tree"), { recursive: true });
    writeFileSync(
      join(configRoot, ".first-tree", "context-plugin-install.json"),
      JSON.stringify({
        schemaVersion: 1,
        provider: "deepseek-harness",
        pluginName: "first-tree-context",
        marketplaceName: "first-tree-dev",
        skillsRoot: configRoot,
        skillsRootExisted: true,
        skills: skills.map((skill) => ({
          name: skill,
          dir: join(configRoot, "skills", skill),
          dirExisted: false,
          file: join(configRoot, "skills", skill, "SKILL.md"),
          installedSha256: "0".repeat(64),
          userEdited: false,
          previous: { existed: false },
        })),
      }),
      "utf8",
    );
    const installed = new DshContextIntegrationDriver(run, { configDir: configRoot }).probe(
      "first-tree-dev",
      "first-tree-context",
    );
    expect(installed).toMatchObject({
      installed: true,
      enabled: true,
      installedPath: join(configRoot, "skills"),
    });
    expect(
      new DshContextIntegrationDriver(run, { configDir: configRoot }).probe("first-tree-dev", "different-plugin"),
    ).toMatchObject({
      installed: false,
      enabled: false,
      installedPath: null,
    });
  });

  it("leaves a user-owned same-named dsh skill intact without an install manifest", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-no-manifest-"));
    temporaryRoots.push(configRoot);
    const skillDir = join(configRoot, "skills", "first-tree-read");
    mkdirSync(skillDir, { recursive: true });
    const userSkill = join(skillDir, "SKILL.md");
    const userContent = "---\nname: first-tree-read\ndescription: user-owned skill\n---\n";
    writeFileSync(userSkill, userContent, "utf8");
    const run: ProviderCommandRunner = (_executable, args) =>
      args[0] === "--version" ? { stdout: "0.2.2-rc.5\n", stderr: "" } : { stdout: "{}\n", stderr: "" };
    const driver = new DshContextIntegrationDriver(run, { configDir: configRoot });

    driver.uninstall({ marketplaceName: "first-tree-dev", pluginName: "first-tree-context" });

    expect(existsSync(userSkill)).toBe(true);
    expect(readFileSync(userSkill, "utf8")).toBe(userContent);
    expect(existsSync(join(configRoot, ".first-tree", "context-plugin-install.json"))).toBe(false);
  });

  it("reports an incompatible dsh version before any mutation", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-old-"));
    temporaryRoots.push(configRoot);
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "0.2.1\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    };

    const probe = new DshContextIntegrationDriver(run, { configDir: configRoot }).probe(
      "first-tree-dev",
      "first-tree-context",
    );
    expect(probe.compatible).toBe(false);
    expect(probe.issues.join(" ")).toContain("older than the required 0.2.2-rc.5");
  });

  it("inspects dsh hooks as provider-managed without inventing consent", async () => {
    const driver = new DshContextIntegrationDriver(fakeRunner("codex").run);
    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: false, enabled: false },
      }),
    ).resolves.toEqual({ trust: "unknown", enabled: null, source: "unavailable", issues: [] });
    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: true, enabled: true },
      }),
    ).resolves.toEqual({ trust: "provider_managed", enabled: null, source: "provider_managed", issues: [] });
  });

  it("projects dsh-native skills into the harness home and uninstalls them", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-home-"));
    const marketplaceRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-marketplace-"));
    temporaryRoots.push(configRoot, marketplaceRoot);
    for (const skill of ["first-tree", "first-tree-read", "first-tree-write"]) {
      mkdirSync(join(marketplaceRoot, "plugins", "first-tree-context", "skills", skill), {
        recursive: true,
      });
      writeFileSync(
        join(marketplaceRoot, "plugins", "first-tree-context", "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: ${skill} loader\n---\n`,
        "utf8",
      );
    }
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "0.2.2-rc.5\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    };
    const driver = new DshContextIntegrationDriver(run, { configDir: configRoot });

    const probe = driver.install({
      marketplaceRoot,
      marketplaceName: "first-tree-dev",
      pluginName: "first-tree-context",
    });
    expect(probe).toMatchObject({ installed: true, enabled: true, compatible: true });
    // dsh discovers skills only from filesystem roots (project `.dsh/skills`,
    // `$DSH_HOME/skills`, `$DSH_AGENTS_HOME/skills`), so the thin-loader
    // skills must be projected into the harness home for the session to read
    // them. There is no package registry to join.
    expect(readFileSync(join(configRoot, "skills", "first-tree-read", "SKILL.md"), "utf8")).toContain(
      "first-tree-read",
    );
    expect(readFileSync(join(configRoot, "skills", "first-tree", "SKILL.md"), "utf8")).toContain("first-tree");

    uninstallContextIntegration(driver);
    // Uninstall removes only the projected files it owns and the manifest.
    expect(existsSync(join(configRoot, "skills", "first-tree-read", "SKILL.md"))).toBe(false);
    expect(existsSync(join(configRoot, "skills", "first-tree", "SKILL.md"))).toBe(false);
    expect(existsSync(join(configRoot, "skills", "first-tree-write", "SKILL.md"))).toBe(false);
    expect(existsSync(join(configRoot, ".first-tree", "context-plugin-install.json"))).toBe(false);
  });

  it("keeps a user-edited dsh skill file and pre-existing skills through install/uninstall", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-userfiles-"));
    const marketplaceRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-userfiles-market-"));
    temporaryRoots.push(configRoot, marketplaceRoot);
    for (const skill of ["first-tree", "first-tree-read", "first-tree-write"]) {
      mkdirSync(join(marketplaceRoot, "plugins", "first-tree-context", "skills", skill), {
        recursive: true,
      });
      writeFileSync(
        join(marketplaceRoot, "plugins", "first-tree-context", "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: ${skill} loader\n---\n`,
        "utf8",
      );
    }
    const run: ProviderCommandRunner = (_executable, args) =>
      args[0] === "--version" ? { stdout: "0.2.2-rc.5\n", stderr: "" } : { stdout: "{}\n", stderr: "" };
    const driver = new DshContextIntegrationDriver(run, { configDir: configRoot });

    // A pre-existing skill in the harness home is the user's and must survive.
    const userSkillDir = join(configRoot, "skills", "user-own-skill");
    mkdirSync(userSkillDir, { recursive: true });
    const userSkillContent = "---\nname: user-own-skill\ndescription: user skill\n---\n";
    writeFileSync(join(userSkillDir, "SKILL.md"), userSkillContent, "utf8");

    driver.install({ marketplaceRoot, marketplaceName: "first-tree-dev", pluginName: "first-tree-context" });

    // The user edits a projected skill between install and uninstall.
    const skillFile = join(configRoot, "skills", "first-tree-write", "SKILL.md");
    const edited = "---\nname: first-tree-write\ndescription: user-edited loader\n---\n";
    writeFileSync(skillFile, edited, "utf8");

    driver.uninstall({ marketplaceName: "first-tree-dev", pluginName: "first-tree-context" });

    expect(readFileSync(join(userSkillDir, "SKILL.md"), "utf8")).toBe(userSkillContent);
    expect(readFileSync(skillFile, "utf8")).toBe(edited);
    expect(existsSync(join(configRoot, "skills", "first-tree-read", "SKILL.md"))).toBe(false);
  });

  it("dispatches opencode through the provider factory to its own driver", () => {
    const driver = createContextIntegrationProviderDriver("opencode");
    expect(driver).toBeInstanceOf(OpenCodeContextIntegrationDriver);
    expect(driver.provider).toBe("opencode");
    expect(driver.executable).toBe("opencode");
    expect(driver.minimumVersion).toBe("1.18.7");
  });

  it("probes OpenCode through --version and the global config plugin entry", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-opencode-config-"));
    temporaryRoots.push(configRoot);
    const pluginDir = join(configRoot, "marketplace", "plugins", "first-tree-context");
    mkdirSync(join(pluginDir, "skills"), { recursive: true });
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "opencode 1.18.9\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    };
    const driver = new OpenCodeContextIntegrationDriver(run, { configDir: configRoot });

    const probe = driver.probe("first-tree-dev", "first-tree-context");
    expect(probe).toMatchObject({
      provider: "opencode",
      binaryAvailable: true,
      version: "1.18.9",
      compatible: true,
      installed: false,
      enabled: false,
    });

    // OpenCode 1.18.7 loads the singular `plugin` field; `plugins` registers nothing.
    writeFileSync(join(configRoot, "opencode.json"), JSON.stringify({ plugin: [pluginDir] }, null, 2), "utf8");
    const installed = new OpenCodeContextIntegrationDriver(run, { configDir: configRoot }).probe(
      "first-tree-dev",
      "first-tree-context",
    );
    expect(installed).toMatchObject({
      installed: true,
      enabled: true,
      installedPath: pluginDir,
    });
  });

  it("reports an incompatible OpenCode version before any mutation", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-opencode-old-"));
    temporaryRoots.push(configRoot);
    const run: ProviderCommandRunner = (_executable, args) => {
      if (args[0] === "--version") return { stdout: "opencode 1.17.0\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    };

    const probe = new OpenCodeContextIntegrationDriver(run, { configDir: configRoot }).probe(
      "first-tree-dev",
      "first-tree-context",
    );
    expect(probe.compatible).toBe(false);
    expect(probe.issues.join(" ")).toContain("older than the required 1.18.7");
  });

  it("inspects OpenCode hooks as provider-managed without inventing consent", async () => {
    const driver = new OpenCodeContextIntegrationDriver(fakeRunner("codex").run);
    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: false, enabled: false },
      }),
    ).resolves.toEqual({ trust: "unknown", enabled: null, source: "unavailable", issues: [] });
    await expect(
      driver.inspectHook({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
        cwd: "/work/repo",
        plugin: { installed: true, enabled: true },
      }),
    ).resolves.toEqual({ trust: "provider_managed", enabled: null, source: "provider_managed", issues: [] });
  });

  it("installs the local plugin directory and OpenCode-native skills, then uninstalls both", () => {
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-opencode-home-"));
    const marketplaceRoot = mkdtempSync(join(tmpdir(), "first-tree-opencode-marketplace-"));
    temporaryRoots.push(configRoot, marketplaceRoot);
    for (const skill of ["first-tree", "first-tree-read", "first-tree-write"]) {
      mkdirSync(join(marketplaceRoot, "plugins", "first-tree-context", "skills", skill), {
        recursive: true,
      });
      writeFileSync(
        join(marketplaceRoot, "plugins", "first-tree-context", "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: ${skill} loader\n---\n`,
        "utf8",
      );
    }
    mkdirSync(join(marketplaceRoot, "plugins", "first-tree-context", "bin"), { recursive: true });
    writeFileSync(
      join(marketplaceRoot, "plugins", "first-tree-context", "bin", "context-session-start"),
      "#!/bin/sh\nexit 0\n",
      "utf8",
    );
    const calls: Array<{ executable: string; args: readonly string[] }> = [];
    const run: ProviderCommandRunner = (executable, args) => {
      calls.push({ executable, args });
      if (args[0] === "--version") return { stdout: "opencode 1.18.9\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    };
    const driver = new OpenCodeContextIntegrationDriver(run, { configDir: configRoot });

    const probe = driver.install({
      marketplaceRoot,
      marketplaceName: "first-tree-dev",
      pluginName: "first-tree-context",
    });
    expect(probe).toMatchObject({ installed: true, enabled: true, compatible: true });
    expect(calls.map((call) => call.args)).not.toContainEqual(["plugin", "add", expect.anything()]);
    expect(JSON.parse(readFileSync(join(configRoot, "opencode.json"), "utf8")).plugin).toContain(
      join(marketplaceRoot, "plugins", "first-tree-context"),
    );
    expect(readFileSync(join(configRoot, "skills", "first-tree-read", "SKILL.md"), "utf8")).toContain(
      "first-tree-read",
    );

    driver.uninstall({ marketplaceName: "first-tree-dev", pluginName: "first-tree-context" });
    // Install created the config file, so uninstall takes it away again rather
    // than leaving an empty object behind.
    expect(existsSync(join(configRoot, "opencode.json"))).toBe(false);
    expect(existsSync(join(configRoot, "skills", "first-tree-read", "SKILL.md"))).toBe(false);
    expect(existsSync(join(configRoot, "skills", "first-tree", "SKILL.md"))).toBe(false);
  });

  it("fails closed like the other drivers when the OpenCode executable cannot be inspected", () => {
    const unavailable: ProviderCommandRunner = () => {
      throw new Error("provider unavailable");
    };

    expect(() =>
      new OpenCodeContextIntegrationDriver(unavailable).uninstall({
        marketplaceName: "first-tree-dev",
        pluginName: "first-tree-context",
      }),
    ).toThrow("OpenCode is unavailable");
  });
});

describe("dsh through the real Context installer lifecycle", () => {
  function buildReleaseRoot(): string {
    const releaseRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-release-"));
    temporaryRoots.push(releaseRoot);
    const repoRoot = resolve(import.meta.dirname, "../../../..");
    execFileSync(
      process.execPath,
      [
        join(repoRoot, "scripts", "build-context-integration-bundle.mjs"),
        "--out-dir",
        releaseRoot,
        "--version",
        COMMAND_VERSION,
        "--channel",
        "dev",
      ],
      { stdio: "pipe" },
    );
    return releaseRoot;
  }

  function installDshDriver(configRoot: string): DshContextIntegrationDriver {
    const run: ProviderCommandRunner = (_executable, args) =>
      args[0] === "--version" ? { stdout: "0.2.2-rc.5\n", stderr: "" } : { stdout: "{}\n", stderr: "" };
    return new DshContextIntegrationDriver(run, { configDir: configRoot });
  }

  function prepareHome(homeRoot: string): void {
    process.env.FIRST_TREE_HOME = homeRoot;
    mkdirSync(join(homeRoot, "config"), { recursive: true });
    writeFileSync(join(homeRoot, "config", "client.yaml"), "client:\n  id: client_1234abcd\n");
  }

  it("installs, verifies, and reports the projected skills through installContextIntegration", () => {
    const homeRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-home-"));
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-config-"));
    temporaryRoots.push(homeRoot, configRoot);
    prepareHome(homeRoot);
    const releaseRoot = buildReleaseRoot();
    const driver = installDshDriver(configRoot);

    const plan = planContextIntegrationInstall(driver, { releaseRoot });
    expect(plan.operation).toBe("install");
    const installed = installContextIntegration(driver, plan);
    expect(installed.probe.installed).toBe(true);
    const payloadContext = driver.resolvePayloadContext("first-tree-context");
    expect(payloadContext).toMatchObject({
      payloadRoot: join(configRoot, "skills"),
      handoffRoot: configRoot,
    });
    expect([...(payloadContext?.ownedFiles ?? [])].sort()).toEqual([
      "first-tree-read/SKILL.md",
      "first-tree-write/SKILL.md",
      "first-tree/SKILL.md",
    ]);

    for (const skill of ["first-tree", "first-tree-read", "first-tree-write"]) {
      const projected = readFileSync(join(configRoot, "skills", skill, "SKILL.md"), "utf8");
      const released = readFileSync(
        join(releaseRoot, "deepseek-harness", "plugins", "first-tree-context", "skills", skill, "SKILL.md"),
        "utf8",
      );
      expect(projected).not.toContain("__FIRST_TREE_SKILL_INVOCATION__");
      expect(projected).toBe(
        released.replaceAll("__FIRST_TREE_SKILL_INVOCATION__", installed.manifest.materializedInvocation ?? ""),
      );
    }
    expect(existsSync(join(homeRoot, "state", "context", "install-journal.json"))).toBe(false);
  });

  it("rejects the install when a projected skill is tampered with", () => {
    const homeRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-tamper-home-"));
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-tamper-config-"));
    temporaryRoots.push(homeRoot, configRoot);
    prepareHome(homeRoot);
    const releaseRoot = buildReleaseRoot();
    const driver = installDshDriver(configRoot);

    const plan = planContextIntegrationInstall(driver, { releaseRoot });
    installContextIntegration(driver, plan);

    const skillFile = join(configRoot, "skills", "first-tree-read", "SKILL.md");
    writeFileSync(skillFile, `${readFileSync(skillFile, "utf8")}tampered\n`, "utf8");

    const repairPlan = planContextIntegrationInstall(driver, { releaseRoot });
    expect(repairPlan.operation).toBe("repair");
    expect(() => installContextIntegration(driver, repairPlan)).toThrow(
      "does not match the current First Tree release",
    );
  });

  it("leaves unrelated user skills untouched through install, status, and uninstall", () => {
    const homeRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-user-home-"));
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-user-config-"));
    temporaryRoots.push(homeRoot, configRoot);
    prepareHome(homeRoot);
    const releaseRoot = buildReleaseRoot();
    const userSkillDir = join(configRoot, "skills", "user-own-skill");
    mkdirSync(userSkillDir, { recursive: true });
    const userSkillContent = "---\nname: user-own-skill\ndescription: user skill\n---\n";
    writeFileSync(join(userSkillDir, "SKILL.md"), userSkillContent, "utf8");
    const driver = installDshDriver(configRoot);

    const plan = planContextIntegrationInstall(driver, { releaseRoot });
    installContextIntegration(driver, plan);
    expect(readFileSync(join(userSkillDir, "SKILL.md"), "utf8")).toBe(userSkillContent);

    const probe = driver.probe("first-tree-dev", "first-tree-context");
    expect(probe).toMatchObject({ installed: true, enabled: true });
    const payloadContext = driver.resolvePayloadContext("first-tree-context");
    expect(payloadContext?.ownedFiles.every((name) => !name.includes("user-own-skill"))).toBe(true);
    const healthPlan = planContextIntegrationInstall(driver, { releaseRoot });
    expect(healthPlan.operation).toBe("unchanged");

    uninstallContextIntegration(driver);
    expect(readFileSync(join(userSkillDir, "SKILL.md"), "utf8")).toBe(userSkillContent);
    expect(existsSync(join(configRoot, "skills", "first-tree-read"))).toBe(false);
    expect(existsSync(contextIntegrationMarketplaceSourcePath("deepseek-harness"))).toBe(false);
  });

  it("enables dsh over user-owned same-named skills without hitting the snapshot guard", () => {
    const homeRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-same-name-home-"));
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-same-name-config-"));
    temporaryRoots.push(homeRoot, configRoot);
    prepareHome(homeRoot);
    for (const skill of ["first-tree", "first-tree-read", "first-tree-write"]) {
      const dir = join(configRoot, "skills", skill);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), `---\nname: ${skill}\ndescription: user-owned ${skill}\n---\n`, "utf8");
    }
    const releaseRoot = buildReleaseRoot();
    const driver = installDshDriver(configRoot);
    const plan = planContextIntegrationInstall(driver, { releaseRoot });
    expect(plan.operation).toBe("install");
    expect(plan.probe).toMatchObject({ installed: false, enabled: false });
    const grant = {
      provider: "deepseek-harness" as const,
      organizationId: "org-a",
      activationScope: { kind: "global" as const },
    };
    const store = inspectContextGrantStore();

    enableContextIntegrationOperation(
      driver,
      plan,
      grant,
      {
        beforeFingerprint: store.fingerprint,
        afterFingerprint: contextGrantStoreFingerprintAfterGrant(store, grant),
      },
      "client_1234abcd",
    );

    expect(readContextIntegrationConfig().grants).toEqual([grant]);
    expect(driver.probe("first-tree-dev", "first-tree-context")).toMatchObject({
      installed: true,
      enabled: true,
    });
  });

  it("rolls back to exactly the previous owned skills when a repair fails", () => {
    const homeRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-rollback-home-"));
    const configRoot = mkdtempSync(join(tmpdir(), "first-tree-dsh-installer-rollback-config-"));
    temporaryRoots.push(homeRoot, configRoot);
    prepareHome(homeRoot);
    const releaseRoot = buildReleaseRoot();
    const driver = installDshDriver(configRoot);

    installContextIntegration(driver, planContextIntegrationInstall(driver, { releaseRoot }));
    const skillsRoot = join(configRoot, "skills");
    const userSkillDir = join(skillsRoot, "user-own-skill");
    mkdirSync(userSkillDir, { recursive: true });
    writeFileSync(join(userSkillDir, "SKILL.md"), "---\nname: user-own-skill\ndescription: user skill\n---\n", "utf8");
    // Force a repair: tamper one projected skill so integrity fails and a
    // rollback source exists for the failing provider install.
    const tamperedSkill = join(skillsRoot, "first-tree-read", "SKILL.md");
    writeFileSync(tamperedSkill, `${readFileSync(tamperedSkill, "utf8")}tampered\n`);

    const installSpy = vi.spyOn(DshContextIntegrationDriver.prototype, "install").mockImplementationOnce(() => {
      throw new Error("provider install failed");
    });
    const repairPlan = planContextIntegrationInstall(driver, { releaseRoot });
    expect(repairPlan.operation).toBe("repair");
    expect(() => installContextIntegration(driver, repairPlan)).toThrow("provider install failed");
    installSpy.mockRestore();

    expect(readFileSync(join(skillsRoot, "first-tree-read", "SKILL.md"), "utf8")).toBe(
      readFileSync(
        join(
          contextIntegrationMarketplaceSourcePath("deepseek-harness"),
          "plugins",
          "first-tree-context",
          "skills",
          "first-tree-read",
          "SKILL.md",
        ),
        "utf8",
      ),
    );
    expect(existsSync(join(skillsRoot, "first-tree", "SKILL.md"))).toBe(true);
    expect(readFileSync(join(userSkillDir, "SKILL.md"), "utf8")).toContain("user skill");
    expect(readContextIntegrationInstallManifest("deepseek-harness")).not.toBeNull();
    expect(existsSync(join(homeRoot, "state", "context", "install-journal.json"))).toBe(false);
  });
});
