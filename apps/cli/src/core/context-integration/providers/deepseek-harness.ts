import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import semver from "semver";
import { contextIntegrationMarketplaceSourcePath } from "../installer.js";
import type {
  ContextIntegrationProviderDriver,
  ProviderCommandRunner,
  ProviderHookInspectRequest,
  ProviderHookProbe,
  ProviderInstallRequest,
  ProviderPayloadContext,
  ProviderPluginProbe,
} from "../provider-driver.js";
import { parseProviderVersion } from "../provider-driver.js";
import { emptyContextPluginPayloadLayout } from "./empty-payload-layout.js";
import { defaultProviderCommandRunner, safeProviderProbe } from "./shared.js";

const DSH_PLUGIN_DIR_NAME = "first-tree-context";
const DSH_SKILL_NAMES = ["first-tree", "first-tree-read", "first-tree-write"] as const;
/**
 * dsh (deepseek-harness) discovers Skills from filesystem roots only
 * (verified against dsh 0.2.2-rc.5 `skill-filesystem`): project
 * `.dsh/skills` and `.agents/skills`, the harness home's `skills/`
 * (`$DSH_HOME`, default `~/.dsh`), the shared agents home's `skills/`
 * (`$DSH_AGENTS_HOME`, default `~/.agents`), and custom configured dirs.
 * There is no plugin-package registry to join and no declarative hook
 * surface — command hooks exist only through the optional
 * `@deepseek-ai/dsh-hooks-claude-code` bridge plugin wired in a user's own
 * `cordis.patch.yml`, which is provider-owned consent First Tree must not
 * write to. So the BYO install projects the thin-loader Skills into the
 * harness home's `skills/` (the user-dsh discovery root, rank above the
 * shared agents root) and activation stays Skill-driven.
 */
const DSH_MANIFEST_RELATIVE_PATH = join(".first-tree", "context-plugin-install.json");

export type DshConfigDirResolver = () => string;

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

type DshInstallManifest = {
  schemaVersion: 1;
  provider: "deepseek-harness";
  pluginName: string;
  marketplaceName: string;
  /** The skills root this install projected into. */
  skillsRoot: string;
  /** Whether the skills root directory already existed before this install. */
  skillsRootExisted: boolean;
  skills: ManifestSkill[];
};

export class DshContextIntegrationDriver implements ContextIntegrationProviderDriver {
  readonly provider = "deepseek-harness" as const;
  readonly executable: string;
  readonly minimumVersion: string;
  readonly payloadLayout = emptyContextPluginPayloadLayout;
  private readonly resolveConfigDir: DshConfigDirResolver;

  constructor(
    private readonly run: ProviderCommandRunner = defaultProviderCommandRunner,
    options: { executable?: string; minimumVersion?: string; configDir?: string } = {},
  ) {
    this.executable = options.executable ?? "dsh";
    this.minimumVersion = options.minimumVersion ?? "0.2.2-rc.5";
    this.resolveConfigDir = options.configDir ? () => options.configDir as string : () => defaultDshHome();
  }

  resolvePayloadContext(pluginName: string): ProviderPayloadContext | null {
    if (pluginName !== DSH_PLUGIN_DIR_NAME) return null;
    const configDir = resolve(this.resolveConfigDir());
    const skillsRoot = join(configDir, "skills");
    if (!existsSync(skillsRoot)) return null;
    const manifest = readInstallManifest(join(configDir, DSH_MANIFEST_RELATIVE_PATH));
    if (!manifest || manifest.pluginName !== DSH_PLUGIN_DIR_NAME) return null;
    return {
      payloadRoot: skillsRoot,
      handoffRoot: configDir,
      ownedFiles: manifest.skills.map((skill) => relative(skillsRoot, skill.file)),
    };
  }

  probe(_marketplaceName: string, pluginName: string): ProviderPluginProbe {
    const versionResult = safeProviderProbe(() => this.run(this.executable, ["--version"]));
    const version = versionResult ? parseProviderVersion(versionResult.stdout) : null;
    const issues: string[] = [];
    if (!versionResult) issues.push("The deepseek-harness (dsh) executable was not found.");
    if (version && semver.lt(version, this.minimumVersion)) {
      issues.push(`deepseek-harness (dsh) ${version} is older than the required ${this.minimumVersion}.`);
    }
    let installedPath: string | null = null;
    try {
      installedPath = this.findInstalledPluginPath(pluginName);
    } catch (error) {
      issues.push(`The deepseek-harness skills directory could not be read: ${messageOf(error)}`);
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
    // dsh has no declarative hook trust surface of its own: command hooks run
    // only through the optional `@deepseek-ai/dsh-hooks-claude-code` bridge
    // plugin, which each user wires into their own `cordis.patch.yml`. First
    // Tree reports the provider-managed state instead of inventing a consent
    // decision or writing into that patch file.
    return {
      trust: "provider_managed",
      enabled: null,
      source: "provider_managed",
      issues: [],
    };
  }

  validateMarketplace(marketplaceRoot: string): void {
    const pluginRoot = join(marketplaceRoot, "plugins", DSH_PLUGIN_DIR_NAME);
    if (!existsSync(pluginRoot)) {
      throw new Error(
        `The deepseek-harness Context Plugin directory is missing from the release payload: ${pluginRoot}`,
      );
    }
    for (const skill of DSH_SKILL_NAMES) {
      const skillPath = join(pluginRoot, "skills", skill, "SKILL.md");
      if (!existsSync(skillPath)) {
        throw new Error(`The deepseek-harness Context Plugin is missing the ${skill} Skill: ${skillPath}`);
      }
    }
  }

  install(request: ProviderInstallRequest): ProviderPluginProbe {
    this.validateMarketplace(request.marketplaceRoot);
    const pluginRoot = resolve(join(request.marketplaceRoot, "plugins", DSH_PLUGIN_DIR_NAME));
    const configDir = resolve(this.resolveConfigDir());
    const manifestPath = join(configDir, DSH_MANIFEST_RELATIVE_PATH);
    const previousManifest = readInstallManifest(manifestPath);

    const planned = DSH_SKILL_NAMES.map((skill) => planSkill(pluginRoot, configDir, skill, previousManifest));
    // Record ownership before mutating anything, so an install interrupted
    // after this point can still be undone by exact record rather than guess.
    writeInstallManifest(manifestPath, {
      schemaVersion: 1,
      provider: "deepseek-harness",
      pluginName: request.pluginName,
      marketplaceName: request.marketplaceName,
      skillsRoot: configDir,
      skillsRootExisted: previousManifest?.skillsRootExisted ?? existsSync(configDir),
      skills: planned.map((entry) => entry.skill),
    });

    for (const entry of planned) {
      mkdirSync(entry.skill.dir, { recursive: true });
      // A user edit between installs is theirs now; a re-install must not
      // overwrite it, and uninstall will leave it in place.
      if (!entry.keepExisting) writeFileSync(entry.skill.file, entry.content, "utf8");
    }

    const result = this.probe(request.marketplaceName, request.pluginName);
    if (!result.installed || !result.enabled) {
      throw new Error("deepseek-harness did not report the First Tree Context Plugin as installed and enabled.");
    }
    return result;
  }

  uninstall(request: Omit<ProviderInstallRequest, "marketplaceRoot">): void {
    const probe = this.probe(request.marketplaceName, request.pluginName);
    if (!probe.binaryAvailable) {
      throw new Error(
        "deepseek-harness (dsh) is unavailable, so First Tree cannot verify or remove its projected Skills.",
      );
    }
    const configDir = resolve(this.resolveConfigDir());
    const manifestPath = join(configDir, DSH_MANIFEST_RELATIVE_PATH);
    const manifest = readInstallManifest(manifestPath);

    // Skills: remove only the files this install wrote, and only while they
    // still hold our content. A directory is removed only when this install
    // created it and nothing else lives in it — never recursively.
    const skills = manifest?.skills ?? legacySkillRecords(configDir);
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
    if (pluginName !== DSH_PLUGIN_DIR_NAME) return null;
    const configDir = resolve(this.resolveConfigDir());
    const skillsRoot = join(configDir, "skills");
    if (!existsSync(skillsRoot)) return null;
    const manifest = readInstallManifest(join(configDir, DSH_MANIFEST_RELATIVE_PATH));
    if (!manifest || manifest.pluginName !== pluginName) return null;
    for (const skill of DSH_SKILL_NAMES) {
      const recorded = manifest.skills.find((entry) => entry.name === skill);
      if (!recorded || !existsSync(join(skillsRoot, skill, "SKILL.md"))) return null;
    }
    return skillsRoot;
  }
}

export function defaultDshHome(): string {
  const override = process.env.DSH_CONFIG_DIR_OVERRIDE;
  if (override?.trim()) return override;
  return process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
}

function planSkill(
  pluginRoot: string,
  configDir: string,
  skill: string,
  previousManifest: DshInstallManifest | null,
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

function legacySkillRecords(configDir: string): ManifestSkill[] {
  const bundledSkillsRoot = join(
    contextIntegrationMarketplaceSourcePath("deepseek-harness"),
    "plugins",
    DSH_PLUGIN_DIR_NAME,
    "skills",
  );
  return DSH_SKILL_NAMES.map((skill) => {
    const dir = join(configDir, "skills", skill);
    const file = join(dir, "SKILL.md");
    const bundledPath = join(bundledSkillsRoot, skill, "SKILL.md");
    // No manifest means no recorded hash. Only byte equality with the current
    // release's projected Skill proves ownership; a matching frontmatter name
    // is user content, never sufficient evidence to delete a file.
    let installedSha256 = "";
    if (existsSync(file) && existsSync(bundledPath)) {
      const current = sha256(readFileSync(file));
      if (current === sha256(readFileSync(bundledPath))) installedSha256 = current;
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
  });
}

function readInstallManifest(manifestPath: string): DshInstallManifest | null {
  if (!existsSync(manifestPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || parsed.schemaVersion !== 1 || parsed.provider !== "deepseek-harness") return null;
  if (typeof parsed.skillsRoot !== "string") return null;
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
    provider: "deepseek-harness",
    pluginName: typeof parsed.pluginName === "string" ? parsed.pluginName : "",
    marketplaceName: typeof parsed.marketplaceName === "string" ? parsed.marketplaceName : "",
    skillsRoot: parsed.skillsRoot,
    skillsRootExisted: parsed.skillsRootExisted === true,
    skills,
  };
}

function writeInstallManifest(manifestPath: string, manifest: DshInstallManifest): void {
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
