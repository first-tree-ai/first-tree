import { createServer, type Server as HttpServer } from "node:http";
import { INBOX_DELIVER_FRAME_MAX_BYTES, WS_CLIENT_MAX_PAYLOAD_BYTES } from "@first-tree/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { ClientConnection } from "../runtime/client-connection.js";

/** The bound shipped before the inbox-bundle review; kept as regression evidence. */
const PREVIOUS_CLIENT_MAX_PAYLOAD_BYTES = 1_048_576;

function buildInboxDeliverFrame(precedingCount: number) {
  return {
    type: "inbox:deliver",
    entryId: 42,
    inboxId: "inbox-1",
    chatId: "chat-1",
    message: {
      id: "01j-trigger",
      chatId: "chat-1",
      senderId: "human-1",
      senderKind: "member",
      senderProvider: null,
      format: "text",
      content: "trigger",
      metadata: {},
      inReplyTo: null,
      source: "api",
      createdAt: "2026-01-01T00:00:01.000Z",
      configVersion: 1,
      recipientMode: "full",
      precedingMessages: Array.from({ length: precedingCount }, (_, i) => ({
        id: `01j-preceding-${i}`,
        senderId: "human-1",
        senderKind: "member",
        senderProvider: null,
        format: "text",
        content: "p".repeat(200 * 1024),
        metadata: {},
        source: "api",
        createdAt: "2026-01-01T00:00:00.000Z",
      })),
    },
  };
}

/**
 * Regression (PERF-062): the client never set `maxPayload`, so `ws` used its
 * ~100 MiB default and buffered the whole frame before the message handler
 * ran `data.toString()` + `JSON.parse` on it. The client now caps inbound
 * frames at an explicit bound and surfaces an oversized frame as a typed
 * error instead of letting it through.
 */
describe("ClientConnection — inbound frame size cap", () => {
  let httpServer: HttpServer;
  let wss: WebSocketServer;
  let serverUrl: string;

  beforeEach(async () => {
    httpServer = createServer();
    wss = new WebSocketServer({ server: httpServer, path: "/api/v1/agent/ws/client" });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const addr = httpServer.address();
    if (!addr || typeof addr === "string") throw new Error("no server address");
    serverUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    // A rejected/aborted socket can still be half-open; terminate before
    // close() so a failed assertion cannot hang the hook.
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  it("derives the receiver bound from the sender's bundle cap", () => {
    // Receiver and sender share one constant so drift is impossible; the
    // exact value is pinned here so the default cannot silently move.
    expect(WS_CLIENT_MAX_PAYLOAD_BYTES).toBe(INBOX_DELIVER_FRAME_MAX_BYTES);
    expect(WS_CLIENT_MAX_PAYLOAD_BYTES).toBe(8 * 1_048_576);
  });

  it("rejects a frame over the configured bound with a diagnosable error", async () => {
    const maxPayload = 1024;
    wss.on("connection", (ws: WebSocket) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string };
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ type: "auth:ok" }));
          return;
        }
        if (msg.type === "client:register") {
          ws.send(JSON.stringify({ type: "client:registered" }));
          // One byte over the bound: the receiver must reject on the frame
          // header, before the payload is buffered.
          ws.send("x".repeat(maxPayload + 1));
        }
      });
    });

    const connection = new ClientConnection({
      serverUrl,
      clientId: "client_maxpayload",
      getAccessToken: async () => "test-token",
      maxPayload,
    });
    const errors: NodeJS.ErrnoException[] = [];
    let sawDisconnected = false;
    connection.on("error", (err) => {
      errors.push(err as NodeJS.ErrnoException);
    });
    connection.on("disconnected", () => {
      sawDisconnected = true;
    });

    // The server pushes the oversized frame on the same socket right after
    // `client:registered`, so whether the socket is still marked connected by
    // the time connect() resolves is inherently racy — the error/close below
    // is the assertion that matters.
    await connection.connect();

    await vi.waitFor(
      () => {
        expect(errors.map((e) => e.message)).toContain("Max payload size exceeded");
      },
      { timeout: 3_000, interval: 25 },
    );
    const oversize = errors.find((e) => e.message === "Max payload size exceeded");
    expect(oversize?.code).toBe("WS_ERR_UNSUPPORTED_MESSAGE_LENGTH");

    await vi.waitFor(() => expect(sawDisconnected).toBe(true), { timeout: 3_000, interval: 25 });

    await connection.disconnect();
  });

  it("still dispatches a frame under the bound", async () => {
    const maxPayload = 1024;
    wss.on("connection", (ws: WebSocket) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string };
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ type: "auth:ok" }));
          return;
        }
        if (msg.type === "client:register") {
          ws.send(JSON.stringify({ type: "client:registered" }));
          // A legitimate frame with room to spare before the bound.
          ws.send(
            JSON.stringify({
              type: "server:welcome",
              serverCommandVersion: "0.9.2",
              serverTimeMs: 1_700_000_000_000,
              padding: "p".repeat(256),
            }),
          );
        }
      });
    });

    const connection = new ClientConnection({
      serverUrl,
      clientId: "client_maxpayload_ok",
      getAccessToken: async () => "test-token",
      maxPayload,
    });
    const welcomes: unknown[] = [];
    connection.on("error", () => {});
    connection.on("server:welcome", (welcome) => welcomes.push(welcome));

    await connection.connect();
    await vi.waitFor(() => expect(welcomes).toHaveLength(1), { timeout: 3_000, interval: 25 });

    await connection.disconnect();
  });

  function serveInboxFrameOnRegister(frame: unknown) {
    wss.on("connection", (ws: WebSocket) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string };
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ type: "auth:ok" }));
          return;
        }
        if (msg.type === "client:register") {
          ws.send(JSON.stringify({ type: "client:registered" }));
          ws.send(JSON.stringify(frame));
        }
      });
    });
  }

  it("rejects a valid accumulated backlog under the old 1 MiB bound", async () => {
    // 10 preceding messages × 200 KiB ≈ 2 MB: every message is valid on its
    // own, but the bundle exceeds the pre-review 1 MiB receiver bound — the
    // legit-delivery flap the maintainer flagged on #2479.
    serveInboxFrameOnRegister(buildInboxDeliverFrame(10));
    const connection = new ClientConnection({
      serverUrl,
      clientId: "client_old_bound",
      getAccessToken: async () => "test-token",
      maxPayload: PREVIOUS_CLIENT_MAX_PAYLOAD_BYTES,
    });
    const errors: NodeJS.ErrnoException[] = [];
    let sawDisconnected = false;
    let sawDelivery = false;
    connection.on("error", (err) => errors.push(err as NodeJS.ErrnoException));
    connection.on("disconnected", () => {
      sawDisconnected = true;
    });
    connection.on("inbox:deliver", () => {
      sawDelivery = true;
    });

    await connection.connect();

    await vi.waitFor(() => expect(errors.map((e) => e.message)).toContain("Max payload size exceeded"), {
      timeout: 3_000,
      interval: 25,
    });
    expect(errors.find((e) => e.message === "Max payload size exceeded")?.code).toBe(
      "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH",
    );
    await vi.waitFor(() => expect(sawDisconnected).toBe(true), { timeout: 3_000, interval: 25 });
    expect(sawDelivery).toBe(false);

    await connection.disconnect();
  });

  it("delivers the same accumulated backlog under the derived bound", async () => {
    serveInboxFrameOnRegister(buildInboxDeliverFrame(10));
    const connection = new ClientConnection({
      serverUrl,
      clientId: "client_new_bound",
      getAccessToken: async () => "test-token",
    });
    const deliveries: Array<{ message: { precedingMessages: unknown[] } }> = [];
    connection.on("error", () => {});
    connection.on("inbox:deliver", (_inboxId, frame) => deliveries.push(frame));

    await connection.connect();
    await vi.waitFor(() => expect(deliveries).toHaveLength(1), { timeout: 3_000, interval: 25 });
    expect(deliveries[0]?.message.precedingMessages).toHaveLength(10);

    await connection.disconnect();
  });

  it("observes the local 1006 close when the old bound rejects a valid bundle", async () => {
    const frame = JSON.stringify(buildInboxDeliverFrame(10));
    wss.on("connection", (ws: WebSocket) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string };
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ type: "auth:ok" }));
          return;
        }
        if (msg.type === "client:register") {
          ws.send(JSON.stringify({ type: "client:registered" }));
          ws.send(frame);
        }
      });
    });

    const rawSocket = new WebSocket(`${serverUrl.replace("http://", "ws://")}/api/v1/agent/ws/client`, {
      maxPayload: PREVIOUS_CLIENT_MAX_PAYLOAD_BYTES,
    });
    await new Promise<void>((resolve, reject) => {
      rawSocket.once("open", () => resolve());
      rawSocket.once("error", reject);
    });
    rawSocket.on("error", () => {});
    const closed = new Promise<number>((resolve) => rawSocket.once("close", (code) => resolve(code)));

    rawSocket.send(JSON.stringify({ type: "auth", token: "local-test-token" }));
    await new Promise<void>((resolve) => rawSocket.once("message", () => resolve()));
    rawSocket.send(JSON.stringify({ type: "client:register", clientId: "client_raw_old_bound" }));

    // The receiver raises the error and drops the socket without a close
    // handshake, so the locally observed code is 1006, not 1009.
    await expect(closed).resolves.toBe(1006);
  });
});
