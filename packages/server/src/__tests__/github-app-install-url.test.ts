import crypto from "node:crypto";
import bcrypt from "bcrypt";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { readOAuthStateNonce } from "../api/auth/oauth-cookie.js";
import { authIdentities } from "../db/schema/auth-identities.js";
import { members } from "../db/schema/members.js";
import { users } from "../db/schema/users.js";
import { createAgent } from "../services/agents/identity.js";
import { STATE_NONCE_COOKIE_NAME, verifyOAuthState } from "../services/auth/oauth/state.js";
import { signTokensForUser } from "../services/auth/tokens.js";
import { uuidv7 } from "../uuid.js";
import { createTestAdmin, useTestApp } from "./helpers.js";

const TEST_JWT_SECRET = "q1W2e3R4t5Y6u7I8o9P0aS1dF2gH3jK4l5M6n7O8p9Q";

/** Pull `oauth_state_nonce` out of a Set-Cookie header. */
function readStateCookie(app: FastifyInstance, setCookie: string | string[] | undefined): string | null {
  return readOAuthStateNonce(setCookie, STATE_NONCE_COOKIE_NAME, app.config.secrets.encryptionKey);
}

async function linkGithubIdentity(app: FastifyInstance, userId: string): Promise<void> {
  await app.db.insert(authIdentities).values({
    id: uuidv7(),
    userId,
    provider: "github",
    identifier: String(Math.floor(700_000 + Math.random() * 99_999)),
    email: null,
    verifiedAt: new Date(),
    metadata: { login: "install-requester" },
  });
}

describe("GET /api/v1/orgs/:orgId/github-app-installation/install-url", () => {
  const getApp = useTestApp();

  it("blocks an admin without a linked GitHub identity before starting the installation flow", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app, { username: `no-github-${crypto.randomUUID().slice(0, 8)}` });

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${admin.organizationId}/github-app-installation/install-url`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      code: "github_identity_required",
      error: "Connect a GitHub account before installing the GitHub App",
    });
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("returns a GitHub identity-preflight URL + sets the state cookie", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    await linkGithubIdentity(app, admin.userId);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${admin.organizationId}/github-app-installation/install-url`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<{ installUrl: string }>();
    const url = new URL(body.installUrl);
    expect(url.origin).toBe("https://github.com");
    expect(url.pathname).toBe("/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("test-app-client-id");
    const state = url.searchParams.get("state");
    expect(state).toBeTruthy();

    // The state cookie nonce matches the JWT — verifyOAuthState would
    // accept this pair when the callback fires.
    const cookieNonce = readStateCookie(app, res.headers["set-cookie"]);
    expect(cookieNonce).toBeTruthy();
    const verified = await verifyOAuthState(TEST_JWT_SECRET, state ?? "", cookieNonce);
    expect(verified.next).toBe("/settings/integrations/github");
    // The signed state pins both the org the install binds to AND the
    // kickoff admin whose (re-checked) authority the callback bind rests
    // on — the browser's github.com identity at callback time may differ.
    expect(verified.targetOrganizationId).toBe(admin.organizationId);
    expect(verified.kickoffUserId).toBe(admin.userId);
    expect(verified.intent).toBe("install");
    expect(verified.installPhase).toBe("identity");
    expect(verified.provider).toBe("github");
  });

  it("bakes an allowlisted ?next= into the signed state (onboarding flow)", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    await linkGithubIdentity(app, admin.userId);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${admin.organizationId}/github-app-installation/install-url?next=${encodeURIComponent("/onboarding")}`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });

    expect(res.statusCode).toBe(200);
    const state = new URL(res.json<{ installUrl: string }>().installUrl).searchParams.get("state");
    const cookieNonce = readStateCookie(app, res.headers["set-cookie"]);
    const verified = await verifyOAuthState(TEST_JWT_SECRET, state ?? "", cookieNonce);
    expect(verified.next).toBe("/onboarding");
  });

  it("ignores a ?next= that isn't on the allowlist (no open redirect)", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    await linkGithubIdentity(app, admin.userId);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${admin.organizationId}/github-app-installation/install-url?next=${encodeURIComponent("https://evil.example.com")}`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });

    expect(res.statusCode).toBe(200);
    const state = new URL(res.json<{ installUrl: string }>().installUrl).searchParams.get("state");
    const cookieNonce = readStateCookie(app, res.headers["set-cookie"]);
    const verified = await verifyOAuthState(TEST_JWT_SECRET, state ?? "", cookieNonce);
    expect(verified.next).toBe("/settings/integrations/github");
  });

  it("403s for a non-admin member of the org", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);

    // Seed a second user joined to the same org with role "member".
    const memberUserId = uuidv7();
    const memberMemberId = uuidv7();
    const username = `member-${memberUserId.slice(0, 8)}`;
    const passwordHash = await bcrypt.hash("placeholder", 1);
    await app.db.transaction(async (tx) => {
      await tx.insert(users).values({ id: memberUserId, username, passwordHash, displayName: "Member" });
      const humanAgent = await createAgent(tx as unknown as typeof app.db, {
        name: `member-human-${memberUserId.slice(0, 8)}`,
        type: "human",
        displayName: "Member",
        managerId: memberMemberId,
        organizationId: admin.organizationId,
      });
      await tx.insert(members).values({
        id: memberMemberId,
        userId: memberUserId,
        organizationId: admin.organizationId,
        agentId: humanAgent.uuid,
        role: "member",
      });
    });
    const memberTokens = await signTokensForUser(TEST_JWT_SECRET, memberUserId, {
      accessTokenExpiry: "30m",
      refreshTokenExpiry: "30d",
    });

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${admin.organizationId}/github-app-installation/install-url`,
      headers: { authorization: `Bearer ${memberTokens.accessToken}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it("401s without a token", async () => {
    const app = getApp();
    const orgId = uuidv7();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${orgId}/github-app-installation/install-url`,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("install-url when the App slug is not configured", () => {
  // Same App creds as the default test app, minus `slug` — models a
  // deployment with sign-in/webhooks wired but no install URL.
  const getApp = useTestApp({ omitGithubAppSlug: true });

  it("503s with a slug-missing hint", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app, { username: `noslug-${crypto.randomUUID().slice(0, 8)}` });
    await linkGithubIdentity(app, admin.userId);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${admin.organizationId}/github-app-installation/install-url`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: string }>().error).toMatch(/FIRST_TREE_GITHUB_APP_SLUG/);
  });
});
