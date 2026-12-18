import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectDatabase, type Database } from "../db/connection.js";
import { chats } from "../db/schema/chats.js";
import { inboxEntries } from "../db/schema/inbox-entries.js";
import { messages } from "../db/schema/messages.js";
import { pruneStaleSilentEntries } from "../services/chat/inbox.js";
import { DEFAULT_ORG_ID } from "./setup.js";

/**
 * Regression test for the silent-row GC race (upstream Codex P2).
 *
 * `pruneStaleSilentEntries` selects candidate silent rows and deletes them
 * in the same transaction, but between the SELECT and the DELETE another
 * transaction (`promoteOrientationBootstrapForLegacyReuse` in
 * `services/onboarding-kickoff.ts`) can promote a pending silent row to
 * `notify=true`. Deleting by id alone would destroy the promoted trigger
 * row, so the agent would never be woken up.
 *
 * The fix re-checks the eligibility predicate inside the DELETE. Under PG
 * READ COMMITTED the DELETE re-evaluates its WHERE clause on rows that were
 * concurrently updated (EvalPlanQual), so a row that became `notify=true`
 * no longer qualifies and survives the sweep.
 *
 * The race is produced deterministically with a second database connection:
 * the racer transaction updates the row to `notify=true` and keeps the
 * transaction open (holding the row lock), the GC's DELETE then blocks on
 * that lock, and the racer commits only after the block is observed via
 * `pg_stat_activity` (`wait_event_type = 'Lock'`).
 */

const STALE_AGE_SECONDS = 60;

let db: Database;
let racer: ReturnType<typeof postgres>;

beforeAll(async () => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set — the server test setup must run first");
  db = connectDatabase(url);
  racer = postgres(url, { max: 1, onnotice: () => {} });
});

afterAll(async () => {
  await racer?.end();
  await db?.end();
});

async function seedSilentRow(opts: { status: "pending" | "acked" }): Promise<number> {
  const chatId = `chat_gc_race_${opts.status}_${crypto.randomUUID().slice(0, 8)}`;
  const messageId = `msg_gc_race_${crypto.randomUUID().slice(0, 8)}`;
  await db.insert(chats).values({ id: chatId, organizationId: DEFAULT_ORG_ID, type: "direct" });
  await db
    .insert(messages)
    .values({ id: messageId, chatId, senderId: "gc-race-sender", format: "text", content: "hi", source: "api" });
  const inserted = await db
    .insert(inboxEntries)
    .values({
      inboxId: `inbox_gc_race_${crypto.randomUUID().slice(0, 8)}`,
      messageId,
      chatId,
      notify: false,
      status: opts.status,
      // Older than the GC threshold so the stale-pending path picks it up.
      createdAt: new Date(Date.now() - 10 * 60 * 1000),
    })
    .returning({ id: inboxEntries.id });
  const id = inserted[0]?.id;
  if (id === undefined) throw new Error("failed to seed the silent inbox row");
  return id;
}

/** Poll `pg_stat_activity` until a statement is waiting on a lock in this DB. */
async function waitForBlockedStatement(timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db.execute<{ query: string; wait_event_type: string }>(sql`
      SELECT query, wait_event_type
        FROM pg_stat_activity
       WHERE datname = current_database()
         AND state = 'active'
         AND wait_event_type = 'Lock'
         AND query ILIKE '%inbox_entries%'
    `);
    const blocked = rows[0];
    if (blocked) return blocked.query;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting for the GC DELETE to block on a lock");
}

async function readRow(id: number): Promise<{ notify: boolean; status: string } | undefined> {
  const rows = await db
    .select({ notify: inboxEntries.notify, status: inboxEntries.status })
    .from(inboxEntries)
    .where(eq(inboxEntries.id, id));
  return rows[0];
}

async function countSilentRows(): Promise<number> {
  const rows = await db
    .select({ id: inboxEntries.id })
    .from(inboxEntries)
    .where(and(eq(inboxEntries.notify, false), eq(inboxEntries.status, "pending")));
  return rows.length;
}

/**
 * Open a second connection, flip the row to `notify=true` and hold the
 * transaction open (so the row lock is held). Resolves once the UPDATE has
 * actually been applied; the returned `commit` releases the transaction.
 */
async function holdPromotion(rowId: number): Promise<{ commit: () => Promise<void> }> {
  let signalUpdated!: () => void;
  const updated = new Promise<void>((resolve) => {
    signalUpdated = resolve;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const racerTx = racer.begin(async (tx) => {
    // `TransactionSql` drops the tagged-template call signature in the
    // postgres.js type definitions, so the parameterized `unsafe` form is
    // used here.
    await tx.unsafe("UPDATE inbox_entries SET notify = true WHERE id = $1", [rowId]);
    signalUpdated();
    await released;
  });
  // The UPDATE has to be applied (and the row lock taken) before the GC
  // starts, otherwise the GC would simply win the race.
  await updated;
  return {
    commit: async () => {
      release();
      await racerTx;
    },
  };
}

describe("silent inbox GC — concurrent promotion must survive the sweep", () => {
  it("keeps a stale pending row that a concurrent transaction promoted to notify=true", async () => {
    const rowId = await seedSilentRow({ status: "pending" });
    expect(await countSilentRows()).toBe(1);

    const promotion = await holdPromotion(rowId);

    try {
      // Not awaited on purpose: the GC blocks on the row lock.
      const gc = pruneStaleSilentEntries(db, STALE_AGE_SECONDS);
      const blockedQuery = await waitForBlockedStatement();
      expect(blockedQuery).toMatch(/delete from "inbox_entries"/i);

      // Let the racer commit; the blocked DELETE re-evaluates its predicate.
      await promotion.commit();
      const result = await gc;

      const row = await readRow(rowId);
      expect(row).toBeDefined();
      expect(row?.notify).toBe(true);
      expect(result.stalePendingDeleted).toBe(0);
      expect(await countSilentRows()).toBe(0);
    } finally {
      await promotion.commit().catch(() => undefined);
    }
  });

  it("keeps an acked row that a concurrent transaction promoted to notify=true", async () => {
    const rowId = await seedSilentRow({ status: "acked" });

    const promotion = await holdPromotion(rowId);

    try {
      const gc = pruneStaleSilentEntries(db, STALE_AGE_SECONDS);
      const blockedQuery = await waitForBlockedStatement();
      expect(blockedQuery).toMatch(/delete from "inbox_entries"/i);

      await promotion.commit();
      const result = await gc;

      const row = await readRow(rowId);
      expect(row).toBeDefined();
      expect(row?.notify).toBe(true);
      expect(result.ackedDeleted).toBe(0);
    } finally {
      await promotion.commit().catch(() => undefined);
    }
  });
});

describe("silent inbox GC — non-blocking try-lock under contention", () => {
  it("skips the tick immediately while another session holds the GC lock, then sweeps after unlock", async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set — the server test setup must run first");
    const rowId = await seedSilentRow({ status: "pending" });
    expect(await countSilentRows()).toBe(1);

    const locker = postgres(url, { max: 1, onnotice: () => {} });
    let lockedSweep: ReturnType<typeof pruneStaleSilentEntries> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await locker`SELECT pg_advisory_lock(hashtext('inbox_silent_row_gc'))`;

      lockedSweep = pruneStaleSilentEntries(db, STALE_AGE_SECONDS);
      const outcome = await Promise.race([
        lockedSweep.then((value) => ({ kind: "settled" as const, value })),
        new Promise<{ kind: "timeout" }>((resolve) => {
          timer = setTimeout(() => resolve({ kind: "timeout" }), 1_000);
        }),
      ]);
      clearTimeout(timer);

      expect(outcome.kind).toBe("settled");
      if (outcome.kind !== "settled") return;
      expect(outcome.value).toEqual({ ackedDeleted: 0, stalePendingDeleted: 0, batches: 0 });
      expect(await readRow(rowId)).toBeDefined();
    } finally {
      clearTimeout(timer);
      await locker`SELECT pg_advisory_unlock(hashtext('inbox_silent_row_gc'))`.catch(() => undefined);
      await locker.end();
      await lockedSweep?.catch(() => undefined);
    }

    const result = await pruneStaleSilentEntries(db, STALE_AGE_SECONDS);
    expect(result).toEqual({ ackedDeleted: 0, stalePendingDeleted: 1, batches: 1 });
    expect(await readRow(rowId)).toBeUndefined();
  });
});
