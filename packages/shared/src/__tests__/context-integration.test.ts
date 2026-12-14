import { describe, expect, it } from "vitest";
import {
  contextIntegrationConfigSchema,
  contextIntegrationInstallJournalSchema,
  contextIntegrationInstallManifestSchema,
  contextIntegrationReleaseManifestSchema,
  contextSkillLoadResponseSchema,
  legacyContextIntegrationConfigSchema,
} from "../index.js";

const DIGEST = `sha256:${"a".repeat(64)}`;

describe("context integration contracts", () => {
  it("parses global and directory Team grants", () => {
    const parsed = contextIntegrationConfigSchema.parse({
      schemaVersion: 3,
      grants: [
        {
          provider: "codex",
          organizationId: "org_acme",
          activationScope: { kind: "directory", root: "/work/payments" },
        },
        {
          provider: "claude-code",
          organizationId: "org_acme",
          activationScope: { kind: "global" },
        },
      ],
    });
    expect(parsed.grants).toHaveLength(2);
  });

  it("rejects unsupported providers", () => {
    expect(
      contextIntegrationConfigSchema.safeParse({
        schemaVersion: 3,
        grants: [
          {
            provider: "remote",
            organizationId: "org_acme",
            activationScope: { kind: "global" },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("allows multiple Teams at the same activation scope", () => {
    const grants = [
      { provider: "codex", organizationId: "org_a", activationScope: { kind: "global" } },
      { provider: "codex", organizationId: "org_b", activationScope: { kind: "global" } },
    ];
    expect(contextIntegrationConfigSchema.safeParse({ schemaVersion: 3, grants }).success).toBe(true);
  });

  it("rejects duplicate provider + Team + activation scope identities", () => {
    expect(
      contextIntegrationConfigSchema.safeParse({
        schemaVersion: 3,
        grants: [
          { provider: "codex", organizationId: "org_a", activationScope: { kind: "global" } },
          { provider: "codex", organizationId: "org_a", activationScope: { kind: "global" } },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects a legacy migration with duplicate provider + checkout identities", () => {
    expect(
      legacyContextIntegrationConfigSchema.safeParse({
        schemaVersion: 1,
        bindings: [
          {
            provider: "codex",
            checkoutRoot: "/work/project",
            repositoryKey: "github.com/acme/one",
            organizationId: "org_a",
          },
          {
            provider: "codex",
            checkoutRoot: "/work/project",
            repositoryKey: "github.com/acme/two",
            organizationId: "org_b",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("requires policy digests in installed and release manifests", () => {
    expect(
      contextIntegrationInstallManifestSchema.parse({
        schemaVersion: 1,
        channel: "prod",
        provider: "codex",
        firstTreeVersion: "1.0.0",
        bundleVersion: "1.0.0",
        bundleDigest: DIGEST,
        policyDigest: DIGEST,
        adapterDigest: DIGEST,
        marketplaceName: "first-tree",
        pluginName: "first-tree-context",
        materializedInvocation: "/opt/first-tree/bin/first-tree",
        installedAt: "2026-07-28T00:00:00.000Z",
      }).policyDigest,
    ).toBe(DIGEST);

    expect(
      contextIntegrationInstallManifestSchema.safeParse({
        schemaVersion: 1,
        channel: "prod",
        provider: "codex",
        firstTreeVersion: "1.0.0",
        bundleVersion: "1.0.0",
        bundleDigest: DIGEST,
        policyDigest: DIGEST,
        adapterDigest: DIGEST,
        marketplaceName: "first-tree",
        pluginName: "first-tree-context",
        materializedInvocation: "",
        installedAt: "2026-07-28T00:00:00.000Z",
      }).success,
    ).toBe(false);

    expect(
      contextIntegrationReleaseManifestSchema.parse({
        schemaVersion: 1,
        version: "1.0.0",
        channel: "prod",
        bundleDigest: DIGEST,
        policyDigest: DIGEST,
        core: {
          digest: DIGEST,
          policy: { path: "policy/context-tree-policy.md", digest: DIGEST },
          skills: {
            "first-tree-read": { path: "skills/first-tree-read/SKILL.md", digest: DIGEST },
            "first-tree-write": { path: "skills/first-tree-write/SKILL.md", digest: DIGEST },
          },
        },
        providers: {
          codex: { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
          "claude-code": { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
          opencode: { adapterVersion: "1.0.1", adapterDigest: DIGEST, minimumVersion: "1.18.7" },
          "deepseek-harness": { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
        },
      }).policyDigest,
    ).toBe(DIGEST);
  });

  it("validates recoverable install journal phases without local paths", () => {
    expect(
      contextIntegrationInstallJournalSchema.parse({
        schemaVersion: 1,
        provider: "claude-code",
        operation: "repair",
        previousBundleDigest: DIGEST,
        targetBundleDigest: DIGEST,
        startedAt: "2026-07-28T00:00:00.000Z",
        phase: "provider_installing",
      }).phase,
    ).toBe("provider_installing");
  });

  it("accepts opencode as a BYO Context provider across grants, manifests, and loader responses", () => {
    expect(
      contextIntegrationConfigSchema.safeParse({
        schemaVersion: 3,
        grants: [
          {
            provider: "opencode",
            organizationId: "org_acme",
            activationScope: { kind: "global" },
          },
        ],
      }).success,
    ).toBe(true);

    const release = contextIntegrationReleaseManifestSchema.parse({
      schemaVersion: 1,
      version: "1.0.0",
      channel: "prod",
      bundleDigest: DIGEST,
      policyDigest: DIGEST,
      core: {
        digest: DIGEST,
        policy: { path: "policy/context-tree-policy.md", digest: DIGEST },
        skills: {
          "first-tree-read": { path: "skills/first-tree-read/SKILL.md", digest: DIGEST },
          "first-tree-write": { path: "skills/first-tree-write/SKILL.md", digest: DIGEST },
        },
      },
      providers: {
        codex: { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
        "claude-code": { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
        opencode: { adapterVersion: "1.0.1", adapterDigest: DIGEST, minimumVersion: "1.18.7" },
        "deepseek-harness": { adapterVersion: "1.0.1", adapterDigest: DIGEST, minimumVersion: "0.2.2-rc.5" },
      },
    });
    expect(release.providers.opencode).toEqual({
      adapterVersion: "1.0.1",
      adapterDigest: DIGEST,
      minimumVersion: "1.18.7",
    });

    expect(
      contextIntegrationInstallJournalSchema.safeParse({
        schemaVersion: 1,
        provider: "opencode",
        operation: "install",
        previousBundleDigest: DIGEST,
        targetBundleDigest: DIGEST,
        startedAt: "2026-07-28T00:00:00.000Z",
        phase: "provider_installing",
      }).success,
    ).toBe(true);
  });

  it("accepts deepseek-harness as a BYO Context provider across grants, manifests, and loader responses", () => {
    expect(
      contextIntegrationConfigSchema.safeParse({
        schemaVersion: 3,
        grants: [
          {
            provider: "deepseek-harness",
            organizationId: "org_acme",
            activationScope: { kind: "global" },
          },
        ],
      }).success,
    ).toBe(true);

    const release = contextIntegrationReleaseManifestSchema.parse({
      schemaVersion: 1,
      version: "1.0.0",
      channel: "prod",
      bundleDigest: DIGEST,
      policyDigest: DIGEST,
      core: {
        digest: DIGEST,
        policy: { path: "policy/context-tree-policy.md", digest: DIGEST },
        skills: {
          "first-tree-read": { path: "skills/first-tree-read/SKILL.md", digest: DIGEST },
          "first-tree-write": { path: "skills/first-tree-write/SKILL.md", digest: DIGEST },
        },
      },
      providers: {
        codex: { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
        "claude-code": { adapterVersion: "1.0.0", adapterDigest: DIGEST, minimumVersion: "1.0.0" },
        opencode: { adapterVersion: "1.0.1", adapterDigest: DIGEST, minimumVersion: "1.18.7" },
        "deepseek-harness": { adapterVersion: "1.0.1", adapterDigest: DIGEST, minimumVersion: "0.2.2-rc.5" },
      },
    });
    expect(release.providers["deepseek-harness"]).toEqual({
      adapterVersion: "1.0.1",
      adapterDigest: DIGEST,
      minimumVersion: "0.2.2-rc.5",
    });

    expect(
      contextIntegrationInstallJournalSchema.safeParse({
        schemaVersion: 1,
        provider: "deepseek-harness",
        operation: "install",
        previousBundleDigest: DIGEST,
        targetBundleDigest: DIGEST,
        startedAt: "2026-07-28T00:00:00.000Z",
        phase: "provider_installing",
      }).success,
    ).toBe(true);
  });

  it("requires an exact First Tree invocation in BYO loader responses", () => {
    const response = {
      schemaVersion: 1,
      loaderProtocolVersion: 1,
      consumerKind: "byo",
      provider: "codex",
      releaseVersion: "1.0.0",
      adapterVersion: "1.0.0",
      firstTreeInvocation: "'/opt/first-tree-staging'",
      name: "first-tree-read",
      skillPath: "/opt/first-tree/skills/first-tree-read/SKILL.md",
      skillDigest: DIGEST,
      policyPath: "/opt/first-tree/policy/context-tree-policy.md",
      policyDigest: DIGEST,
    };

    expect(contextSkillLoadResponseSchema.parse(response).firstTreeInvocation).toBe("'/opt/first-tree-staging'");
    const { firstTreeInvocation: _firstTreeInvocation, ...missingInvocation } = response;
    expect(contextSkillLoadResponseSchema.safeParse(missingInvocation).success).toBe(false);
  });
});
