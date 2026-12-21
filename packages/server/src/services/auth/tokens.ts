import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { and, eq, gt, isNull } from "drizzle-orm";
import { SignJWT } from "jose";
import type { Database } from "../../db/connection.js";
import { connectCodes } from "../../db/schema/connect-codes.js";
import { users } from "../../db/schema/users.js";
import { NotFoundError, UnauthorizedError } from "../../errors.js";
import { classifyJoseError, decodeJwtForTrace, untrustedAttrs } from "../../observability/jwt-trace.js";
import {
  lockMembershipLifecycleUser,
  MEMBERSHIP_RECOVERY_POLICIES,
  type MembershipRecoveryPolicy,
  resolveMembershipAfterLifecycleLock,
} from "../team/membership.js";
import { encodeJwtSecret, verifyJwtWithRotation } from "./jwt-secret.js";

/**
 * Token lifetime configuration. Driven by `FIRST_TREE_AUTH_*_EXPIRY`
 * env vars. Refresh tokens slide: every successful refresh issues a fresh
 * pair, so an active client never hits the absolute expiry — the configured
 * `refreshTokenExpiry` is the safety net for clients that go offline.
 */
export type AuthTokenExpiries = {
  accessTokenExpiry: string;
  refreshTokenExpiry: string;
  connectTokenExpiry: string;
};

const CONNECT_CODE_BYTES = 16;

/**
 * JWT payload shape. Normal access/refresh/connect tokens carry only the user
 * identity — no org / member / role. The `agent_outbox` token is a narrow
 * route-scoped exception for workspace-only trial sandboxes: it may carry the
 * current agent/chat ids, and `userAuthHook` accepts it only for that agent's
 * message POST in that chat.
 */
type TokenPayload = {
  sub: string;
  type: "access" | "refresh" | "connect" | "agent_outbox";
  iss?: string;
  agentId?: string;
  chatId?: string;
};

async function signToken(
  secret: Uint8Array,
  payload: Omit<TokenPayload, "type"> & { type: TokenPayload["type"] },
  expiry: string,
): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setJti(randomUUID())
    .setExpirationTime(expiry)
    .sign(secret);
}

export function expiryToSeconds(expiry: string): number {
  const m = /^(\d+)\s*(s|m|h|d|w)$/.exec(expiry.trim());
  if (!m) {
    throw new Error(`Invalid expiry "${expiry}" — expected forms like "30s", "10m", "2h", "30d", "1w".`);
  }
  const n = Number(m[1]);
  const u = m[2] as "s" | "m" | "h" | "d" | "w";
  const mult = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 } as const;
  return n * mult[u];
}

function normalizeIssuer(issuer: string): string {
  try {
    return new URL(issuer).origin;
  } catch {
    return issuer.replace(/\/+$/, "");
  }
}

function generateConnectCode(): string {
  return randomBytes(CONNECT_CODE_BYTES).toString("base64url");
}

function hashConnectCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

function parseConnectCodeToken(token: string): { issuer: string | null; code: string } | null {
  const trimmed = token.trim();
  if (/^[A-Za-z0-9_-]{20,}$/.test(trimmed)) return { issuer: null, code: trimmed };
  return null;
}

/**
 * Sign an `(access, refresh)` pair carrying only `sub = userId`.
 */
export async function signTokensForUser(
  jwtSecretKey: string,
  userId: string,
  expiries: Pick<AuthTokenExpiries, "accessTokenExpiry" | "refreshTokenExpiry">,
): Promise<{ accessToken: string; refreshToken: string }> {
  const secret = encodeJwtSecret(jwtSecretKey);
  const accessToken = await signToken(secret, { sub: userId, type: "access" }, expiries.accessTokenExpiry);
  const refreshToken = await signToken(secret, { sub: userId, type: "refresh" }, expiries.refreshTokenExpiry);
  return { accessToken, refreshToken };
}

export async function signAgentOutboxToken(
  jwtSecretKey: string,
  userId: string,
  scope: { agentId: string; chatId: string },
  expiry: string,
): Promise<string> {
  const secret = encodeJwtSecret(jwtSecretKey);
  return signToken(secret, { sub: userId, type: "agent_outbox", agentId: scope.agentId, chatId: scope.chatId }, expiry);
}

export async function login(
  db: Database,
  username: string,
  password: string,
  jwtSecretKey: string,
  expiries: Pick<AuthTokenExpiries, "accessTokenExpiry" | "refreshTokenExpiry">,
  recoveryPolicy: MembershipRecoveryPolicy = MEMBERSHIP_RECOVERY_POLICIES.INVITATION_REQUIRED,
): Promise<{ accessToken: string; refreshToken: string }> {
  const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);

  if (!user || user.status !== "active") {
    throw new UnauthorizedError("Invalid username or password");
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError("Invalid username or password");
  }

  const tokens = await signTokensForActiveUser(db, user.id, jwtSecretKey, expiries, "auth.login", recoveryPolicy);

  await db.update(users).set({ updatedAt: new Date() }).where(eq(users.id, user.id));

  return tokens;
}

/**
 * Refresh an access token. Sliding-window: the response also carries a
 * fresh refresh token whose lifetime restarts from now.
 */
export async function refreshAccessToken(
  db: Database,
  refreshToken: string,
  jwtSecretKey: string,
  expiries: Pick<AuthTokenExpiries, "accessTokenExpiry" | "refreshTokenExpiry">,
  recoveryPolicy: MembershipRecoveryPolicy = MEMBERSHIP_RECOVERY_POLICIES.INVITATION_REQUIRED,
  jwtPreviousSecret?: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  let payload: TokenPayload;
  try {
    const p = await verifyJwtWithRotation(refreshToken, jwtSecretKey, jwtPreviousSecret);
    payload = p as unknown as TokenPayload;
  } catch (err) {
    // see jwt-trace.ts for the trace-only safety contract
    const untrusted = decodeJwtForTrace(refreshToken);
    throw new UnauthorizedError("Invalid or expired refresh token", {
      "auth.refresh.reason": classifyJoseError(err),
      ...untrustedAttrs("auth.refresh", untrusted),
    });
  }

  if (payload.type !== "refresh" || !payload.sub) {
    throw new UnauthorizedError("Invalid token type", {
      "auth.refresh.reason": "wrong_token_type",
      "auth.refresh.actual_type": String(payload.type ?? "<missing>"),
    });
  }

  return signTokensForActiveUser(db, payload.sub, jwtSecretKey, expiries, "auth.refresh", recoveryPolicy);
}

/**
 * Generate a short-lived connect token for CLI authentication.
 *
 * The public token is a short code, not a JWT. The CLI picks the server URL
 * from its channel/default configuration while the opaque code is hashed in
 * PostgreSQL for restart-safe, single-use exchange. We still store the minting
 * issuer so the exchange route can reject a code presented to the wrong
 * deployment.
 */
export async function generateConnectToken(
  db: Database,
  userId: string,
  expiries: Pick<AuthTokenExpiries, "connectTokenExpiry">,
  issuer: string,
): Promise<{ token: string; expiresIn: number }> {
  const expiresIn = expiryToSeconds(expiries.connectTokenExpiry);
  const code = generateConnectCode();
  await db.insert(connectCodes).values({
    id: randomUUID(),
    codeHash: hashConnectCode(code),
    userId,
    issuer: normalizeIssuer(issuer),
    expiresAt: new Date(Date.now() + expiresIn * 1000),
  });
  return { token: code, expiresIn };
}

/**
 * Exchange a connect token for full access+refresh tokens.
 */
export async function exchangeConnectToken(
  db: Database,
  connectToken: string,
  jwtSecretKey: string,
  expiries: Pick<AuthTokenExpiries, "accessTokenExpiry" | "refreshTokenExpiry">,
  expectedIssuer?: string,
  recoveryPolicy: MembershipRecoveryPolicy = MEMBERSHIP_RECOVERY_POLICIES.INVITATION_REQUIRED,
): Promise<{ accessToken: string; refreshToken: string }> {
  const codeToken = parseConnectCodeToken(connectToken);
  if (codeToken) {
    const requestIssuer = expectedIssuer ? normalizeIssuer(expectedIssuer) : null;
    if (codeToken.issuer && requestIssuer && codeToken.issuer !== requestIssuer) {
      throw new UnauthorizedError("Invalid or expired connect token", {
        "auth.connect.reason": "code_issuer_mismatch",
      });
    }
    const issuer = codeToken.issuer ?? requestIssuer;
    const now = new Date();
    const [row] = await db
      .update(connectCodes)
      .set({ consumedAt: now })
      .where(
        and(
          eq(connectCodes.codeHash, hashConnectCode(codeToken.code)),
          ...(issuer ? [eq(connectCodes.issuer, issuer)] : []),
          isNull(connectCodes.consumedAt),
          gt(connectCodes.expiresAt, now),
        ),
      )
      .returning({ userId: connectCodes.userId });

    if (!row) {
      throw new UnauthorizedError("Invalid or expired connect token", {
        "auth.connect.reason": "code_invalid_or_expired",
      });
    }

    return signTokensForActiveUser(db, row.userId, jwtSecretKey, expiries, "auth.connect", recoveryPolicy);
  }

  throw new UnauthorizedError("Invalid or expired connect token", {
    "auth.connect.reason": "code_invalid_or_expired",
  });
}

export async function signTokensForActiveUser(
  db: Database,
  userId: string,
  jwtSecretKey: string,
  expiries: Pick<AuthTokenExpiries, "accessTokenExpiry" | "refreshTokenExpiry">,
  attrPrefix: "auth.connect" | "auth.login" | "auth.oauth" | "auth.refresh",
  recoveryPolicy: MembershipRecoveryPolicy,
): Promise<{ accessToken: string; refreshToken: string }> {
  return db.transaction(async (tx) => {
    let user: Awaited<ReturnType<typeof lockMembershipLifecycleUser>>;
    try {
      user = await lockMembershipLifecycleUser(tx, userId);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      throw new UnauthorizedError("User not found or suspended", {
        [`${attrPrefix}.reason`]: "user_not_found",
        [`${attrPrefix}.user_id`]: userId,
      });
    }
    const membership = await resolveMembershipAfterLifecycleLock(tx, user, recoveryPolicy);
    if (membership.kind === "account-inactive") {
      throw new UnauthorizedError("User not found or suspended", {
        code: "account-inactive",
        [`${attrPrefix}.reason`]: "user_suspended",
        [`${attrPrefix}.user_id`]: userId,
        [`${attrPrefix}.user_status`]: user.status,
      });
    }
    if (membership.kind === "invitation-required" || membership.kind === "repair-required") {
      throw new UnauthorizedError(
        attrPrefix === "auth.login" ? "No organization membership found" : "No active membership",
        {
          code: membershipBoundaryCode(recoveryPolicy),
          [`${attrPrefix}.reason`]: "no_active_membership",
          [`${attrPrefix}.user_id`]: userId,
        },
      );
    }

    // Signing happens while the stable user lock is still held, so account
    // suspension cannot commit between the status decision and issuance.
    return signTokensForUser(jwtSecretKey, userId, expiries);
  });
}

function membershipBoundaryCode(recoveryPolicy: MembershipRecoveryPolicy): string {
  return recoveryPolicy === MEMBERSHIP_RECOVERY_POLICIES.INVITATION_REQUIRED
    ? "invite-required"
    : "membership-repair-required";
}
