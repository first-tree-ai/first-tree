import { type InboxDeliverFrame, WS_CLIENT_MAX_PAYLOAD_BYTES } from "@first-tree/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { inboxEntries } from "../db/schema/inbox-entries.js";
import { createAgent } from "../services/agents/identity.js";
import { createChat } from "../services/chat/conversation.js";
import { sendMessage } from "../services/chat/message.js";
import { createAdminContext, createTestApp } from "./helpers.js";

/**
 * PERF-062 follow-up: an `inbox:deliver` frame bundles the trigger message
 * plus up to 50 preceding (silent) messages. The receiver's `maxPayload` is
 * `WS_CLIENT_MAX_PAYLOAD_BYTES`, derived from the same bound the sender
 * enforces. These cases drive the real WS data plane against real PostgreSQL:
 * an accumulated backlog inside the bound must arrive intact, one above it
 * must be trimmed oldest-first and still be ACK-able, and an over-bound
 * trigger must be withheld without taking the socket down.
 */
describe("Agent WS — inbox:deliver frame byte bound", () => {
  let app: FastifyInstance;
  let wsUrl: string;

  function waitForFrame(ws: WebSocket, match: (m: unknown) => boolean, timeoutMs = 5000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.off("message", onMessage);
        reject(new Error(`timeout waiting for frame (${timeoutMs}ms)`));
      }, timeoutMs);
      const onMessage = (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (match(msg)) {
            clearTimeout(timer);
            ws.off("message", onMessage);
            resolve(msg);
          }
        } catch {
          // ignore non-JSON frames
        }
      };
      ws.on("message", onMessage);
    });
  }

  function collectDeliverFrames(ws: WebSocket, count: number, timeoutMs = 15000): Promise<InboxDeliverFrame[]> {
    return new Promise((resolve, reject) => {
      const frames: InboxDeliverFrame[] = [];
      const timer = setTimeout(() => {
        ws.off("message", onMessage);
        reject(new Error(`timeout waiting for ${count} inbox:deliver frames (${timeoutMs}ms)`));
      }, timeoutMs);
      const onMessage = (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString()) as Partial<InboxDeliverFrame> & { type?: string };
          if (msg.type !== "inbox:deliver") return;
          frames.push(msg as InboxDeliverFrame);
          if (frames.length === count) {
            clearTimeout(timer);
            ws.off("message", onMessage);
            resolve(frames);
          }
        } catch {
          // ignore non-JSON frames
        }
      };
      ws.on("message", onMessage);
    });
  }

  function expectNoDeliverFrame(ws: WebSocket, timeoutMs = 1500): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.off("message", onMessage);
        resolve();
      }, timeoutMs);
      const onMessage = (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string };
          if (msg.type !== "inbox:deliver") return;
          clearTimeout(timer);
          ws.off("message", onMessage);
          reject(new Error("unexpected inbox:deliver frame for an over-cap trigger"));
        } catch {
          // ignore non-JSON frames
        }
      };
      ws.on("message", onMessage);
    });
  }

  async function sendHeartbeat(ws: WebSocket): Promise<void> {
    const ackPromise = waitForFrame(ws, (m) => (m as { type?: string }).type === "heartbeat:ack");
    ws.send(JSON.stringify({ type: "heartbeat" }));
    await ackPromise;
  }

  /** Idempotent: a receiver-side rejection may already have closed the socket. */
  async function closeSocket(ws: WebSocket): Promise<void> {
    if (ws.readyState === ws.CLOSED) return;
    ws.close();
    await new Promise<void>((resolve) => ws.once("close", () => resolve()));
  }

  async function openBoundSocket(seed: {
    accessToken: string;
    clientId: string;
    agentId: string;
    runtimeProvider: string;
  }): Promise<WebSocket> {
    // Same receiver bound the shipped client uses. If the server emitted a
    // frame over it, `ws` would reject the frame and close this socket.
    const ws = new WebSocket(wsUrl, { maxPayload: WS_CLIENT_MAX_PAYLOAD_BYTES });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    ws.send(JSON.stringify({ type: "auth", token: seed.accessToken }));
    await waitForFrame(ws, (m) => (m as { type?: string }).type === "auth:ok");

    ws.send(JSON.stringify({ type: "client:register", clientId: seed.clientId }));
    await waitForFrame(ws, (m) => (m as { type?: string }).type === "client:registered");

    ws.send(
      JSON.stringify({
        type: "agent:bind",
        agentId: seed.agentId,
        ref: "bind-frame-bound",
        runtimeType: seed.runtimeProvider,
        runtimeVersion: "0.0.0",
      }),
    );
    await waitForFrame(ws, (m) => (m as { type?: string }).type === "agent:bound");
    return ws;
  }

  async function createRecipientAndChat(prefix: string) {
    const admin = await createAdminContext(app, { username: `${prefix}-${crypto.randomUUID().slice(0, 6)}` });
    const agent = await createAgent(app.db, {
      name: `${prefix}-agent-${crypto.randomUUID().slice(0, 6)}`,
      type: "agent",
      managerId: admin.memberId,
      clientId: admin.clientId,
      organizationId: admin.organizationId,
    });
    const chat = await createChat(app.db, admin.humanAgentUuid, {
      type: "group",
      participantIds: [agent.uuid],
    });
    const ws = await openBoundSocket({
      accessToken: admin.accessToken,
      clientId: admin.clientId,
      agentId: agent.uuid,
      runtimeProvider: agent.runtimeProvider,
    });
    return { admin, agent, chat, ws };
  }

  /** Silent context rows: recipientless sends fan out with notify=false. */
  async function seedSilentContext(chatId: string, senderId: string, count: number, contentBytes: number) {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const sent = await sendMessage(
        app.db,
        chatId,
        senderId,
        {
          source: "api",
          format: "text",
          content: `${String(i).padStart(2, "0")}:${"x".repeat(contentBytes)}`,
        },
        { allowRecipientlessSend: true },
      );
      ids.push(sent.message.id);
    }
    return ids;
  }

  async function loadEntryStatuses(inboxId: string, chatId: string) {
    return app.db
      .select({ status: inboxEntries.status })
      .from(inboxEntries)
      .where(and(eq(inboxEntries.inboxId, inboxId), eq(inboxEntries.chatId, chatId)));
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") throw new Error("test server has no address");
    wsUrl = `ws://127.0.0.1:${addr.port}/api/v1/agent/ws/client`;
  });

  afterAll(async () => {
    await app?.close();
  });

  it("delivers an accumulated backlog that fits the bundle cap without trimming", async () => {
    const { admin, agent, chat, ws } = await createRecipientAndChat("ws-frame-in");
    try {
      const silentIds = await seedSilentContext(chat.id, admin.humanAgentUuid, 50, 64 * 1024);
      const trigger = await sendMessage(app.db, chat.id, admin.humanAgentUuid, {
        source: "api",
        format: "text",
        content: "boundary trigger inside",
        metadata: { mentions: [agent.uuid] },
      });

      const framesPromise = collectDeliverFrames(ws, 1);
      await app.notifier.notify(agent.inboxId, trigger.message.id);
      const [frame] = await framesPromise;
      if (!frame) throw new Error("missing inbox:deliver frame");

      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(WS_CLIENT_MAX_PAYLOAD_BYTES);
      expect(frame.message.id).toBe(trigger.message.id);
      expect(frame.message.precedingMessages.map((p) => p.id)).toEqual(silentIds);
      expect(frame.message.precedingMessages).toHaveLength(50);

      const ackPromise = waitForFrame(ws, (m) => (m as { type?: string }).type === "inbox:ack:accepted");
      ws.send(JSON.stringify({ type: "inbox:ack", entryId: frame.entryId, ref: "inside" }));
      const ack = (await ackPromise) as { disposition?: string };
      expect(ack.disposition).toBe("acked");

      const rows = await loadEntryStatuses(agent.inboxId, chat.id);
      expect(rows).toHaveLength(51);
      expect(rows.every((row) => row.status === "acked")).toBe(true);
    } finally {
      await closeSocket(ws);
    }
  }, 30000);

  it("trims the oldest preceding context when the backlog crosses the bundle cap", async () => {
    const { admin, agent, chat, ws } = await createRecipientAndChat("ws-frame-over");
    try {
      // 50 × 200 KiB ≈ 10 MB serialized: valid per-message size (each is far
      // below the 1 MiB HTTP body limit), but the accumulated bundle is over
      // the 8 MiB frame cap.
      const silentIds = await seedSilentContext(chat.id, admin.humanAgentUuid, 50, 200 * 1024);
      const trigger = await sendMessage(app.db, chat.id, admin.humanAgentUuid, {
        source: "api",
        format: "text",
        content: "boundary trigger outside",
        metadata: { mentions: [agent.uuid] },
      });

      const framesPromise = collectDeliverFrames(ws, 1);
      await app.notifier.notify(agent.inboxId, trigger.message.id);
      const [frame] = await framesPromise;
      if (!frame) throw new Error("missing inbox:deliver frame");

      const frameBytes = Buffer.byteLength(JSON.stringify(frame));
      expect(frameBytes).toBeLessThanOrEqual(WS_CLIENT_MAX_PAYLOAD_BYTES);
      expect(frame.message.id).toBe(trigger.message.id);
      expect(frame.message.content).toBe("boundary trigger outside");

      const keptIds = frame.message.precedingMessages.map((p) => p.id);
      expect(keptIds.length).toBeGreaterThan(0);
      expect(keptIds.length).toBeLessThan(50);
      // The kept window is the newest suffix, oldest → newest.
      expect(keptIds).toEqual(silentIds.slice(silentIds.length - keptIds.length));

      const ackPromise = waitForFrame(ws, (m) => (m as { type?: string }).type === "inbox:ack:accepted");
      ws.send(JSON.stringify({ type: "inbox:ack", entryId: frame.entryId, ref: "outside" }));
      const ack = (await ackPromise) as { disposition?: string };
      expect(ack.disposition).toBe("acked");

      // Trimmed context is omitted from the prompt window, not lost: the
      // ACK-through drain settles every silent row behind the trigger.
      const rows = await loadEntryStatuses(agent.inboxId, chat.id);
      expect(rows).toHaveLength(51);
      expect(rows.every((row) => row.status === "acked")).toBe(true);
    } finally {
      await closeSocket(ws);
    }
  }, 30000);

  it("withholds an over-cap trigger without closing the socket", async () => {
    const { admin, agent, chat, ws } = await createRecipientAndChat("ws-frame-trigger");
    let closed = false;
    ws.on("close", () => {
      closed = true;
    });
    try {
      // An in-process send bypasses the HTTP body limit; only this path can
      // produce a single message larger than the frame cap today.
      const trigger = await sendMessage(app.db, chat.id, admin.humanAgentUuid, {
        source: "api",
        format: "text",
        content: "z".repeat(9 * 1024 * 1024),
        metadata: { mentions: [agent.uuid] },
      });

      await app.notifier.notify(agent.inboxId, trigger.message.id);
      await expectNoDeliverFrame(ws);

      // The connection (and every other chat on it) stays healthy.
      await sendHeartbeat(ws);
      expect(closed).toBe(false);

      // First attempt recorded; the row keeps `delivered` so bind/recovery
      // retries it (delivery-first compatibility, review round 3).
      const rows = await loadEntryStatuses(agent.inboxId, chat.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("delivered");
    } finally {
      await closeSocket(ws);
    }
  }, 30000);

  it("delivers an already-stored over-cap trigger once the serialization fits again", async () => {
    // Compatibility case for an existing accepted trigger (review round 3):
    // a stored row that is over-cap on one delivery cycle must not be
    // quarantined while it can still be delivered. The sender retries on
    // every recovery cycle; the recovery lever is a raised
    // `config.inbox.deliverFrameMaxBytes` (real ops would restart the server
    // with it, the test boots a second app on the same DB), and the
    // receiving client widens its own `maxPayload` override to match. The
    // stored trigger is preserved and delivered instead of dropped.
    const { admin, agent, chat, ws } = await createRecipientAndChat("ws-frame-retry");
    try {
      const trigger = await sendMessage(app.db, chat.id, admin.humanAgentUuid, {
        source: "api",
        format: "text",
        content: "z".repeat(9 * 1024 * 1024),
        metadata: { mentions: [agent.uuid] },
      });

      // Attempt 1 under the 8 MiB default: withheld, attempt recorded,
      // entry stays `delivered` for recovery.
      await app.notifier.notify(agent.inboxId, trigger.message.id);
      await expectNoDeliverFrame(ws);
      let rows = await loadEntryStatuses(agent.inboxId, chat.id);
      expect(rows[0]?.status).toBe("delivered");
      await closeSocket(ws);

      // Recovery cycle: server restarted with a raised deliverFrameMaxBytes
      // (same shared test DB), client reconnects with a 16 MiB receiver.
      // Bind resets the delivered row to pending, the drain re-serializes
      // within the raised bound, and the stored trigger lands.
      const wideApp = await createTestApp({ inbox: { deliverFrameMaxBytes: 16 * 1_048_576 } });
      await wideApp.listen({ port: 0, host: "127.0.0.1" });
      const wideAddr = wideApp.server.address();
      if (!wideAddr || typeof wideAddr === "string") throw new Error("wide test server has no address");
      const wideWsUrl = `ws://127.0.0.1:${wideAddr.port}/api/v1/agent/ws/client`;
      const wideWs = new WebSocket(wideWsUrl, { maxPayload: 16 * 1_048_576 });
      await new Promise<void>((resolve, reject) => {
        wideWs.once("open", () => resolve());
        wideWs.once("error", reject);
      });
      try {
        wideWs.send(JSON.stringify({ type: "auth", token: admin.accessToken }));
        await waitForFrame(wideWs, (m) => (m as { type?: string }).type === "auth:ok");
        wideWs.send(JSON.stringify({ type: "client:register", clientId: admin.clientId }));
        await waitForFrame(wideWs, (m) => (m as { type?: string }).type === "client:registered");
        wideWs.send(
          JSON.stringify({
            type: "agent:bind",
            agentId: agent.uuid,
            ref: "bind-wide",
            runtimeType: agent.runtimeProvider,
            runtimeVersion: "0.0.0",
          }),
        );
        await waitForFrame(wideWs, (m) => (m as { type?: string }).type === "agent:bound");

        const framesPromise = collectDeliverFrames(wideWs, 1);
        await sendHeartbeat(wideWs);
        const [frame] = await framesPromise;
        if (!frame) throw new Error("missing inbox:deliver frame after recovery");
        expect(frame.message.id).toBe(trigger.message.id);

        const ackPromise = waitForFrame(wideWs, (m) => (m as { type?: string }).type === "inbox:ack:accepted");
        wideWs.send(JSON.stringify({ type: "inbox:ack", entryId: frame.entryId, ref: "recovered" }));
        const ack = (await ackPromise) as { disposition?: string };
        expect(ack.disposition).toBe("acked");

        rows = await loadEntryStatuses(agent.inboxId, chat.id);
        expect(rows[0]?.status).toBe("acked");
      } finally {
        await closeSocket(wideWs);
        await wideApp.close();
      }
    } finally {
      await closeSocket(ws);
    }
  }, 45000);

  it("quarantines an over-cap trigger after the final retry and lets the chat recover", async () => {
    const { admin, agent, chat, ws } = await createRecipientAndChat("ws-frame-terminal");
    try {
      const trigger = await sendMessage(app.db, chat.id, admin.humanAgentUuid, {
        source: "api",
        format: "text",
        content: "z".repeat(9 * 1024 * 1024),
        metadata: { mentions: [agent.uuid] },
      });

      // Three attempt cycles (INBOX_DELIVER_MAX_ATTEMPTS): each is a
      // recovery reset + drain. Attempts 1-2 withhold and keep the row
      // `delivered`; attempt 3 flips it to the terminal `undeliverable`.
      await app.notifier.notify(agent.inboxId, trigger.message.id);
      await expectNoDeliverFrame(ws);
      await sendHeartbeat(ws);

      for (let cycle = 2; cycle <= 3; cycle += 1) {
        // inbox:recover resets delivered rows for the chat; the drain that
        // follows makes the next attempt.
        const recoverPromise = waitForFrame(ws, (m) => (m as { type?: string }).type === "inbox:recover:accepted");
        ws.send(
          JSON.stringify({
            type: "inbox:recover",
            agentId: agent.uuid,
            chatId: chat.id,
            ref: `recover-cycle-${cycle}`,
          }),
        );
        const recovered = (await recoverPromise) as { resetCount?: number };
        expect(recovered.resetCount).toBe(1);
        await expectNoDeliverFrame(ws);
        await sendHeartbeat(ws);
      }

      const rows = await loadEntryStatuses(agent.inboxId, chat.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("undeliverable");

      // Terminal recovery: the chat's cursor is not wedged. A later message
      // in the same chat is claimed and delivered even though the earlier
      // undeliverable row sits behind it in the same chat.
      const followUp = await sendMessage(app.db, chat.id, admin.humanAgentUuid, {
        source: "api",
        format: "text",
        content: "after quarantine",
        metadata: { mentions: [agent.uuid] },
      });
      const framesPromise = collectDeliverFrames(ws, 1);
      await app.notifier.notify(agent.inboxId, followUp.message.id);
      const [frame] = await framesPromise;
      if (!frame) throw new Error("missing follow-up inbox:deliver frame");
      expect(frame.message.id).toBe(followUp.message.id);

      // ACKing the follow-up succeeds: ACK-through skips the undeliverable
      // row instead of rejecting with prefix_gap.
      const ackPromise = waitForFrame(ws, (m) => (m as { type?: string }).type === "inbox:ack:accepted");
      ws.send(JSON.stringify({ type: "inbox:ack", entryId: frame.entryId, ref: "after-terminal" }));
      const ack = (await ackPromise) as { disposition?: string };
      expect(ack.disposition).toBe("acked");

      const finalRows = await app.db
        .select({ messageId: inboxEntries.messageId, status: inboxEntries.status, notify: inboxEntries.notify })
        .from(inboxEntries)
        .where(and(eq(inboxEntries.inboxId, agent.inboxId), eq(inboxEntries.chatId, chat.id)));
      const terminalRow = finalRows.find((row) => row.messageId === trigger.message.id);
      expect(terminalRow?.status).toBe("undeliverable");
    } finally {
      await closeSocket(ws);
    }
  }, 45000);
});
