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
import { fileURLToPath } from "node:url";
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

const OPENCODE_PLUGIN_DIR_NAME = "first-tree-context";
const OPENCODE_SKILL_NAMES = ["first-tree", "first-tree-read", "first-tree-write"] as const;
const OPENCODE_CONFIG_FILENAME = "opencode.json";
/**
 * Ownership record for one install. A manifest is the only source of truth for
 * what uninstall may remove: an entry, a file, or a directory this install
 * created — never anything inferred from a name match.
 *
 * It lives next to the config (`<configDir>/.first-tree/`), so the record that
 * describes an install travels with the directory it mutated.
 */
const OPENCODE_MANIFEST_RELATIVE_PATH = join(".first-tree", "context-plugin-install.json");

export type OpenCodeConfigDirResolver = () => string;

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

type OpenCodeInstallManifest = {
  schemaVersion: 1;
  provider: "opencode";
  pluginName: string;
  marketplaceName: string;
  /** Exact plugin spec entry this install appended to the singular `plugin` array. */
  pluginSpec: string;
  /**
   * Exact entry representation First Tree wrote (e.g. string vs tuple with options).
   * Used to ensure uninstall only removes the entry if it hasn't been modified by user.
   */
  writtenEntry?: unknown;
  /**
   * Whether this install actually added the `plugin` entry. A user entry that
   * already registered the same spec is theirs, and uninstall must keep it.
   */
  pluginEntryOwned: boolean;
  configPath: string;
  configFileExisted: boolean;
  /** Whether the config already had a `plugin` key before this install. */
  pluginKeyExisted: boolean;
  skills: ManifestSkill[];
};

/**
 * Raised when the existing config cannot be understood. The caller writes
 * nothing in that case: an unreadable file is left byte-identical so the user
 * never loses settings to a half-parsed merge.
 */
export class OpenCodeConfigError extends Error {
  readonly configPath: string;

  constructor(message: string, configPath: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OpenCodeConfigError";
    this.configPath = configPath;
  }
}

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
    const issues: string[] = [];
    if (!versionResult) issues.push("OpenCode executable was not found.");
    if (version && semver.lt(version, this.minimumVersion)) {
      issues.push(`OpenCode ${version} is older than the required ${this.minimumVersion}.`);
    }
    // OpenCode 1.18.7 reads the SINGULAR `plugin` field (config/config.ts
    // resolveLoadedPlugins). A `plugins` array is never loaded, so probing it
    // would report an install that registers nothing.
    let installedPath: string | null = null;
    try {
      installedPath = this.findInstalledPluginPath(pluginName);
    } catch (error) {
      issues.push(
        error instanceof OpenCodeConfigError ? error.message : `OpenCode config could not be read: ${messageOf(error)}`,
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
    const pluginRoot = join(marketplaceRoot, "plugins", OPENCODE_PLUGIN_DIR_NAME);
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
    const pluginRoot = resolve(join(request.marketplaceRoot, "plugins", OPENCODE_PLUGIN_DIR_NAME));
    const configDir = resolve(this.resolveConfigDir());
    const configPath = join(configDir, OPENCODE_CONFIG_FILENAME);
    // Read first and refuse to write anything when the file does not parse:
    // the merge below must be additive, and a broken file must stay exactly
    // as the user left it.
    const existing = readOpenCodeConfig(configPath);
    const pluginEntries = readPluginEntries(existing.config, configPath);
    const manifestPath = join(configDir, OPENCODE_MANIFEST_RELATIVE_PATH);
    const previousManifest = readInstallManifest(manifestPath);
    const matchingTargetEntry = pluginEntries.find((entry) => {
      const identity = pluginSpecIdentity(entry);
      return identity !== null && normalizePluginSpec(identity, configDir) === pluginRoot;
    });
    const alreadyRegistered = matchingTargetEntry !== undefined;
    // Determine ownership for target entry:
    // If target was already registered before this install:
    // It is ONLY owned if previousManifest was installed against the same pluginRoot AND recorded it as owned AND the entry hasn't been edited into something else.
    const isTargetSameAsPreviousOwned =
      previousManifest?.pluginEntryOwned === true &&
      resolve(previousManifest.pluginSpec) === pluginRoot &&
      (previousManifest.writtenEntry === undefined || isEntryIdentical(matchingTargetEntry, previousManifest.writtenEntry));
    const targetEntryOwned = alreadyRegistered ? isTargetSameAsPreviousOwned : true;

    // A re-install from a different payload must only remove the previous entry
    // IF the previous install actually owned it AND it still matches what was written.
    const shouldRemovePrevious =
      previousManifest !== null &&
      previousManifest.pluginEntryOwned &&
      resolve(previousManifest.pluginSpec) !== pluginRoot;

    const withoutPrevious = shouldRemovePrevious
      ? pluginEntries.filter(
          (entry) =>
            !(
              normalizePluginSpec(pluginSpecIdentity(entry) ?? "", configDir) === resolve(previousManifest.pluginSpec) &&
              (previousManifest.writtenEntry === undefined || isEntryIdentical(entry, previousManifest.writtenEntry))
            ),
        )
      : pluginEntries;
    const planned = OPENCODE_SKILL_NAMES.map((skill) => planSkill(pluginRoot, configDir, skill, previousManifest));
    // Record ownership before mutating anything, so an install interrupted
    // after this point can still be undone by exact record rather than guess.
    writeInstallManifest(manifestPath, {
      schemaVersion: 1,
      provider: "opencode",
      pluginName: request.pluginName,
      marketplaceName: request.marketplaceName,
      pluginSpec: pluginRoot,
      writtenEntry: pluginRoot,
      // An entry we found already registered belongs to the user unless an
      // earlier install of ours recorded it as ours for this exact spec/entry.
      pluginEntryOwned: targetEntryOwned,
      configPath,
      // Keep the ORIGINAL pre-install flags across re-installs, so uninstall
      // still restores the profile to its true starting state.
      configFileExisted: previousManifest?.configFileExisted ?? existing.exists,
      pluginKeyExisted: previousManifest?.pluginKeyExisted ?? Object.hasOwn(existing.config, "plugin"),
      skills: planned.map((entry) => entry.skill),
    });

    for (const entry of planned) {
      mkdirSync(entry.skill.dir, { recursive: true });
      // A user edit between installs is theirs now; a re-install must not
      // overwrite it, and uninstall will leave it in place.
      if (!entry.keepExisting) writeFileSync(entry.skill.file, entry.content, "utf8");
    }
    if (withoutPrevious.length !== pluginEntries.length || !alreadyRegistered) {
      const nextPlugin = alreadyRegistered ? withoutPrevious : [...withoutPrevious, pluginRoot];
      writeOpenCodeConfig(configPath, { ...existing.config, plugin: nextPlugin });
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
    const configDir = resolve(this.resolveConfigDir());
    const manifestPath = join(configDir, OPENCODE_MANIFEST_RELATIVE_PATH);
    const manifest = readInstallManifest(manifestPath);
    const configPath = manifest?.configPath ?? join(configDir, OPENCODE_CONFIG_FILENAME);

    const existing = readOpenCodeConfig(configPath);
    const pluginEntries = readPluginEntries(existing.config, configPath);
    const remaining = pluginEntries.filter((entry) => !isOwnedEntry(entry, manifest, request.pluginName, configDir));
    if (remaining.length !== pluginEntries.length) {
      const nextConfig: JsonObject = { ...existing.config };
      // Restore the exact pre-install shape: drop the key this install added,
      // keep an emptied key that already existed.
      if (
        remaining.length === 0 &&
        manifest !== null &&
        manifest.pluginKeyExisted === false &&
        manifest.pluginEntryOwned
      ) {
        delete nextConfig.plugin;
      } else {
        nextConfig.plugin = remaining;
      }
      if (existing.exists && Object.keys(nextConfig).length === 0 && manifest !== null && !manifest.configFileExisted) {
        unlinkSync(configPath);
      } else {
        writeOpenCodeConfig(configPath, nextConfig);
      }
    }

    // Skills: remove only the files this install wrote, and only while they
    // still hold our content. A directory is removed only when this install
    // created it and nothing else lives in it — never recursively.
    const skills = manifest?.skills ?? OPENCODE_SKILL_NAMES.map((skill) => legacySkillRecord(configDir, skill));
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
    const configPath = join(configDir, OPENCODE_CONFIG_FILENAME);
    const config = readOpenCodeConfig(configPath);
    for (const entry of readPluginEntries(config.config, configPath)) {
      const identity = pluginSpecIdentity(entry);
      if (identity === null) continue;
      const absolute = normalizePluginSpec(identity, configDir);
      // Exact identity match, never a substring: `first-tree-context-extras`
      // is a different plugin and must not read as this one.
      if (basename(absolute) !== pluginName) continue;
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

function readOpenCodeConfig(configPath: string): { exists: boolean; config: JsonObject } {
  if (!existsSync(configPath)) return { exists: false, config: {} };
  const source = readFileSync(configPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(source));
  } catch (error) {
    throw new OpenCodeConfigError(
      `OpenCode config ${configPath} is not valid JSON; First Tree left it unchanged.`,
      configPath,
      { cause: error },
    );
  }
  if (!isJsonObject(parsed)) {
    throw new OpenCodeConfigError(
      `OpenCode config ${configPath} is not a JSON object; First Tree left it unchanged.`,
      configPath,
    );
  }
  return { exists: true, config: parsed };
}

function readPluginEntries(config: JsonObject, configPath: string): unknown[] {
  const value = config.plugin;
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new OpenCodeConfigError(
      `OpenCode config ${configPath} has a non-array "plugin" field; First Tree left it unchanged.`,
      configPath,
    );
  }
  return value;
}

/** The load identity of a plugin spec: a bare string, or a `[spec, options]` tuple. */
function pluginSpecIdentity(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry) && typeof entry[0] === "string") return entry[0];
  return null;
}

function normalizePluginSpec(spec: string, configDir: string): string {
  const withoutUrl = spec.startsWith("file://") ? fileURLToPathSafe(spec) : spec;
  return isAbsolute(withoutUrl) ? resolve(withoutUrl) : resolve(configDir, withoutUrl);
}

function fileURLToPathSafe(spec: string): string {
  try {
    return fileURLToPath(spec);
  } catch {
    return spec;
  }
}

function isOwnedEntry(
  entry: unknown,
  manifest: OpenCodeInstallManifest | null,
  pluginName: string,
  configDir: string,
): boolean {
  const identity = pluginSpecIdentity(entry);
  if (identity === null) return false;
  const normalized = normalizePluginSpec(identity, configDir);
  if (manifest !== null) {
    if (!manifest.pluginEntryOwned || normalized !== resolve(manifest.pluginSpec)) {
      return false;
    }
    // If manifest recorded the exact written entry, verify that entry hasn't been edited
    // (e.g. user changed string to tuple with options, or changed options).
    if (manifest.writtenEntry !== undefined && !isEntryIdentical(entry, manifest.writtenEntry)) {
      return false;
    }
    return true;
  }
  // Legacy install with no manifest: fall back to a whole-path-component match
  // (`.../plugins/first-tree-context`), still never a substring of the spec.
  return basename(normalized) === pluginName && basename(dirname(normalized)) === "plugins";
}

function isEntryIdentical(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => isEntryIdentical(item, b[i]));
  }
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const keysA = Object.keys(a as Record<string, unknown>);
    const keysB = Object.keys(b as Record<string, unknown>);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => isEntryIdentical((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

function planSkill(
  pluginRoot: string,
  configDir: string,
  skill: string,
  previousManifest: OpenCodeInstallManifest | null,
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

function legacySkillRecord(configDir: string, skill: string): ManifestSkill {
  const dir = join(configDir, "skills", skill);
  const file = join(dir, "SKILL.md");
  // No manifest means no recorded hash, so ownership has to be provable some
  // other way: only a file whose frontmatter names this exact skill counts.
  let installedSha256 = "";
  if (existsSync(file)) {
    const content = readFileSync(file, "utf8");
    if (new RegExp(`^name:\\s*${escapeRegExp(skill)}\\s*$`, "mu").test(content)) installedSha256 = sha256(content);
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function writeOpenCodeConfig(configPath: string, config: JsonObject): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const temporaryPath = `${configPath}.first-tree-${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, configPath);
}

function readInstallManifest(manifestPath: string): OpenCodeInstallManifest | null {
  if (!existsSync(manifestPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || parsed.schemaVersion !== 1) return null;
  if (typeof parsed.pluginSpec !== "string" || typeof parsed.configPath !== "string") return null;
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
    provider: "opencode",
    pluginName: typeof parsed.pluginName === "string" ? parsed.pluginName : "",
    marketplaceName: typeof parsed.marketplaceName === "string" ? parsed.marketplaceName : "",
    pluginSpec: parsed.pluginSpec,
    writtenEntry: parsed.writtenEntry,
    pluginEntryOwned: parsed.pluginEntryOwned === true,
    configPath: parsed.configPath,
    configFileExisted: parsed.configFileExisted === true,
    pluginKeyExisted: parsed.pluginKeyExisted === true,
    skills,
  };
}

function writeInstallManifest(manifestPath: string, manifest: OpenCodeInstallManifest): void {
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

/**
 * Strip JSONC comments and trailing commas so `JSON.parse` can read a config
 * that a human edited. A character scanner is required rather than regexes: a
 * regex cannot tell a `//` inside a string (a URL, a base path) from a real
 * comment, and the previous version missed a `//` that opened its own line
 * because it only matched when preceded by a non-quote, non-colon character.
 */
function stripJsonComments(source: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] as string;
    const next = source[index + 1];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index += 1;
      continue;
    }
    // Trailing commas are legal JSONC and common after an edit, but only the
    // comma that sits outside a string directly before `}`/`]` may go: a comma
    // inside a string value is content and must survive byte-for-byte.
    if (char === ",") {
      let lookahead = index + 1;
      while (
        lookahead < source.length &&
        (source[lookahead] === " " ||
          source[lookahead] === "\t" ||
          source[lookahead] === "\r" ||
          source[lookahead] === "\n")
      ) {
        lookahead += 1;
      }
      if (source[lookahead] === "}" || source[lookahead] === "]") continue;
    }
    out += char;
  }
  return out;
}
