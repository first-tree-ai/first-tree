import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { assertBootConfigValid, assertJwtSecretValid } from "../boot-guards.js";
import type { Config } from "../config.js";

// Fixed mock fixtures for tests only. All are valid 32+ byte encodings.
const VALID_JWT_SECRET = "q1W2e3R4t5Y6u7I8o9P0aS1dF2gH3jK4l5M6n7O8p9Q";
const VALID_PREVIOUS_JWT_SECRET = "Z9x8C7v6B5n4M3k2J1h0G9f8D7s6A5p4O3i2U1y0T9r8";
const VALID_LONG_B64URL_SECRET = "yzPaURQokI_cc6SWdG_YubNZZ4A9KDFPJjYvzPAdDcLV3h9incKwzlhdohY7NgVe";
const VALID_HEX_SECRET = "9f4c2a71e8b3d6054f1a9c7e2b8d3f60a5c4e1b7d2f9a8063c1e5b4d7f2a9c68";
const VALID_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeConfig(secretOverrides: Partial<Config["secrets"]> = {}): Config {
  return {
    channel: "dev",
    growth: {
      landingPagesEnabled: false,
      landingCampaignMaxAgentTurns: 1,
      landingCampaignMaxEstimatedTokens: 120_000,
      landingCampaignMaxTrialsPerUserPer24Hours: 5,
    },
    docs: { enabled: false },
    database: { url: "postgresql://firsttree:test@localhost:5432/firsttree", provider: "external" },
    attachments: { organizationObjectQuota: 10_000 },
    server: { port: 0, host: "127.0.0.1", publicUrl: "https://first-tree.example" },
    workspace: { root: "/tmp/first-tree-test-workspaces" },
    secrets: {
      jwtSecret: VALID_JWT_SECRET,
      jwtPreviousSecret: undefined,
      encryptionKey: VALID_ENCRYPTION_KEY,
      ...secretOverrides,
    },
    auth: { accessTokenExpiry: "30m", refreshTokenExpiry: "30d", connectTokenExpiry: "10m" },
    authMode: "standard",
    trustProxy: false,
    connectBootstrap: { portableDownloadBaseUrl: "https://download.first-tree.ai/releases" },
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
}

describe("assertJwtSecretValid", () => {
  it("accepts canonical base64url and hex encodings of at least 32 random bytes", () => {
    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", VALID_JWT_SECRET)).not.toThrow();
    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", VALID_HEX_SECRET)).not.toThrow();
    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", VALID_LONG_B64URL_SECRET)).not.toThrow();
  });

  it("accepts uppercase hex as well as lowercase hex", () => {
    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", VALID_HEX_SECRET.toUpperCase())).not.toThrow();
  });

  it("rejects empty, too-short, and invalidly encoded secrets", () => {
    const tooShortBase64Url = Buffer.alloc(31, 0x41).toString("base64url");
    const tooShortHex = "ab".repeat(31);
    const paddedBase64Url = `${Buffer.alloc(32, 0xab).toString("base64url")}=`;
    const standardBase64WithPadding = Buffer.alloc(32, 0xfb).toString("base64");
    const canonical = Buffer.alloc(32, 0xab).toString("base64url");
    const nonCanonical = `${canonical.slice(0, -1)}t`;

    const invalid: string[] = [
      "",
      "short",
      "test-jwt-secret-key-for-vitest",
      Buffer.alloc(32, 0).toString("base64url"),
      tooShortBase64Url,
      tooShortHex,
      ` ${VALID_JWT_SECRET}`,
      `${VALID_JWT_SECRET} `,
      paddedBase64Url,
      standardBase64WithPadding,
      nonCanonical,
      "a".repeat(63),
      "not base64url or hex!",
    ];

    for (const secret of invalid) {
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", secret), JSON.stringify(secret)).toThrow(
        /must be a canonical unpadded base64url \(43\+ chars\) or hex \(64\+ chars\) encoding of at least 32 random bytes/,
      );
    }
  });

  it("rejects known weak/default values even when padded into a valid 32-byte encoding", () => {
    const weak = [
      Buffer.from("changemechangemechangemechangeme").toString("base64url"),
      Buffer.from("supersecretsupersecretsupersecret").toString("base64url"),
      Buffer.from("your-jwt-secret-your-jwt-secret-").toString("base64url"),
      Buffer.from("secretsecretsecretsecretsecretsecret").toString("base64url"),
    ];

    for (const secret of weak) {
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", secret)).toThrow(/known weak\/default JWT secret/);
    }
  });

  it("rejects a weak phrase hidden behind one non-printable byte in either encoding", () => {
    // Regression: the weak-value check used to run only when EVERY decoded
    // byte was printable ASCII, so appending a single 0x80/0x00 byte hid the
    // phrase from the denylist while leaving the entropy heuristics happy.
    const weakPhrase = Buffer.from("changemechangemechangemechangeme");
    const hidden = [Buffer.concat([weakPhrase, Buffer.from([0x80])]), Buffer.concat([weakPhrase, Buffer.from([0x00])])];

    for (const bytes of hidden) {
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", bytes.toString("base64url"))).toThrow(
        /known weak\/default JWT secret/,
      );
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", bytes.toString("hex"))).toThrow(
        /known weak\/default JWT secret/,
      );
    }

    // Same bypass, different weak phrase and a non-printable byte in the middle.
    const splitPhrase = Buffer.concat([
      Buffer.from("supersecret"),
      Buffer.from([0x00]),
      Buffer.from("supersecretsupersecret"),
    ]);
    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", splitPhrase.toString("base64url"))).toThrow(
      /known weak\/default JWT secret/,
    );
    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", splitPhrase.toString("hex"))).toThrow(
      /known weak\/default JWT secret/,
    );
  });

  it("rejects a weak phrase typed directly into the configured secret", () => {
    // The decoded bytes here are random-looking, so only the printable form
    // of the configured string carries the weak phrase.
    const typedWeak = Buffer.concat([
      Buffer.from("changeme", "base64url"),
      Buffer.from("0123456789abcdefghijklmnopq"),
    ]).toString("base64url");
    expect(typedWeak.startsWith("changeme")).toBe(true);

    expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", typedWeak)).toThrow(/known weak\/default JWT secret/);
  });

  it("rejects well-known weak passphrases that satisfy every entropy heuristic", () => {
    const passphrase = Buffer.from("correct horse battery staple");
    const padded = Buffer.concat([passphrase, Buffer.from("abcd")]);
    const doubled = Buffer.from("correct horse battery staple correct horse batt");
    const compact = Buffer.from("correcthorsebatterystaplecorrecthorsebatteryst");

    for (const bytes of [padded, doubled, compact]) {
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", bytes.toString("base64url"))).toThrow(
        /well-known weak passphrase/,
      );
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", bytes.toString("hex"))).toThrow(
        /well-known weak passphrase/,
      );
    }

    expect(() =>
      assertJwtSecretValid(
        "FIRST_TREE_JWT_SECRET",
        Buffer.from("the quick brown fox jumps over the lazy dog").toString("base64url"),
      ),
    ).toThrow(/well-known weak passphrase/);
    expect(() =>
      assertJwtSecretValid(
        "FIRST_TREE_JWT_SECRET",
        Buffer.from("lorem ipsum dolor sit amet consectetur").toString("base64url"),
      ),
    ).toThrow(/well-known weak passphrase/);
  });
  it("rejects low-entropy values: zeros, repeated bytes, repeating patterns, sequential bytes, tiny alphabets", () => {
    const bytes = Array.from({ length: 32 }, (_, index) => index);
    const tinyAlphabet = Buffer.from(Array.from({ length: 32 }, (_, index) => index % 7));
    const lowEntropy = [
      "0".repeat(64),
      Buffer.alloc(32, 0xfb).toString("base64url"),
      Buffer.alloc(32, 0x41).toString("base64url"),
      Buffer.from("abcd".repeat(8)).toString("base64url"),
      Buffer.from(bytes).toString("base64url"),
      Buffer.from(bytes).toString("hex"),
      tinyAlphabet.toString("base64url"),
    ];

    for (const secret of lowEntropy) {
      expect(() => assertJwtSecretValid("FIRST_TREE_JWT_SECRET", secret)).toThrow(/low entropy/);
    }
  });
});

describe("assertBootConfigValid JWT secret guards", () => {
  it("accepts a valid current secret with no previous secret configured", () => {
    expect(() => assertBootConfigValid(makeConfig())).not.toThrow();
  });

  it("accepts a valid previous secret for the rotation window", () => {
    expect(() => assertBootConfigValid(makeConfig({ jwtPreviousSecret: VALID_PREVIOUS_JWT_SECRET }))).not.toThrow();
  });

  it("rejects missing, too-short, weak, and invalidly encoded current secrets", () => {
    expect(() => assertBootConfigValid(makeConfig({ jwtSecret: "   " }))).toThrow(
      "Missing required server secret env vars: FIRST_TREE_JWT_SECRET",
    );
    expect(() => assertBootConfigValid(makeConfig({ jwtSecret: "test-jwt-secret-key-for-vitest" }))).toThrow(
      /FIRST_TREE_JWT_SECRET must be a canonical unpadded base64url/,
    );
    expect(() =>
      assertBootConfigValid(
        makeConfig({ jwtSecret: Buffer.from("changemechangemechangemechangeme").toString("base64url") }),
      ),
    ).toThrow(/FIRST_TREE_JWT_SECRET matches a known weak\/default JWT secret/);
    expect(() =>
      assertBootConfigValid(makeConfig({ jwtSecret: Buffer.alloc(32, 0xfb).toString("base64url") })),
    ).toThrow(/FIRST_TREE_JWT_SECRET has low entropy/);
  });

  it("applies the same encoding and strength checks to the previous rotation secret", () => {
    expect(() => assertBootConfigValid(makeConfig({ jwtPreviousSecret: "short" }))).toThrow(
      /FIRST_TREE_JWT_PREVIOUS_SECRET must be a canonical unpadded base64url/,
    );
    expect(() =>
      assertBootConfigValid(makeConfig({ jwtPreviousSecret: Buffer.alloc(32, 0x41).toString("base64url") })),
    ).toThrow(/FIRST_TREE_JWT_PREVIOUS_SECRET has low entropy/);
  });

  it("fails buildApp startup before serving with an invalid JWT secret", async () => {
    await expect(buildApp(makeConfig({ jwtSecret: "short" }))).rejects.toThrow(
      /FIRST_TREE_JWT_SECRET must be a canonical unpadded base64url/,
    );
    await expect(buildApp(makeConfig({ jwtPreviousSecret: "short" }))).rejects.toThrow(
      /FIRST_TREE_JWT_PREVIOUS_SECRET must be a canonical unpadded base64url/,
    );
  });

  it("rejects a previous secret identical to the current secret", async () => {
    expect(() => assertBootConfigValid(makeConfig({ jwtPreviousSecret: VALID_JWT_SECRET }))).toThrow(
      /FIRST_TREE_JWT_PREVIOUS_SECRET must differ from FIRST_TREE_JWT_SECRET/,
    );
    await expect(buildApp(makeConfig({ jwtPreviousSecret: VALID_JWT_SECRET }))).rejects.toThrow(
      /FIRST_TREE_JWT_PREVIOUS_SECRET must differ from FIRST_TREE_JWT_SECRET/,
    );
  });
});
