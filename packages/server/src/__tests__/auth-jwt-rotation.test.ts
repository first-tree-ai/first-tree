import { AGENT_SELECTOR_HEADER } from "@first-tree/shared";
import { jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { userAuthHook } from "../middleware/user-auth.js";
import {
  exchangeConnectToken,
  generateConnectToken,
  refreshAccessToken,
  signAgentOutboxToken,
  signTokensForUser,
} from "../services/auth/tokens.js";
import { createTestAdmin, TEST_JWT_SECRET, useTestApp } from "./helpers.js";

const PREVIOUS_JWT_SECRET = "Z9x8C7v6B5n4M3k2J1h0G9f8D7s6A5p4O3i2U1y0T9r8";
const UNRELATED_JWT_SECRET = "WSuEfLbboY3CzR5kxBSOK311PcY5Bp30k41ikO6RD4E";
const EXPIRIES = { accessTokenExpiry: "30m", refreshTokenExpiry: "30d", connectTokenExpiry: "10m" };

describe("JWT secret rotation window", () => {
  const getApp = useTestApp({
    jwtSecret: TEST_JWT_SECRET,
    jwtPreviousSecret: PREVIOUS_JWT_SECRET,
  });

  it("accepts access tokens signed with the previous secret during rotation and keeps current tokens working", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const previousTokens = await signTokensForUser(PREVIOUS_JWT_SECRET, admin.userId, EXPIRIES);

    const previousRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${previousTokens.accessToken}` },
    });
    expect(previousRes.statusCode).toBe(200);

    const currentRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(currentRes.statusCode).toBe(200);
  });

  it("rejects previous-secret access tokens when no previous secret is configured", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const previousTokens = await signTokensForUser(PREVIOUS_JWT_SECRET, admin.userId, EXPIRIES);
    const hook = userAuthHook(app.db, TEST_JWT_SECRET);

    await expect(
      hook(
        {
          method: "GET",
          url: "/api/v1/me",
          headers: { authorization: `Bearer ${previousTokens.accessToken}` },
        } as never,
        {} as never,
      ),
    ).rejects.toThrow(/invalid or expired token/i);
  });

  it("exchanges previous-secret refresh tokens and signs the rotated pair with the current secret", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const previousTokens = await signTokensForUser(PREVIOUS_JWT_SECRET, admin.userId, EXPIRIES);

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: previousTokens.refreshToken },
    });
    expect(res.statusCode).toBe(200);
    const rotated = res.json<{ accessToken: string; refreshToken: string }>();
    await expect(jwtVerify(rotated.accessToken, new TextEncoder().encode(TEST_JWT_SECRET))).resolves.toBeTruthy();
    await expect(jwtVerify(rotated.refreshToken, new TextEncoder().encode(TEST_JWT_SECRET))).resolves.toBeTruthy();
    await expect(jwtVerify(rotated.accessToken, new TextEncoder().encode(PREVIOUS_JWT_SECRET))).rejects.toThrow();
  });

  it("rejects previous-secret refresh tokens once the previous secret is removed", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const previousTokens = await signTokensForUser(PREVIOUS_JWT_SECRET, admin.userId, EXPIRIES);

    await expect(refreshAccessToken(app.db, previousTokens.refreshToken, TEST_JWT_SECRET, EXPIRIES)).rejects.toThrow(
      /invalid or expired refresh token/i,
    );
    await expect(
      refreshAccessToken(
        app.db,
        previousTokens.refreshToken,
        TEST_JWT_SECRET,
        EXPIRIES,
        undefined,
        PREVIOUS_JWT_SECRET,
      ),
    ).resolves.toHaveProperty("accessToken");
  });

  it("accepts previous-secret agent outbox tokens only with the matching chat scope", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const token = await signAgentOutboxToken(
      PREVIOUS_JWT_SECRET,
      admin.userId,
      { agentId: "agent-rot", chatId: "chat-rot" },
      "30m",
    );
    const request: {
      method: string;
      url: string;
      headers: Record<string, string>;
      user?: unknown;
    } = {
      method: "POST",
      url: "/api/v1/agent/chats/chat-rot/messages",
      headers: { authorization: `Bearer ${token}`, [AGENT_SELECTOR_HEADER]: "agent-rot" },
    };

    await userAuthHook(app.db, TEST_JWT_SECRET, PREVIOUS_JWT_SECRET)(request as never, {} as never);
    expect(request.user).toEqual({
      userId: admin.userId,
      agentOutbox: { agentId: "agent-rot", chatId: "chat-rot" },
    });

    await expect(
      userAuthHook(app.db, TEST_JWT_SECRET)(
        {
          ...request,
          user: undefined,
        } as never,
        {} as never,
      ),
    ).rejects.toThrow(/invalid or expired token/i);
  });

  it("rejects agent outbox tokens signed with an unrelated secret even during rotation", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const token = await signAgentOutboxToken(
      UNRELATED_JWT_SECRET,
      admin.userId,
      { agentId: "agent-rot", chatId: "chat-rot" },
      "30m",
    );

    await expect(
      userAuthHook(
        app.db,
        TEST_JWT_SECRET,
        PREVIOUS_JWT_SECRET,
      )(
        {
          method: "POST",
          url: "/api/v1/agent/chats/chat-rot/messages",
          headers: { authorization: `Bearer ${token}`, [AGENT_SELECTOR_HEADER]: "agent-rot" },
        } as never,
        {} as never,
      ),
    ).rejects.toThrow(/invalid or expired token/i);
  });

  it("exchanges connect tokens into current-secret tokens during rotation", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const { token } = await generateConnectToken(app.db, admin.userId, app.config.auth, "https://first-tree.example");
    const exchanged = await exchangeConnectToken(
      app.db,
      token,
      TEST_JWT_SECRET,
      app.config.auth,
      "https://first-tree.example",
    );

    await expect(jwtVerify(exchanged.accessToken, new TextEncoder().encode(TEST_JWT_SECRET))).resolves.toBeTruthy();
    await expect(jwtVerify(exchanged.accessToken, new TextEncoder().encode(PREVIOUS_JWT_SECRET))).rejects.toThrow();

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${exchanged.accessToken}` },
    });
    expect(me.statusCode).toBe(200);
  });

  it("keeps new login tokens signed with the current secret only", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: admin.username, password: admin.password },
    });
    expect(res.statusCode).toBe(200);
    const tokens = res.json<{ accessToken: string; refreshToken: string }>();
    await expect(jwtVerify(tokens.accessToken, new TextEncoder().encode(TEST_JWT_SECRET))).resolves.toBeTruthy();
    await expect(jwtVerify(tokens.accessToken, new TextEncoder().encode(PREVIOUS_JWT_SECRET))).rejects.toThrow();
  });
});
