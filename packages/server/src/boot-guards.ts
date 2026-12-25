import type { Config } from "./config.js";
import { assertEncryptionKeyValid } from "./services/crypto.js";
import { assertGitlabEgressAllowlistValid } from "./services/scm/gitlab/egress-policy.js";

/**
 * Boot-time configuration sanity checks. Called from `buildApp` (and thus
 * from `packages/server/src/index.ts`'s bootstrap path).
 *
 * Throws on misconfiguration; never returns a value.
 */
export function assertBootConfigValid(config: Config): void {
  assertSecretsValid(config);
  assertProductionRequiresPublicUrl(config);
  assertGithubAppConfigComplete(config);
  assertGitlabEgressAllowlistValid(config.gitlab?.egressAllowlist ?? []);
  assertOidcConfigValid(config);
}

function assertSecretsValid(config: Config): void {
  const missing = [
    config.secrets.jwtSecret.trim().length === 0 ? "FIRST_TREE_JWT_SECRET" : undefined,
    config.secrets.encryptionKey.trim().length === 0 ? "FIRST_TREE_ENCRYPTION_KEY" : undefined,
  ].filter((value): value is string => value !== undefined);

  if (missing.length > 0) {
    throw new Error(`Missing required server secret env vars: ${missing.join(", ")}.`);
  }

  assertJwtSecretValid("FIRST_TREE_JWT_SECRET", config.secrets.jwtSecret);
  const jwtPreviousSecret = config.secrets.jwtPreviousSecret;
  if (jwtPreviousSecret !== undefined && jwtPreviousSecret.trim().length > 0) {
    assertJwtSecretValid("FIRST_TREE_JWT_PREVIOUS_SECRET", jwtPreviousSecret);
    if (jwtPreviousSecret === config.secrets.jwtSecret) {
      throw new Error(
        "FIRST_TREE_JWT_PREVIOUS_SECRET must differ from FIRST_TREE_JWT_SECRET — a rotation window needs the retired secret, not a copy of the current one.",
      );
    }
  }

  try {
    assertEncryptionKeyValid(config.secrets.encryptionKey);
  } catch {
    throw new Error("FIRST_TREE_ENCRYPTION_KEY must be 32 bytes, encoded as hex (64 chars) or base64url (43 chars).");
  }
}

const MIN_JWT_SECRET_BYTES = 32;
const MIN_JWT_SECRET_DISTINCT_BYTES = 8;

const KNOWN_WEAK_JWT_SECRETS = new Set([
  "secret",
  "changeme",
  "change-me",
  "change_me",
  "password",
  "default",
  "insecure",
  "supersecret",
  "first-tree",
  "firsttree",
  "jwt-secret",
  "jwt_secret",
  "dev-secret",
  "test-secret",
  "replace-me",
  "your-secret",
  "your-jwt-secret",
  "your-256-bit-secret",
]);

const WEAK_JWT_SECRET_MARKERS = [
  "changeme",
  "change-me",
  "change_me",
  "replace-me",
  "placeholder",
  "password",
  "secret",
  "your-secret",
  "your-256-bit-secret",
  "insecure",
  "example-secret",
  "dev-secret",
  "test-secret",
  "default-secret",
  "supersecret",
];

/**
 * Canonical well-known weak passphrases. A full dictionary is unbounded and
 * would only ever catch the phrases it contains, so this stays a small,
 * targeted list of phrases that operators copy verbatim from public
 * guidance (xkcd 936, pangrams, lorem ipsum, …). The structural heuristics
 * below cannot detect these — "correct horse battery staple" satisfies every
 * entropy check.
 */
const KNOWN_WEAK_PASSPHRASES = [
  "correct horse battery staple",
  "the quick brown fox jumps over the lazy dog",
  "lorem ipsum dolor sit amet",
  "all your base are belong to us",
  "to be or not to be",
  "never gonna give you up",
];

type DecodedJwtSecret = { bytes: Buffer };

function decodeOperatorJwtSecret(encoded: string): DecodedJwtSecret | null {
  if (encoded.length === 0 || encoded !== encoded.trim()) return null;

  if (/^[0-9a-fA-F]+$/.test(encoded)) {
    if (encoded.length % 2 !== 0 || encoded.length < MIN_JWT_SECRET_BYTES * 2) return null;
    return { bytes: Buffer.from(encoded, "hex") };
  }

  if (/^[A-Za-z0-9_-]+$/.test(encoded)) {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.length < MIN_JWT_SECRET_BYTES) return null;
    // Require canonical unpadded base64url so padded, standard-base64, and
    // non-canonical trailing-bit encodings cannot slip past the guard.
    if (bytes.toString("base64url") !== encoded) return null;
    return { bytes };
  }

  return null;
}

/**
 * Normalize decoded secret bytes for weak-value matching.
 *
 * The bytes are decoded as latin1 (total, never throws) and every byte
 * outside printable ASCII (0x20–0x7e) is DROPPED. Dropping (rather than
 * bailing out) is what stops a well-known phrase from hiding behind a
 * single appended NUL or high byte: "changeme…" + 0x80 normalizes back to
 * "changeme…" and is still rejected. Whitespace runs collapse to a single
 * space so phrase matching is stable.
 */
function normalizeDecodedForMatching(bytes: Buffer): string {
  let out = "";
  let pendingSpace = false;
  for (const byte of bytes) {
    if (byte === 0x20) {
      pendingSpace = true;
      continue;
    }
    if (byte < 0x20 || byte > 0x7e) continue;
    if (pendingSpace && out.length > 0) out += " ";
    pendingSpace = false;
    out += String.fromCharCode(byte);
  }
  return out;
}

function hasRepeatingPattern(bytes: Buffer): boolean {
  for (let period = 1; period <= Math.floor(bytes.length / 2); period += 1) {
    let matches = true;
    for (let index = period; index < bytes.length; index += 1) {
      if (bytes[index] !== bytes[index - period]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

function isSequentialBytes(bytes: Buffer): boolean {
  let ascending = true;
  let descending = true;
  for (let index = 1; index < bytes.length; index += 1) {
    const previous = bytes[index - 1] ?? 0;
    const current = bytes[index] ?? 0;
    if (current !== (previous + 1) % 256) ascending = false;
    if (current !== (previous + 255) % 256) descending = false;
    if (!ascending && !descending) return false;
  }
  return ascending || descending;
}

/**
 * Operator JWT secrets must be concrete random key material, not an
 * arbitrary short string: at least 32 random bytes encoded as canonical
 * unpadded base64url (43+ chars) or hex (64+ chars, even length). Reject
 * known weak/default values, well-known weak passphrases, and low-entropy
 * encodings (single repeated byte, short repeating patterns, sequential
 * bytes, tiny byte alphabet).
 */
export function assertJwtSecretValid(name: string, secret: string): void {
  const decoded = decodeOperatorJwtSecret(secret);
  if (!decoded) {
    throw new Error(
      `${name} must be a canonical unpadded base64url (43+ chars) or hex (64+ chars) encoding of at least 32 random bytes.`,
    );
  }

  // Match weak markers against BOTH representations of the secret:
  //   1. the configured string itself (an operator may type a weak phrase
  //      straight into the env var), and
  //   2. the decoded bytes, normalized so a non-printable byte appended to
  //      a well-known phrase cannot hide it.
  const configured = secret.trim().toLowerCase();
  const normalizedDecoded = normalizeDecodedForMatching(decoded.bytes).trim().toLowerCase();
  for (const candidate of [configured, normalizedDecoded]) {
    if (KNOWN_WEAK_JWT_SECRETS.has(candidate) || WEAK_JWT_SECRET_MARKERS.some((marker) => candidate.includes(marker))) {
      throw new Error(
        `${name} matches a known weak/default JWT secret; generate at least 32 random bytes encoded as unpadded base64url (43+ chars) or hex (64+ chars).`,
      );
    }
  }

  const compactDecoded = normalizedDecoded.replace(/ /g, "");
  const matchedPassphrase = KNOWN_WEAK_PASSPHRASES.find((phrase) => {
    const compactPhrase = phrase.replace(/ /g, "");
    return normalizedDecoded.includes(phrase) || compactDecoded.includes(compactPhrase);
  });
  if (matchedPassphrase !== undefined) {
    throw new Error(
      `${name} matches a well-known weak passphrase (${matchedPassphrase}); generate at least 32 random bytes encoded as unpadded base64url (43+ chars) or hex (64+ chars).`,
    );
  }

  const counts = new Map<number, number>();
  let maxCount = 0;
  for (const byte of decoded.bytes) {
    const count = (counts.get(byte) ?? 0) + 1;
    counts.set(byte, count);
    if (count > maxCount) maxCount = count;
  }
  if (
    counts.size < MIN_JWT_SECRET_DISTINCT_BYTES ||
    maxCount > decoded.bytes.length / 2 ||
    hasRepeatingPattern(decoded.bytes) ||
    isSequentialBytes(decoded.bytes)
  ) {
    throw new Error(
      `${name} has low entropy; generate at least 32 random bytes encoded as unpadded base64url (43+ chars) or hex (64+ chars).`,
    );
  }
}

function assertProductionRequiresPublicUrl(config: Config): void {
  // `server.publicUrl` is what short connect codes store as their issuer and
  // what OAuth callback URLs are built off of. Booting prod without it means
  // code exchange and OAuth would trust whatever the inbound proxy injected
  // via Host headers (forgery risk). Fail closed.
  if (process.env.NODE_ENV === "production" && !config.server.publicUrl) {
    throw new Error("FIRST_TREE_PUBLIC_URL is required in production — set the public-facing First Tree URL.");
  }
}

function assertGithubAppConfigComplete(config: Config): void {
  // Half-configured guard for the GitHub App block. All five fields ride
  // together — App user-OAuth uses clientId/clientSecret, App JWT uses
  // appId/privateKeyPem, webhook endpoint verifies signatures with
  // webhookSecret. A partially-set block almost always means the
  // operator copied the env recipe but missed one var; fail loud rather
  // than serve a half-working install flow OR — worse — accept a blank
  // webhookSecret that turns HMAC-SHA256 into a forgeable hash
  // (codex P1-8: any actor who knows the SHA-256 of the request body
  // with empty key could spoof webhooks).
  //
  // The Zod schema on `oauth.githubApp.*` enforces `.min(1)` so blank
  // env values never make it this far — but this guard is the
  // belt-and-braces defense in case the schema is ever loosened or a
  // future field is added without the same constraint.
  const ghApp = config.oauth?.githubApp;
  if (!ghApp) return;

  const required: Record<string, string | undefined> = {
    FIRST_TREE_GITHUB_APP_ID: ghApp.appId,
    FIRST_TREE_GITHUB_APP_CLIENT_ID: ghApp.clientId,
    FIRST_TREE_GITHUB_APP_CLIENT_SECRET: ghApp.clientSecret,
    FIRST_TREE_GITHUB_APP_PRIVATE_KEY: ghApp.privateKeyPem,
    FIRST_TREE_GITHUB_APP_WEBHOOK_SECRET: ghApp.webhookSecret,
  };
  const missing = Object.entries(required)
    .filter(([, v]) => !v || v.trim().length === 0)
    .map(([k]) => k);
  // The "0 < missing < all" check catches the half-configured case
  // (some set, some not). All-empty is a no-op (block resolves to
  // undefined via the `optional({...})` semantics, but we double-check
  // here because `field(z.string().min(1))` will surface a Zod error
  // BEFORE this code runs anyway — the trim-check above is the
  // belt-and-braces backstop).
  if (missing.length > 0 && missing.length < Object.keys(required).length) {
    throw new Error(`GitHub App is half-configured — missing env vars: ${missing.join(", ")}. Set all five or none.`);
  }
  if (missing.length === Object.keys(required).length) {
    // All empty post-trim — treat as "not configured" by failing the
    // present-but-empty block. Operators who want the App disabled
    // should leave the env vars unset (which makes `oauth.githubApp`
    // undefined entirely); a present-but-empty block is ambiguous and
    // suggests env-file copy mistakes.
    throw new Error(
      "GitHub App env block is present but every value is empty — unset the FIRST_TREE_GITHUB_APP_* vars to disable App sign-in.",
    );
  }
  // Belt-and-braces: a real PKCS#8 PEM starts with this header. Catches
  // the common operator mistake of pasting only the body or leaving in
  // literal `\n` sequences instead of newlines. Cheap to check at boot.
  if (ghApp.privateKeyPem && !ghApp.privateKeyPem.includes("-----BEGIN PRIVATE KEY-----")) {
    throw new Error(
      "FIRST_TREE_GITHUB_APP_PRIVATE_KEY does not look like a PKCS#8 PEM — expected `-----BEGIN PRIVATE KEY-----` header. " +
        "If the value came from a single-line env file, replace literal `\\n` with real newlines.",
    );
  }
}

function assertOidcConfigValid(config: Config): void {
  const oidc = config.oidc;
  const mode = config.authMode;

  if (mode === "oidc-required" && !oidc) {
    throw new Error(
      "FIRST_TREE_AUTH_MODE=oidc-required requires FIRST_TREE_OIDC_ISSUER, FIRST_TREE_OIDC_CLIENT_ID, and FIRST_TREE_OIDC_CLIENT_SECRET to be set.",
    );
  }

  if (oidc) {
    const fields: Record<string, string | undefined> = {
      FIRST_TREE_OIDC_ISSUER: oidc.issuer,
      FIRST_TREE_OIDC_CLIENT_ID: oidc.clientId,
      FIRST_TREE_OIDC_CLIENT_SECRET: oidc.clientSecret,
    };
    const missing = Object.entries(fields)
      .filter(([, v]) => !v || v.trim().length === 0)
      .map(([k]) => k);
    if (missing.length > 0 && missing.length < Object.keys(fields).length) {
      throw new Error(`OIDC is half-configured — missing: ${missing.join(", ")}. Set all three or none.`);
    }
  }

  if (mode === "oidc-required" && process.env.NODE_ENV === "production" && oidc) {
    const parsed = new URL(oidc.issuer);
    if (parsed.protocol !== "https:") {
      throw new Error("FIRST_TREE_OIDC_ISSUER must use HTTPS in production.");
    }
  }
}
