import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import semver from "semver";
import type {
  ContextIntegrationProviderDriver,
  ProviderCommandRunner,
  ProviderHookInspectRequest,
  ProviderHookProbe,
  ProviderInstallRequest,
  ProviderPluginProbe,
} from "../provider-driver.js";
import { parseProviderVersion } from "../provider-driver.js";
import { defaultProviderCommandRunner, safeProviderProbe } from "./shared.js";

const OPENCODE_SKILL_NAMES = ["first-tree", "first-tree-read", "first-tree-write"] as const;

export type OpenCodeConfigDirResolver = () => string;

export class OpenCodeContextIntegrationDriver implements ContextIntegrationProviderDriver {
  readonly provider = "opencode" as const;
  readonly executable: string;
  readonly minimumVersion: string;
  private readonly resolveConfigDir: OpenCodeConfigDirResolver;

  constructor(
    private readonly run: ProviderCommandRunner = defaultProviderCommandRunner,
    options: { executable?: string; minimumVersion?: string; configDir?: string } = {},
  ) {
    this.executable = options.executable ?? "opencode";
    this.minimumVersion = options.minimumVersion ?? "1.18.7";
    this.resolveConfigDir = options.configDir ? () => options.configDir as string : () => defaultOpenCodeConfigDir();
  }

  probe(_marketplaceName: string, pluginName: string): ProviderPluginProbe {
    const versionResult = safeProviderProbe(() => this.run(this.executable, ["--version"]));
    const version = versionResult ? parseProviderVersion(versionResult.stdout) : null;
    const installedPath = this.findInstalledPluginPath(pluginName);
    const issues: string[] = [];
    if (!versionResult) issues.push("OpenCode executable was not found.");
    if (version && semver.lt(version, this.minimumVersion)) {
      issues.push(`OpenCode ${version} is older than the required ${this.minimumVersion}.`);
    }
    return {
      provider: this.provider,
      binaryAvailable: versionResult !== null,
      version,
      compatible: version !== null && semver.gte(version, this.minimumVersion),
      installed: installedPath !== null,
      enabled: installedPath !== null,
      installedPath,
      issues,
    };
  }

  async inspectHook(request: ProviderHookInspectRequest): Promise<ProviderHookProbe> {
    if (!request.plugin.installed) {
      return {
        trust: "unknown",
        enabled: null,
        source: "unavailable",
        issues: [],
      };
    }
    // OpenCode exposes Plugin hooks as programmatic server hooks and has no
    // declarative trust or consent surface. First Tree reports the provider
    // managed state instead of inventing a consent decision.
    return {
      trust: "provider_managed",
      enabled: null,
      source: "provider_managed",
      issues: [],
    };
  }

  validateMarketplace(marketplaceRoot: string): void {
    const pluginRoot = join(marketplaceRoot, "plugins", "first-tree-context");
    if (!existsSync(pluginRoot)) {
      throw new Error(`The OpenCode Context Plugin directory is missing from the release payload: ${pluginRoot}`);
    }
    for (const skill of OPENCODE_SKILL_NAMES) {
      const skillPath = join(pluginRoot, "skills", skill, "SKILL.md");
      if (!existsSync(skillPath)) {
        throw new Error(`The OpenCode Context Plugin is missing the ${skill} Skill: ${skillPath}`);
      }
    }
  }

  install(request: ProviderInstallRequest): ProviderPluginProbe {
    this.validateMarketplace(request.marketplaceRoot);
    const pluginRoot = join(request.marketplaceRoot, "plugins", "first-tree-context");
    const configDir = this.resolveConfigDir();
    const configPath = join(configDir, "opencode.json");
    const config = readOpenCodeConfig(configPath);
    const plugins = config.plugins.filter((entry) => entry !== pluginRoot);
    plugins.push(pluginRoot);
    writeOpenCodeConfig(configPath, { ...config, plugins });

    const skillsDir = join(configDir, "skills");
    for (const skill of OPENCODE_SKILL_NAMES) {
      const source = join(pluginRoot, "skills", skill, "SKILL.md");
      const target = join(skillsDir, skill, "SKILL.md");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(source), "utf8");
    }

    const result = this.probe(request.marketplaceName, request.pluginName);
    if (!result.installed || !result.enabled) {
      throw new Error("OpenCode did not report the First Tree Context Plugin as installed and enabled.");
    }
    return result;
  }

  uninstall(request: Omit<ProviderInstallRequest, "marketplaceRoot">): void {
    const probe = this.probe(request.marketplaceName, request.pluginName);
    if (!probe.binaryAvailable) {
      throw new Error("OpenCode is unavailable, so First Tree cannot verify or remove its user-scope Plugin.");
    }
    const configDir = this.resolveConfigDir();
    const configPath = join(configDir, "opencode.json");
    const config = readOpenCodeConfig(configPath);
    const remaining = config.plugins.filter((entry) => !entry.includes(request.pluginName));
    writeOpenCodeConfig(configPath, { ...config, plugins: remaining });
    for (const skill of OPENCODE_SKILL_NAMES) {
      rmSync(join(configDir, "skills", skill), { recursive: true, force: true });
    }
  }

  private findInstalledPluginPath(pluginName: string): string | null {
    const configDir = this.resolveConfigDir();
    const config = readOpenCodeConfig(join(configDir, "opencode.json"));
    for (const entry of config.plugins) {
      if (!entry.includes(pluginName)) continue;
      const absolute = isAbsolute(entry) ? entry : resolve(configDir, entry);
      if (existsSync(absolute)) return absolute;
    }
    return null;
  }
}

export function defaultOpenCodeConfigDir(): string {
  const override = process.env.OPENCODE_CONFIG_DIR;
  if (override && override.trim()) return override;
  return join(homedir(), ".config", "opencode");
}

export function readOpenCodeConfig(configPath: string): { plugins: string[]; [key: string]: unknown } {
  if (!existsSync(configPath)) return { plugins: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(readFileSync(configPath, "utf8")));
  } catch {
    return { plugins: [] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { plugins: [] };
  const plugins = Reflect.get(parsed, "plugins");
  if (!Array.isArray(plugins)) return { plugins: [] };
  return {
    ...(parsed as Record<string, unknown>),
    plugins: plugins.filter((entry): entry is string => typeof entry === "string"),
  };
}

export function writeOpenCodeConfig(configPath: string, config: { plugins: string[]; [key: string]: unknown }): void {
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function stripJsonComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:"'\\\s])\/\/.*$/gmu, "$1")
    .replace(/,\s*([}\]])/gu, "$1");
}
