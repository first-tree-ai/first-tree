import { z } from "zod";
import { clientMessageSchema } from "./message.js";

/**
 * Hard upper bound on the serialized byte size of one `inbox:deliver` frame
 * (server → client). The sender trims bundled preceding context to fit, and
 * the client's inbound `maxPayload` is derived from this same constant
 * (`WS_CLIENT_MAX_PAYLOAD_BYTES`), so a conforming server cannot emit a frame
 * a conforming client rejects. `ws` compares payload length with a strict
 * `>`, so a frame exactly at the bound is accepted.
 *
 * Derivation:
 * - A message ingested over HTTP is bounded by Fastify's default `bodyLimit`
 *   of 1,048,576 bytes: the app sets no global override
 *   (`packages/server/src/app.ts`) and neither message route sets a
 *   route-level one (`packages/server/src/api/chats.ts` and
 *   `packages/server/src/api/agent/messages.ts`, both
 *   `POST /:chatId/messages`).
 * - One frame bundles that trigger with up to `PRECEDING_CONTEXT_MAX_ENTRIES`
 *   (50) preceding messages (`packages/server/src/services/chat/inbox.ts`).
 *   Serializing 1 trigger + 50 max-size messages measures 53,490,406 bytes
 *   (~51 MiB): empty `clientMessage` 415 B, empty `precedingMessage` 248 B,
 *   frame envelope 165 B, all measured with
 *   `Buffer.byteLength(JSON.stringify(...))`.
 * - That 51 MiB figure is not a universal ceiling: in-process `sendMessage`
 *   callers bypass HTTP, and stored `content`/`metadata` are JSONB with no
 *   schema byte cap. It only shows that a 1 MiB receiver bound sits below
 *   what the bundler can legitimately produce.
 *
 * Policy: bound the bundle instead of raising the receiver to ~51 MiB. 8 MiB
 * covers one maximum HTTP message eight times over, leaving ample room for
 * context and server-added metadata, while keeping the receiver's worst-case
 * buffer far below the 100 MiB `ws` default. Over-bound bundles are trimmed
 * oldest-first by the sender; the trigger is never trimmed.
 */
export const INBOX_DELIVER_FRAME_MAX_BYTES = 8 * 1_048_576;

/**
 * How many times the sender tries to push a trigger whose serialized frame
 * alone exceeds `INBOX_DELIVER_FRAME_MAX_BYTES` before the entry reaches the
 * terminal `undeliverable` status. The number is deliberately small: the
 * attempts happen across separate claim/send cycles (notify drain, heartbeat
 * repair, ack top-up), so 3 gives the row roughly one working session's worth
 * of second chances — long enough to ride out a transient client-side
 * condition (e.g. a debugging client with a wider `maxPayload` override
 * reconnecting), short enough that an over-bound trigger still settles
 * within a few drains instead of stalling the chat's ACK cursor
 * indefinitely. The sender-side bound itself is clamped to the protocol
 * constant (a one-sided raise would break the receiver negotiation), so
 * reaching this cap is final: reclaiming the message body is an explicit
 * management action, not a config change. Existing rows and
 * in-process producers have no write-side size guarantee, so this retry then
 * terminal-quarantine path is the compatibility bridge the #2479 review asked
 * for: delivery is preserved first, and the chat recovers instead of
 * blocking on `prefix_gap`.
 */
export const INBOX_DELIVER_MAX_ATTEMPTS = 3;

/**
 * server → client: a single inbox entry pushed over the active WS connection.
 *
 * `entryId` is the server-side `inbox_entries.id` the client must echo back
 * in `inbox:ack`. `clientMessageSchema` carries `precedingMessages`, so the
 * client-side dispatch logic handles the silent-context bundle uniformly.
 *
 * `.passthrough()` so a forward-rolling server may extend the frame without
 * breaking older clients that validate strictly. Older clients drop unknown
 * fields silently.
 */
export const inboxDeliverFrameSchema = z
  .object({
    type: z.literal("inbox:deliver"),
    entryId: z.number().int().nonnegative(),
    inboxId: z.string().min(1),
    chatId: z.string().nullable(),
    message: clientMessageSchema,
  })
  .passthrough();
export type InboxDeliverFrame = z.infer<typeof inboxDeliverFrameSchema>;

/**
 * client → server: ack for an `inbox:deliver` frame.
 */
export const inboxAckFrameSchema = z.object({
  type: z.literal("inbox:ack"),
  entryId: z.number().int().nonnegative(),
  ref: z.string().min(1).optional(),
});
export type InboxAckFrame = z.infer<typeof inboxAckFrameSchema>;

export const inboxAckAcceptedDispositionSchema = z.enum(["acked", "already_acked", "accepted_from_pending"]);
export type InboxAckAcceptedDisposition = z.infer<typeof inboxAckAcceptedDispositionSchema>;

export const inboxAckRejectedReasonSchema = z.enum([
  "not_found_or_not_bound",
  "failed_or_dead",
  "non_notify",
  "prefix_gap",
]);
export type InboxAckRejectedReason = z.infer<typeof inboxAckRejectedReasonSchema>;

export const inboxAckAcceptedFrameSchema = z.object({
  type: z.literal("inbox:ack:accepted"),
  entryId: z.number().int().nonnegative(),
  ref: z.string().min(1),
  disposition: inboxAckAcceptedDispositionSchema,
  ackedCount: z.number().int().nonnegative().optional(),
});
export type InboxAckAcceptedFrame = z.infer<typeof inboxAckAcceptedFrameSchema>;

export const inboxAckRejectedFrameSchema = z.object({
  type: z.literal("inbox:ack:rejected"),
  entryId: z.number().int().nonnegative(),
  ref: z.string().min(1),
  reason: inboxAckRejectedReasonSchema,
});
export type InboxAckRejectedFrame = z.infer<typeof inboxAckRejectedFrameSchema>;

/**
 * client → server: ask the server to reset delivered-but-unacked entries for
 * one chat back to pending so the active socket can redeliver them.
 */
export const inboxRecoverFrameSchema = z.object({
  type: z.literal("inbox:recover"),
  ref: z.string().min(1),
  agentId: z.string().min(1),
  chatId: z.string().min(1),
});
export type InboxRecoverFrame = z.infer<typeof inboxRecoverFrameSchema>;

export const inboxRecoverRejectedReasonSchema = z.enum(["agent_not_bound", "recover_failed"]);
export type InboxRecoverRejectedReason = z.infer<typeof inboxRecoverRejectedReasonSchema>;

export const inboxRecoverAcceptedFrameSchema = z.object({
  type: z.literal("inbox:recover:accepted"),
  ref: z.string().min(1),
  agentId: z.string().min(1),
  chatId: z.string().min(1),
  /** Rows the recovery reset from delivered back to pending. */
  resetCount: z.number().int().nonnegative(),
  /**
   * Authoritative unacked backlog for the chat scope: rows in EITHER
   * `pending` or `delivered`, counted inside the same serialized recovery
   * boundary. Only `0` proves every delivery in the chat settled — a plain
   * `resetCount` of 0 cannot, since unacked rows may already be `pending`
   * (e.g. after a bind reset). Optional so older servers stay compatible;
   * consumers must treat its absence as "unknown", never as zero.
   */
  unackedOutstanding: z.number().int().nonnegative().optional(),
});

/**
 * client → server: read-only settlement probe for concrete fenced
 * deliveries. The server answers, inside the same serialized recovery
 * boundary, which of the probed message ids have no unsettled
 * (pending/delivered) notify row in the chat scope — the only truth that
 * may clear a replay fence. Bounded per request; unrelated backlog size
 * must never dilute the answer.
 */
export const INBOX_FENCE_PROBE_MAX_IDS = 50;

export const inboxFenceProbeFrameSchema = z.object({
  type: z.literal("inbox:fence-probe"),
  ref: z.string().min(1),
  agentId: z.string().min(1),
  chatId: z.string().min(1),
  messageIds: z.array(z.string().min(1)).min(1).max(INBOX_FENCE_PROBE_MAX_IDS),
});
export type InboxFenceProbeFrame = z.infer<typeof inboxFenceProbeFrameSchema>;

export const inboxFenceProbeAcceptedFrameSchema = z.object({
  type: z.literal("inbox:fence-probe:accepted"),
  ref: z.string().min(1),
  agentId: z.string().min(1),
  chatId: z.string().min(1),
  /** Probed ids proven settled (no unsettled notify row for that delivery). */
  settledMessageIds: z.array(z.string().min(1)),
});
export type InboxFenceProbeAcceptedFrame = z.infer<typeof inboxFenceProbeAcceptedFrameSchema>;

export const inboxFenceProbeRejectedFrameSchema = z.object({
  type: z.literal("inbox:fence-probe:rejected"),
  ref: z.string().min(1),
  agentId: z.string().min(1),
  chatId: z.string().min(1).optional(),
  reason: inboxRecoverRejectedReasonSchema,
});
export type InboxFenceProbeRejectedFrame = z.infer<typeof inboxFenceProbeRejectedFrameSchema>;
export type InboxRecoverAcceptedFrame = z.infer<typeof inboxRecoverAcceptedFrameSchema>;

export const inboxRecoverRejectedFrameSchema = z.object({
  type: z.literal("inbox:recover:rejected"),
  ref: z.string().min(1),
  agentId: z.string().min(1),
  chatId: z.string().min(1).optional(),
  reason: inboxRecoverRejectedReasonSchema,
});
export type InboxRecoverRejectedFrame = z.infer<typeof inboxRecoverRejectedFrameSchema>;
