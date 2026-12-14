import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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
import { piContextPluginPayloadLayout } from "./pi-payload-layout.js";
import { defaultProviderCommandRunner, safeProviderProbe } from "./shared.js";

const PI_PLUGIN_DIR_NAME = "first-tree-context";
const PI_SKILL_NAMES = ["first-tree", "first-tree-read", "first-tree-write"] as const;
const PI_CONFIG_FILENAME = "settings.json";
/**
 * Pi loads extension packages registered in the global settings `packages`
 * array (verified against pi 1.9.1: `pi install <path>` appends the path
 * there, `pi remove` drops it). Skills are discovered only from the agent
 * directory's `skills/` — never from inside an extension package — so the
 * install projects the thin-loader Skills into that directory, exactly like
 * the OpenCode slice.
 */
const PI_MANIFEST_RELATIVE_PATH = join(".first-tree", "context-plugin-install.json");

export type PiConfigDirResolver = () => string;

type JsonObject = Record<string, unknown>;

/** Content of a file as it was before this install touched it. */
type PreviousFile = { existed: boolean; content?: string };

type ManifestSkill = {
  name: string;
  dir: string;
  /** Whether the skill directory already existed before this install. */
  dirExisted: boolean;
  file: string;
  /** Hash of the content this install wrote, used to prove we still own it. */
  installedSha256: string;
  /** Whether the user changed the file after this install wrote it. */
  userEdited: boolean;
  previous: PreviousFile;
};

type PiInstallManifest = {
  schemaVersion: 1;
  provider: "pi";
  pluginName: string;
  marketplaceName: string;
  /** Exact package entry this install appended to the settings `packages` array. */
  packageSpec: string;
  /** Whether this install actually added the `packages` entry. */
  packageEntryOwned: boolean;
  configPath: string;
  configFileExisted: boolean;
  /** Whether the settings already had a `packages` key before this install. */
  packagesKeyExisted: boolean;
  skills: ManifestSkill[];
};

/**
 * Raised when the existing settings cannot be understood. The caller writes
 * nothing in that case: an unreadable file is left byte-identical so the user
 * never loses settings to a half-parsed merge.
 */
export class PiConfigError extends Error {
  readonly configPath: string;

  constructor(message: string, configPath: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PiConfigError";
    this.configPath = configPath;
  }
}

export class PiContextIntegrationDriver implements ContextIntegrationProviderDriver {
  readonly provider = "pi" as const;
  readonly executable: string;
  readonly minimumVersion: string;
  readonly payloadLayout = piContextPluginPayloadLayout;
  private readonly resolveConfigDir: PiConfigDirResolver;

  constructor(
    private readonly run: ProviderCommandRunner = defaultProviderCommandRunner,
    options: { executable?: string; minimumVersion?: string; configDir?: string } = {},
  ) {
    this.executable = options.executable ?? "pi";
    this.minimumVersion = options.minimumVersion ?? "1.9.1";
    this.resolveConfigDir = options.configDir ? () => options.configDir as string : () => defaultPiConfigDir();
  }

  probe(_marketplaceName: string, pluginName: string): ProviderPluginProbe {
    const versionResult = safeProviderProbe(() => this.run(this.executable, ["--version"]));
    const version = versionResult ? parseProviderVersion(versionResult.stdout) : null;
    const issues: string[] = [];
    if (!versionResult) issues.push("Pi executable was not found.");
    if (version && semver.lt(version, this.minimumVersion)) {
      issues.push(`Pi ${version} is older than the required ${this.minimumVersion}.`);
    }
    let installedPath: string | null = null;
    try {
      installedPath = this.findInstalledPluginPath(pluginName);
    } catch (error) {
      issues.push(
        error instanceof PiConfigError ? error.message : `Pi settings could not be read: ${messageOf(error)}`,
      );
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
    // Pi exposes extension events as programmatic API hooks (`pi.on(...)`)
    // with no declarative trust or consent surface. First Tree reports the
    // provider-managed state instead of inventing a consent decision.
    return {
      trust: "provider_managed",
      enabled: null,
      source: "provider_managed",
      issues: [],
    };
  }

  validateMarketplace(marketplaceRoot: string): void {
    const pluginRoot = join(marketplaceRoot, "plugins", PI_PLUGIN_DIR_NAME);
    if (!existsSync(pluginRoot)) {
      throw new Error(`The Pi Context Plugin directory is missing from the release payload: ${pluginRoot}`);
    }
    for (const skill of PI_SKILL_NAMES) {
      const skillPath = join(pluginRoot, "skills", skill, "SKILL.md");
      if (!existsSync(skillPath)) {
        throw new Error(`The Pi Context Plugin is missing the ${skill} Skill: ${skillPath}`);
      }
    }
  }

  install(request: ProviderInstallRequest): ProviderPluginProbe {
    this.validateMarketplace(request.marketplaceRoot);
    const pluginRoot = resolve(join(request.marketplaceRoot, "plugins", PI_PLUGIN_DIR_NAME));
    const configDir = resolve(this.resolveConfigDir());
    const configPath = join(configDir, PI_CONFIG_FILENAME);
    // Read first and refuse to write anything when the file does not parse:
    // the merge below must be additive, and a broken file must stay exactly
    // as the user left it.
    const existing = readPiConfig(configPath);
    const packageEntries = readPackageEntries(existing.config, configPath);
    const manifestPath = join(configDir, PI_MANIFEST_RELATIVE_PATH);
    const previousManifest = readInstallManifest(manifestPath);
    const alreadyRegistered = packageEntries.some(
      (entry) => typeof entry === "string" && resolveConfiguredPackageSpec(entry, configDir) === pluginRoot,
    );
    // An entry found already registered belongs to the user unless an earlier
    // install of ours recorded it as ours for this exact spec.
    const packageEntryOwned = !alreadyRegistered || previousManifest?.packageEntryOwned === true;

    const planned = PI_SKILL_NAMES.map((skill) => planSkill(pluginRoot, configDir, skill, previousManifest));
    // Record ownership before mutating anything, so an install interrupted
    // after this point can still be undone by exact record rather than guess.
    writeInstallManifest(manifestPath, {
      schemaVersion: 1,
      provider: "pi",
      pluginName: request.pluginName,
      marketplaceName: request.marketplaceName,
      packageSpec: pluginRoot,
      packageEntryOwned,
      configPath,
      // Keep the ORIGINAL pre-install flags across re-installs, so uninstall
      // still restores the profile to its true starting state.
      configFileExisted: previousManifest?.configFileExisted ?? existing.exists,
      packagesKeyExisted: previousManifest?.packagesKeyExisted ?? Object.hasOwn(existing.config, "packages"),
      skills: planned.map((entry) => entry.skill),
    });

    for (const entry of planned) {
      mkdirSync(entry.skill.dir, { recursive: true });
      // A user edit between installs is theirs now; a re-install must not
      // overwrite it, and uninstall will leave it in place.
      if (!entry.keepExisting) writeFileSync(entry.skill.file, entry.content, "utf8");
    }
    if (!alreadyRegistered) {
      writePiConfig(configPath, { ...existing.config, packages: [...packageEntries, pluginRoot] });
    }

    const result = this.probe(request.marketplaceName, request.pluginName);
    if (!result.installed || !result.enabled) {
      throw new Error("Pi did not report the First Tree Context Plugin as installed and enabled.");
    }
    return result;
  }

  uninstall(request: Omit<ProviderInstallRequest, "marketplaceRoot">): void {
    const probe = this.probe(request.marketplaceName, request.pluginName);
    if (!probe.binaryAvailable) {
      throw new Error("Pi is unavailable, so First Tree cannot verify or remove its user-scope Plugin.");
    }
    const configDir = resolve(this.resolveConfigDir());
    const manifestPath = join(configDir, PI_MANIFEST_RELATIVE_PATH);
    const manifest = readInstallManifest(manifestPath);
    const configPath = manifest?.configPath ?? join(configDir, PI_CONFIG_FILENAME);

    const existing = readPiConfig(configPath);
    const packageEntries = readPackageEntries(existing.config, configPath);
    const remaining = packageEntries.filter((entry) => !isOwnedEntry(entry, manifest, request.pluginName, configDir));
    if (remaining.length !== packageEntries.length) {
      const nextConfig: JsonObject = { ...existing.config };
      // Restore the exact pre-install shape: drop the key this install added,
      // keep an emptied key that already existed.
      if (
        remaining.length === 0 &&
        manifest !== null &&
        manifest.packagesKeyExisted === false &&
        manifest.packageEntryOwned
      ) {
        delete nextConfig.packages;
      } else {
        nextConfig.packages = remaining;
      }
      if (existing.exists && Object.keys(nextConfig).length === 0 && manifest !== null && !manifest.configFileExisted) {
        unlinkSync(configPath);
      } else {
        writePiConfig(configPath, nextConfig);
      }
    }

    // Skills: remove only the files this install wrote, and only while they
    // still hold our content. A directory is removed only when this install
    // created it and nothing else lives in it — never recursively.
    const skills =
      manifest?.skills ?? PI_SKILL_NAMES.map((skill) => legacySkillRecord(configDir, skill, probe.installedPath));
    for (const skill of skills) {
      // The user's edited file is not ours to restore or delete; leave both the
      // file and the directory that holds it untouched.
      if (skill.userEdited) continue;
      if (existsSync(skill.file) && sha256(readFileSync(skill.file)) === skill.installedSha256) {
        if (skill.previous.existed) {
          writeFileSync(skill.file, skill.previous.content ?? "", "utf8");
        } else {
          unlinkSync(skill.file);
        }
      }
      if (!skill.dirExisted && isDirectoryEmpty(skill.dir)) {
        rmdirSync(skill.dir);
      }
    }

    if (existsSync(manifestPath)) {
      unlinkSync(manifestPath);
      const manifestDir = dirname(manifestPath);
      if (isDirectoryEmpty(manifestDir)) rmdirSync(manifestDir);
    }
  }

  private findInstalledPluginPath(pluginName: string): string | null {
    const configDir = resolve(this.resolveConfigDir());
    const configPath = join(configDir, PI_CONFIG_FILENAME);
    const config = readPiConfig(configPath);
    for (const entry of readPackageEntries(config.config, configPath)) {
      if (typeof entry !== "string") continue;
      const absolute = resolveConfiguredPackageSpec(entry, configDir);
      // Exact identity match, never a substring: `first-tree-context-extras`
      // is a different plugin and must not read as this one.
      if (basename(absolute) !== pluginName) continue;
      if (existsSync(absolute)) return absolute;
    }
    return null;
  }
}

export function defaultPiConfigDir(): string {
  const override = process.env.PI_CONFIG_DIR_OVERRIDE;
  if (override?.trim()) return override;
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function readPiConfig(configPath: string): { exists: boolean; config: JsonObject } {
  if (!existsSync(configPath)) return { exists: false, config: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new PiConfigError(`Pi settings ${configPath} is not valid JSON; First Tree left it unchanged.`, configPath, {
      cause: error,
    });
  }
  if (!isJsonObject(parsed)) {
    throw new PiConfigError(
      `Pi settings ${configPath} is not a JSON object; First Tree left it unchanged.`,
      configPath,
    );
  }
  return { exists: true, config: parsed };
}

function readPackageEntries(config: JsonObject, configPath: string): unknown[] {
  const value = config.packages;
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new PiConfigError(
      `Pi settings ${configPath} has a non-array "packages" field; First Tree left it unchanged.`,
      configPath,
    );
  }
  return value;
}

/** Settings record local paths as-is; resolve them against the config dir. */
function resolveConfiguredPackageSpec(spec: string, configDir: string): string {
  return isAbsolute(spec) ? resolve(spec) : resolve(configDir, spec);
}

function isOwnedEntry(
  entry: unknown,
  manifest: PiInstallManifest | null,
  pluginName: string,
  configDir: string,
): boolean {
  if (typeof entry !== "string") return false;
  const normalized = resolveConfiguredPackageSpec(entry, configDir);
  if (manifest !== null) {
    return manifest.packageEntryOwned && normalized === resolve(manifest.packageSpec);
  }
  // Legacy install with no manifest: fall back to a whole-path-component match
  // (`.../plugins/first-tree-context`), still never a substring of the spec.
  return basename(normalized) === pluginName && basename(dirname(normalized)) === "plugins";
}

function planSkill(
  pluginRoot: string,
  configDir: string,
  skill: string,
  previousManifest: PiInstallManifest | null,
): { skill: ManifestSkill; content: string; keepExisting: boolean } {
  const dir = join(configDir, "skills", skill);
  const file = join(dir, "SKILL.md");
  const content = readFileSync(join(pluginRoot, "skills", skill, "SKILL.md"), "utf8");
  const prior = previousManifest?.skills.find((entry) => entry.file === file);
  // A re-install keeps the ORIGINAL pre-install state, so uninstall still
  // restores what the user had before First Tree ever ran here.
  const previous: PreviousFile = prior
    ? prior.previous
    : existsSync(file)
      ? { existed: true, content: readFileSync(file, "utf8") }
      : { existed: false };
  // If the file on disk is no longer what the last install wrote, the user
  // edited it; carry that fact forward so neither a re-install nor uninstall
  // overwrites it.
  const userEdited =
    prior !== undefined && existsSync(file) && sha256(readFileSync(file)) !== prior.installedSha256
      ? true
      : prior?.userEdited === true;
  return {
    content,
    keepExisting: userEdited,
    skill: {
      name: skill,
      dir,
      dirExisted: prior ? prior.dirExisted : existsSync(dir),
      file,
      installedSha256: sha256(content),
      userEdited,
      previous,
    },
  };
}

function legacySkillRecord(configDir: string, skill: string, installedPluginRoot: string | null): ManifestSkill {
  const dir = join(configDir, "skills", skill);
  const file = join(dir, "SKILL.md");
  // Without a manifest, only bytes matching the installed bundle prove ownership.
  const bundledFile = installedPluginRoot === null ? null : join(installedPluginRoot, "skills", skill, "SKILL.md");
  let installedSha256 = "";
  if (existsSync(file) && bundledFile !== null && existsSync(bundledFile)) {
    const content = readFileSync(file);
    const contentSha256 = sha256(content);
    if (contentSha256 === sha256(readFileSync(bundledFile))) installedSha256 = contentSha256;
  }
  return {
    name: skill,
    dir,
    dirExisted: true,
    file,
    installedSha256,
    userEdited: false,
    previous: { existed: false },
  };
}

function writePiConfig(configPath: string, config: JsonObject): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const temporaryPath = `${configPath}.first-tree-${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, configPath);
}

function readInstallManifest(manifestPath: string): PiInstallManifest | null {
  if (!existsSync(manifestPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || parsed.schemaVersion !== 1) return null;
  if (typeof parsed.packageSpec !== "string" || typeof parsed.configPath !== "string") return null;
  if (!Array.isArray(parsed.skills)) return null;
  const skills: ManifestSkill[] = [];
  for (const raw of parsed.skills) {
    if (!isJsonObject(raw)) return null;
    const { name, dir, dirExisted, file, installedSha256, previous } = raw;
    if (typeof name !== "string" || typeof dir !== "string" || typeof file !== "string") return null;
    if (typeof installedSha256 !== "string" || typeof dirExisted !== "boolean") return null;
    if (!isJsonObject(previous) || typeof previous.existed !== "boolean") return null;
    const content = previous.content;
    if (content !== undefined && typeof content !== "string") return null;
    skills.push({
      name,
      dir,
      dirExisted,
      file,
      installedSha256,
      userEdited: raw.userEdited === true,
      previous: content === undefined ? { existed: previous.existed } : { existed: previous.existed, content },
    });
  }
  return {
    schemaVersion: 1,
    provider: "pi",
    pluginName: typeof parsed.pluginName === "string" ? parsed.pluginName : "",
    marketplaceName: typeof parsed.marketplaceName === "string" ? parsed.marketplaceName : "",
    packageSpec: parsed.packageSpec,
    packageEntryOwned: parsed.packageEntryOwned === true,
    configPath: parsed.configPath,
    configFileExisted: parsed.configFileExisted === true,
    packagesKeyExisted: parsed.packagesKeyExisted === true,
    skills,
  };
}

function writeInstallManifest(manifestPath: string, manifest: PiInstallManifest): void {
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDirectoryEmpty(dir: string): boolean {
  if (!existsSync(dir)) return false;
  return readdirSync(dir).length === 0;
}

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
