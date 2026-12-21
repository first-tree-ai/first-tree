import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createTestAdmin, createTestApp } from "./helpers.js";

/**
 * End-to-end wire check: the server must send `server:welcome` right BEFORE
 * `auth:ok` so clients can detect version drift on connect / reconnect and
 * declare only the wire capabilities this server can actually complete.
 */
describe("WS server:welcome — wire-additive frame before auth:ok", () => {
  let app: FastifyInstance;
  let wsUrl: string;
  let adminUserId: string;
  let adminMemberId: string;
  let adminOrgId: string;
  let adminRole: string;
  const jwtSecret = process.env.JWT_SECRET ?? "q1W2e3R4t5Y6u7I8o9P0aS1dF2gH3jK4l5M6n7O8p9Q";

  async function signJwt(): Promise<string> {
    const secret = new TextEncoder().encode(jwtSecret);
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      sub: adminUserId,
      memberId: adminMemberId,
      organizationId: adminOrgId,
      role: adminRole,
      type: "access",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(secret);
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") throw new Error("test server has no address");
    wsUrl = `ws://127.0.0.1:${addr.port}/api/v1/agent/ws/client`;
  });

  beforeEach(async () => {
    const admin = await createTestAdmin(app, { username: `welcome-${crypto.randomUUID().slice(0, 8)}` });
    adminUserId = admin.userId;
    adminMemberId = admin.memberId;
    const { members } = await import("../db/schema/members.js");
    const { eq } = await import("drizzle-orm");
    const [member] = await app.db.select().from(members).where(eq(members.id, adminMemberId)).limit(1);
    if (!member) throw new Error("member row missing after setup");
    adminOrgId = member.organizationId;
    adminRole = member.role;
  });

  afterAll(async () => {
    await app.close();
  });

  it("sends server:welcome immediately before auth:ok", async () => {
    const token = await signJwt();
    const ws = new WebSocket(wsUrl);
    const frames: unknown[] = [];

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("test timeout")), 5000);
      ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token })));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        frames.push(msg);
        // Stop once we have at least server:welcome + auth:ok.
        if (frames.length >= 2) {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    ws.close();

    // Welcome leads: `client:register` answers `auth:ok`, and the client's
    // Reset capability declaration is only honest once it has seen the
    // server's own advertisement.
    const welcome = frames[0] as {
      type: string;
      serverCommandVersion: string;
      serverTimeMs: number;
      capabilities?: {
        wsInboxAckConfirm?: boolean;
        wsSessionEventConfirm?: boolean;
        wsSessionResetV1?: boolean;
        wsSessionResetFinalizeHandshake?: boolean;
      };
    };
    expect(welcome.type).toBe("server:welcome");
    expect(frames[1]).toEqual({ type: "auth:ok" });
    expect(typeof welcome.serverCommandVersion).toBe("string");
    expect(welcome.serverCommandVersion.length).toBeGreaterThan(0);
    expect(typeof welcome.serverTimeMs).toBe("number");
    expect(welcome.serverTimeMs).toBeGreaterThan(0);
    expect(welcome.capabilities?.wsInboxAckConfirm).toBe(true);
    expect(welcome.capabilities?.wsSessionEventConfirm).toBe(true);
    // Versioned composite Reset: one flag covers apply-ack + finalize
    // handshake, and the superseded pre-v1 flag is not advertised, so a
    // client cannot negotiate half a protocol from this welcome.
    expect(welcome.capabilities?.wsSessionResetV1).toBe(true);
    expect(welcome.capabilities?.wsSessionResetFinalizeHandshake).toBeUndefined();
  });
});
