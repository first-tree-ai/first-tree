import { createHash } from "node:crypto";
import { chmodSync, lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ContextIntegrationProvider } from "@first-tree/shared";
import { renderCliInvocation } from "../posix-shell.js";
import { resolveCliInvocation } from "../supervisor/shared.js";
import type { ResolvedBinary } from "../supervisor/types.js";
import type {
  ContextIntegrationProviderDriver,
  ContextPluginPayloadLayout,
  ProviderPayloadContext,
  ProviderPluginProbe,
} from "./provider-driver.js";
import { type ContextIntegrationRelease, providerPluginRoot } from "./release.js";

const LAUNCHER_PATHS = ["bin/context-session-start"] as const;
const HOOK_PATH = "hooks/hooks.json";

/** Layout shared by the providers whose payload ships the launcher and hook files. */
export const standardContextPluginPayloadLayout: ContextPluginPayloadLayout = {
  executablePaths: LAUNCHER_PATHS,
  hookPaths: [HOOK_PATH],
};

export function contextPluginPayloadLayout(driver: ContextIntegrationProviderDriver): ContextPluginPayloadLayout {
  return driver.payloadLayout ?? standardContextPluginPayloadLayout;
}

export function materializeContextPluginPayload(
  pluginRoot: string,
  adapterDigest: string,
  layout: ContextPluginPayloadLayout,
  invocation: ResolvedBinary = resolveCliInvocation(),
): string {
  const renderedInvocation = renderCliInvocation(invocation);
  for (const name of layout.executablePaths) {
    const launcherPath = join(pluginRoot, name);
    const launcher = readFileSync(launcherPath);
    writeFileSync(launcherPath, materializedFile(name, launcher, adapterDigest, renderedInvocation, layout), {
      mode: 0o700,
    });
    chmodSync(launcherPath, 0o700);
  }

  for (const name of layout.hookPaths) {
    const hookPath = join(pluginRoot, name);
    const temporary = `${hookPath}.tmp`;
    const hook = readFileSync(hookPath);
    writeFileSync(temporary, materializedFile(name, hook, adapterDigest, renderedInvocation, layout), {
      mode: 0o600,
    });
    renameSync(temporary, hookPath);
  }

  for (const skillPath of normalizedFiles(join(pluginRoot, "skills"))) {
    if (!skillPath.endsWith(".md")) continue;
    writeFileSync(
      skillPath,
      materializedFile(
        relative(pluginRoot, skillPath).split("\\").join("/"),
        readFileSync(skillPath),
        adapterDigest,
        renderedInvocation,
        layout,
      ),
    );
  }
  return renderedInvocation;
}

/**
 * Proves that the stable, materialized Plugin source is exactly the current
 * embedded release after applying the two machine-specific substitutions.
 */
export function verifyMaterializedContextPlugin(
  pluginRoot: string,
  release: ContextIntegrationRelease,
  provider: ContextIntegrationProvider,
  renderedInvocation: string,
  layout: ContextPluginPayloadLayout,
): string {
  assertPathsExecutable(pluginRoot, layout.executablePaths);
  const releaseRoot = providerPluginRoot(release.root, provider);
  const releaseFiles = normalizedFiles(releaseRoot);
  const materializedFiles = normalizedFiles(pluginRoot);
  const releaseNames = releaseFiles.map((path) => relative(releaseRoot, path).split("\\").join("/"));
  const materializedNames = materializedFiles.map((path) => relative(pluginRoot, path).split("\\").join("/"));
  if (JSON.stringify(materializedNames) !== JSON.stringify(releaseNames)) {
    throw new Error("The materialized Context Plugin file set does not match the current First Tree release.");
  }

  const adapterDigest = release.manifest.providers[provider].adapterDigest;
  for (let index = 0; index < releaseFiles.length; index += 1) {
    const name = releaseNames[index] ?? "";
    const expected = materializedFile(
      name,
      readFileSync(releaseFiles[index] ?? ""),
      adapterDigest,
      renderedInvocation,
      layout,
    );
    const actual = readFileSync(materializedFiles[index] ?? "");
    if (!actual.equals(expected)) {
      throw new Error(`The materialized Context Plugin payload differs from the current release at ${name}.`);
    }
  }
  return contextPluginTreeDigest(pluginRoot);
}

/**
 * Proves that the provider-owned cache contains the same complete payload that
 * First Tree just materialized and verified.
 */
export function verifyProviderInstalledContextPlugin(
  probe: ProviderPluginProbe,
  expectedDigest: string,
  layout?: ContextPluginPayloadLayout,
): void;
export function verifyProviderInstalledContextPlugin(
  probe: ProviderPluginProbe,
  verifiedSourceRoot: string,
  expectedDigest: string,
  payloadContext: ProviderPayloadContext,
  layout?: ContextPluginPayloadLayout,
): void;
export function verifyProviderInstalledContextPlugin(
  probe: ProviderPluginProbe,
  expectedDigestOrSourceRoot: string,
  maybeExpectedDigestOrLayout?: string | ContextPluginPayloadLayout,
  maybePayloadContext?: ProviderPayloadContext,
  maybeLayout?: ContextPluginPayloadLayout,
): void {
  const verifiedSourceRoot = typeof maybeExpectedDigestOrLayout === "string" ? expectedDigestOrSourceRoot : null;
  const expectedDigest =
    typeof maybeExpectedDigestOrLayout === "string" ? maybeExpectedDigestOrLayout : expectedDigestOrSourceRoot;
  const payloadContext = maybePayloadContext;
  const layout =
    (typeof maybeExpectedDigestOrLayout === "object" ? maybeExpectedDigestOrLayout : maybeLayout) ??
    standardContextPluginPayloadLayout;
  if (!probe.installedPath) {
    throw new Error("The provider did not expose a verifiable installed Context Plugin path.");
  }
  if (verifiedSourceRoot !== null && payloadContext) {
    verifyOwnedInstalledFiles(probe, verifiedSourceRoot, payloadContext);
    return;
  }
  if (verifiedSourceRoot !== null) {
    throw new Error("The provider did not expose a verifiable First Tree-owned payload inside its install path.");
  }
  assertPathsExecutable(probe.installedPath, layout.executablePaths);
  const actualDigest = contextPluginTreeDigest(probe.installedPath);
  if (actualDigest !== expectedDigest) {
    throw new Error("The provider-installed Context Plugin payload does not match the current First Tree release.");
  }
}

/**
 * Proves byte-for-byte that exactly the files the provider reported as
 * First Tree-owned still match the verified stable payload. The provider-owned
 * root may legitimately contain user files, so the whole tree is never hashed
 * and unowned entries are never read or modified.
 */
function verifyOwnedInstalledFiles(
  probe: ProviderPluginProbe,
  verifiedSourceRoot: string,
  payloadContext: ProviderPayloadContext,
): void {
  if (!payloadContext || payloadContext.payloadRoot !== probe.installedPath || payloadContext.ownedFiles.length === 0) {
    throw new Error("The provider did not expose a verifiable First Tree-owned payload inside its install path.");
  }
  for (const name of payloadContext.ownedFiles) {
    const installedPath = join(payloadContext.payloadRoot, name);
    const stat = lstatSync(installedPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`The provider-installed Context Plugin payload is missing at ${name}.`);
    }
    if (!readFileSync(installedPath).equals(readFileSync(join(verifiedSourceRoot, "skills", name)))) {
      throw new Error("The provider-installed Context Plugin payload does not match the current First Tree release.");
    }
  }
}

export function inspectContextPluginPayload(
  driver: ContextIntegrationProviderDriver,
  probe: ProviderPluginProbe,
  stablePluginRoot: string,
  release: ContextIntegrationRelease,
  provider: ContextIntegrationProvider,
  renderedInvocation: string | undefined,
  payloadContext?: ProviderPayloadContext | null,
): string[] {
  if (!probe.installed || !probe.enabled) return [];
  if (!renderedInvocation) {
    return ["The Context Plugin install manifest does not record its materialized CLI invocation."];
  }
  try {
    verifyStableAdapterMarketplace(stablePluginRoot, release, provider);
    const layout = contextPluginPayloadLayout(driver);
    const expectedDigest = verifyMaterializedContextPlugin(
      stablePluginRoot,
      release,
      provider,
      renderedInvocation,
      layout,
    );
    if (payloadContext) {
      verifyProviderInstalledContextPlugin(probe, stablePluginRoot, expectedDigest, payloadContext, layout);
    } else {
      verifyProviderInstalledContextPlugin(probe, expectedDigest, layout);
    }
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

function verifyStableAdapterMarketplace(
  stablePluginRoot: string,
  release: ContextIntegrationRelease,
  provider: ContextIntegrationProvider,
): void {
  const stableRoot = dirname(dirname(stablePluginRoot));
  const releaseRoot = join(release.root, provider);
  const pluginPrefix = "plugins/first-tree-context/";
  const releaseFiles = normalizedFiles(releaseRoot).filter(
    (path) => !relative(releaseRoot, path).split("\\").join("/").startsWith(pluginPrefix),
  );
  const stableFiles = normalizedFiles(stableRoot).filter(
    (path) => !relative(stableRoot, path).split("\\").join("/").startsWith(pluginPrefix),
  );
  const releaseNames = releaseFiles.map((path) => relative(releaseRoot, path).split("\\").join("/"));
  const stableNames = stableFiles.map((path) => relative(stableRoot, path).split("\\").join("/"));
  if (JSON.stringify(releaseNames) !== JSON.stringify(stableNames)) {
    throw new Error("The stable Context adapter marketplace file set does not match the current release.");
  }
  for (let index = 0; index < releaseFiles.length; index += 1) {
    if (!readFileSync(releaseFiles[index] ?? "").equals(readFileSync(stableFiles[index] ?? ""))) {
      throw new Error(`The stable Context adapter marketplace differs at ${releaseNames[index] ?? "unknown"}.`);
    }
  }
}

export function contextPluginTreeDigest(root: string): string {
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Context Plugin payload root is not a real directory: ${root}`);
  }
  const hash = createHash("sha256");
  for (const path of normalizedFiles(root)) {
    hash.update(relative(root, path).split("\\").join("/"));
    hash.update("\0");
    hash.update(readFileSync(path));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

function assertPathsExecutable(pluginRoot: string, paths: readonly string[]): void {
  for (const name of paths) {
    const launcherPath = join(pluginRoot, name);
    const launcher = lstatSync(launcherPath);
    if (!launcher.isFile() || launcher.isSymbolicLink() || (launcher.mode & 0o100) === 0) {
      throw new Error(`Context Plugin launcher is not an executable regular file: ${launcherPath}`);
    }
  }
}

function materializedFile(
  name: string,
  content: Buffer,
  adapterDigest: string,
  renderedInvocation: string,
  layout: ContextPluginPayloadLayout,
): Buffer {
  if ((layout.executablePaths as readonly string[]).includes(name)) {
    const rendered = content.toString("utf8").replace("__FIRST_TREE_INVOCATION__", renderedInvocation);
    if (rendered.includes("__FIRST_TREE_INVOCATION__")) {
      throw new Error("Context integration launcher contains an unresolved CLI placeholder.");
    }
    return Buffer.from(rendered);
  }
  if ((layout.hookPaths as readonly string[]).includes(name)) {
    const rendered = content.toString("utf8").replaceAll("__ADAPTER_DIGEST__", adapterDigest);
    if (rendered.includes("__ADAPTER_DIGEST__")) {
      throw new Error("Context integration hook contains an unresolved adapter identity placeholder.");
    }
    return Buffer.from(rendered);
  }
  if (name.startsWith("skills/") && name.endsWith(".md")) {
    const rendered = content.toString("utf8").replaceAll("__FIRST_TREE_SKILL_INVOCATION__", renderedInvocation);
    if (rendered.includes("__FIRST_TREE_SKILL_INVOCATION__")) {
      throw new Error(`Context integration Skill contains an unresolved CLI placeholder at ${name}.`);
    }
    return Buffer.from(rendered);
  }
  return content;
}

function normalizedFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory).sort()) {
      const path = join(directory, entry);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`Context Plugin payload contains a symbolic link: ${path}`);
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) files.push(path);
      else throw new Error(`Context Plugin payload contains an unsupported entry: ${path}`);
    }
  };
  visit(root);
  return files;
}
