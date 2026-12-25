import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import type { Config } from "../config.js";
import * as resourcesMigration from "../services/agents/resources/migration.js";

/**
 * Boot-time gate: a typo in `FIRST_TREE_AUTH_*_EXPIRY` must fail the
 * server boot, not the first `/connect-tokens` call hours later.
 *
 * The parser itself is covered by `auth-expiry-parse.test.ts`; this test
 * guards that the validation *call site* still lives in the buildApp boot
 * path so a config typo trips the assertion before listen() returns.
 */
const baseConfig: Config = {
  channel: "dev",
  growth: {
    landingPagesEnabled: false,
    landingCampaignMaxAgentTurns: 1,
    landingCampaignMaxEstimatedTokens: 120_000,
    landingCampaignMaxTrialsPerUserPer24Hours: 5,
  },
  docs: { enabled: false },
  database: { url: process.env.DATABASE_URL ?? "", provider: "external" },
  attachments: { organizationObjectQuota: 10_000 },
  server: { port: 0, host: "127.0.0.1", publicUrl: undefined },
  workspace: { root: "/tmp/first-tree-test-workspaces" },
  secrets: {
    jwtSecret: "q1W2e3R4t5Y6u7I8o9P0aS1dF2gH3jK4l5M6n7O8p9Q",
    jwtPreviousSecret: undefined,
    encryptionKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  },
  auth: { accessTokenExpiry: "30m", refreshTokenExpiry: "30d", connectTokenExpiry: "10m" },
  authMode: "standard",
  trustProxy: false,
  connectBootstrap: {
    portableDownloadBaseUrl: "https://download.first-tree.ai/releases",
  },
  observability: { logging: { level: "error", format: "json", bridgeToSpanLevel: "off" } },
  runtime: {
    runtimeSwitchFaultInjection: false,
    pollingIntervalSeconds: 5,
    presenceCleanupSeconds: 60,
    archiveSweepIntervalSeconds: 0,
    archiveMappedIdleSeconds: 60 * 60,
    notificationWebhookUrl: undefined,
  },
  update: {
    commandVersion: "test.version",
    pollIntervalMinutes: 1440,
    registryUrl: "https://localhost.invalid",
  },
  instanceId: "test-instance",
};

async function safeClose(app: FastifyInstance | undefined) {
  if (app) await app.close();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildApp — token-lifetime config validation", () => {
  it("fails startup for an invalid or permanently blocked GitLab egress CIDR", async () => {
    const cfg: Config = {
      ...baseConfig,
      gitlab: {
        egressAllowlist: [
          {
            origin: "https://gitlab.internal",
            addressPolicy: { kind: "cidrs", cidrs: ["127.0.0.0/8"] },
          },
        ],
      },
    };
    await expect(buildApp(cfg)).rejects.toThrow(/permanently blocked range/u);
  });

  it("rejects a malformed refresh token expiry", async () => {
    const cfg: Config = { ...baseConfig, auth: { ...baseConfig.auth, refreshTokenExpiry: "30x" } };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/Invalid expiry "30x"/);
    } finally {
      await safeClose(app);
    }
  });

  it("rejects a malformed access token expiry", async () => {
    const cfg: Config = { ...baseConfig, auth: { ...baseConfig.auth, accessTokenExpiry: "abc" } };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/Invalid expiry "abc"/);
    } finally {
      await safeClose(app);
    }
  });

  it("rejects a malformed connect token expiry", async () => {
    const cfg: Config = { ...baseConfig, auth: { ...baseConfig.auth, connectTokenExpiry: "" } };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/Invalid expiry/);
    } finally {
      await safeClose(app);
    }
  });

  it("includes all three configured values in the error so the operator can spot the typo", async () => {
    const cfg: Config = {
      ...baseConfig,
      auth: { accessTokenExpiry: "30m", refreshTokenExpiry: "bogus", connectTokenExpiry: "10m" },
    };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/access=30m, refresh=bogus, connect=10m/);
    } finally {
      await safeClose(app);
    }
  });
});

describe("buildApp — server secret validation", () => {
  const productionServer = { ...baseConfig.server, publicUrl: "https://first-tree.example" };

  it("rejects a blank JWT secret before startup", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const cfg: Config = {
      ...baseConfig,
      server: productionServer,
      secrets: { ...baseConfig.secrets, jwtSecret: "" },
    };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/FIRST_TREE_JWT_SECRET/);
    } finally {
      await safeClose(app);
    }
  });

  it("rejects a blank encryption key before startup", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const cfg: Config = {
      ...baseConfig,
      server: productionServer,
      secrets: { ...baseConfig.secrets, encryptionKey: "" },
    };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/FIRST_TREE_ENCRYPTION_KEY/);
    } finally {
      await safeClose(app);
    }
  });

  it("rejects an encryption key with an unsupported encoding before startup", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const cfg: Config = {
      ...baseConfig,
      server: productionServer,
      secrets: { ...baseConfig.secrets, encryptionKey: "short" },
    };
    let app: FastifyInstance | undefined;
    try {
      await expect(async () => {
        app = await buildApp(cfg);
      }).rejects.toThrow(/FIRST_TREE_ENCRYPTION_KEY must be 32 bytes/);
    } finally {
      await safeClose(app);
    }
  });
});

describe("buildApp — Web fallback boundary", () => {
  it("uses the ordinary SPA fallback for extensionless browser routes", async () => {
    const webRoot = await mkdtemp(join(tmpdir(), "first-tree-web-"));
    await writeFile(join(webRoot, "index.html"), "<!doctype html><html><body>App shell</body></html>", "utf8");

    let app: FastifyInstance | undefined;
    try {
      app = await buildApp({ ...baseConfig, webDistPath: webRoot });

      const spa = await app.inject({ method: "GET", url: "/workspace/deep-link" });
      expect(spa.statusCode).toBe(200);
      expect(spa.body).toContain("App shell");

      const feedback = await app.inject({ method: "POST", url: "/feedback/chat" });
      expect(feedback.statusCode).toBe(200);
      expect(feedback.body).toContain("App shell");

      const apiMiss = await app.inject({ method: "GET", url: "/api/missing" });
      expect(apiMiss.statusCode).toBe(404);
      expect(apiMiss.json()).toEqual({ error: "Not found" });

      const assetMiss = await app.inject({ method: "GET", url: "/assets/missing.js" });
      expect(assetMiss.statusCode).toBe(404);
      expect(assetMiss.json()).toEqual({ error: "Not found" });
    } finally {
      await safeClose(app);
      await rm(webRoot, { recursive: true, force: true });
    }
  });
});

describe("buildApp — boot-time edge branches", () => {
  it("boots with package-version fallback, trusted proxy logging, trace attrs, and backfill failure tolerance", async () => {
    const backfill = vi.spyOn(resourcesMigration, "backfillResourcesPhase1").mockRejectedValueOnce(new Error("down"));
    let app: FastifyInstance | undefined;
    try {
      app = await buildApp({
        ...baseConfig,
        trustProxy: true,
        observability: {
          ...baseConfig.observability,
          tracing: {
            endpoint: "",
            headers: "",
            exporter: "otlp-http",
            serviceName: "first-tree-test",
            environment: "test",
            sampleRate: 1,
            captureClientIp: true,
          },
        },
        update: { ...baseConfig.update, commandVersion: undefined },
      });
      await app.ready();

      expect(app.commandVersion()).toBe("0.1.0");
      expect(backfill).toHaveBeenCalledTimes(1);

      const res = await app.inject({
        method: "GET",
        url: "/healthz?token=secret",
        headers: {
          referer: "https://example.test/workspace",
          "user-agent": "first-tree-test",
          "x-forwarded-for": "203.0.113.10",
        },
      });
      expect(res.statusCode).toBe(200);
    } finally {
      await safeClose(app);
    }
  });
});
