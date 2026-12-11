import { createServer, type Server as HttpServer } from "node:http";
import { WS_CLIENT_MAX_PAYLOAD_BYTES } from "@first-tree/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { ClientConnection } from "../runtime/client-connection.js";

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

  it("defaults to the shared protocol bound", () => {
    // The configured bound is what makes the library reject early; asserting
    // it here keeps the default from silently drifting back to 100 MiB.
    expect(WS_CLIENT_MAX_PAYLOAD_BYTES).toBe(1_048_576);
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
});
