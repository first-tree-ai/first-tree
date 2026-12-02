import { describe, expect, it } from "vitest";
import { normalizeGithubWebhook } from "../services/scm/github/normalize.js";
import {
  createGithubPollDryRunState,
  type GithubPollCursor,
  type GithubPollFetch,
  GithubPollHttpError,
  type GithubPollResponse,
  githubPollDryRunFromEnvironment,
  isNewerThanCursor,
  parseGithubPollDryRunTargets,
  pollGithubRepository,
  runGithubPollDryRunOnce,
} from "../services/scm/github/poll.js";

const ORGANIZATION_ID = "org_1";
const REPOSITORY = "acme/widgets";
const CURSOR: GithubPollCursor = { updatedAt: "2026-11-17T08:00:00Z", entityNumber: 11 };
const NOW = "2026-11-17T09:00:00Z";

function fetchStub(respond: (url: URL) => { status?: number; body?: unknown; headers?: Record<string, string> }): {
  fetch: GithubPollFetch;
  calls: string[];
} {
  const calls: string[] = [];
  const fetchImpl: GithubPollFetch = async (raw) => {
    calls.push(raw);
    const url = new URL(raw);
    const { status = 200, body = [], headers = {} } = respond(url);
    const response: GithubPollResponse = {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => body,
    };
    return response;
  };
  return { fetch: fetchImpl, calls };
}

function issueRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9001,
    number: 12,
    title: "Add widget support",
    body: "Fixes #3",
    html_url: `https://github.com/${REPOSITORY}/pull/12`,
    state: "open",
    draft: false,
    created_at: "2026-11-17T07:00:00Z",
    updated_at: "2026-11-17T08:30:00Z",
    user: { login: "octocat", type: "User" },
    author_association: "OWNER",
    assignees: [],
    pull_request: {
      url: `https://api.github.com/repos/${REPOSITORY}/pulls/12`,
      html_url: `https://github.com/${REPOSITORY}/pull/12`,
      merged_at: null,
    },
    ...overrides,
  };
}

function commentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 5001,
    body: "Looks good to me",
    html_url: `https://github.com/${REPOSITORY}/pull/12#issuecomment-5001`,
    created_at: "2026-11-17T08:20:00Z",
    user: { login: "reviewer", type: "User" },
    author_association: "CONTRIBUTOR",
    ...overrides,
  };
}

function reviewRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 7001,
    body: "LGTM",
    state: "APPROVED",
    submitted_at: "2026-11-17T08:25:00Z",
    html_url: `https://github.com/${REPOSITORY}/pull/12#pullrequestreview-7001`,
    user: { login: "reviewer", type: "User" },
    author_association: "CONTRIBUTOR",
    ...overrides,
  };
}

describe("github poll cursor", () => {
  it("treats a null cursor as 'start now' and never as 'everything is new'", () => {
    expect(isNewerThanCursor("2026-11-17T08:30:00Z", 12, null)).toBe(false);
  });

  it("orders by updated_at, then by entity number", () => {
    expect(isNewerThanCursor("2026-11-17T08:30:00Z", 1, CURSOR)).toBe(true);
    expect(isNewerThanCursor("2026-11-17T07:59:00Z", 99, CURSOR)).toBe(false);
    expect(isNewerThanCursor(CURSOR.updatedAt, 12, CURSOR)).toBe(true);
    expect(isNewerThanCursor(CURSOR.updatedAt, 11, CURSOR)).toBe(false);
    expect(isNewerThanCursor(CURSOR.updatedAt, 10, CURSOR)).toBe(false);
  });
});

describe("github poll target configuration", () => {
  it("parses, normalizes and de-duplicates org/repo pairs", () => {
    expect(parseGithubPollDryRunTargets(" org_1:Acme/Widgets , org_1:acme/widgets, ,bad-entry,org_2:a/b ")).toEqual([
      { organizationId: "org_1", repository: "acme/widgets" },
      { organizationId: "org_2", repository: "a/b" },
    ]);
  });

  it("drops entries that are not 'org:owner/repo' instead of guessing", () => {
    expect(parseGithubPollDryRunTargets("owner/repo,org:repo,nothing")).toEqual([]);
    expect(parseGithubPollDryRunTargets(undefined)).toEqual([]);
  });

  it("stays disabled until the environment names repositories", () => {
    expect(githubPollDryRunFromEnvironment({})).toBeUndefined();
    expect(githubPollDryRunFromEnvironment({ FIRST_TREE_GITHUB_POLL_DRY_RUN: "org_1:acme/widgets" })).toEqual({
      targets: [{ organizationId: "org_1", repository: "acme/widgets" }],
      token: null,
    });
  });
});

describe("pollGithubRepository", () => {
  it("delivers nothing on the first poll, even if the listing is not empty", async () => {
    const { fetch } = fetchStub(() => ({ body: [issueRow()] }));

    const result = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: null,
      fetch,
      now: () => new Date(NOW),
    });

    expect(result.webhooks).toEqual([]);
    // The watermark starts at "now" — that is what makes the first poll
    // silent, and what the next poll measures against.
    expect(result.nextCursor).toEqual({ updatedAt: NOW, entityNumber: 0, continuation: null });
    // The watermark starts at "now", so the request itself asks for nothing
    // older than the watermark's own second — the no-backfill rule is enforced
    // at the query, not by filtering afterwards. One request, no per-entity
    // follow-ups.
    expect(result.requests).toBe(1);
  });

  it("turns a new comment into one event keyed by the GitHub comment id", async () => {
    const { fetch, calls } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) return { body: [issueRow()] };
      if (url.pathname.endsWith("/comments")) return { body: [commentRow()] };
      return { body: [] };
    });

    const result = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });

    expect(result.webhooks).toHaveLength(1);
    expect(result.webhooks[0]).toMatchObject({
      deliveryId: "github:issue_comment:5001",
      eventType: "issue_comment",
      action: "created",
      entityKey: `${REPOSITORY}#12`,
      kind: "commented",
      actor: "reviewer",
    });
    expect(result.nextCursor).toEqual({ updatedAt: "2026-11-17T08:30:00Z", entityNumber: 12, continuation: null });
    // The listing asks from one second below the watermark: GitHub's `since`
    // is strictly after, so asking from the watermark's own second hides every
    // entity that shares it.
    expect(calls.some((url) => new URL(url).searchParams.get("since") === "2026-11-17T07:59:59Z")).toBe(true);
  });

  it("produces no duplicate when the same window is polled twice", async () => {
    const { fetch } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) return { body: [issueRow()] };
      if (url.pathname.endsWith("/comments")) return { body: [commentRow()] };
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });
    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
    });

    expect(first.webhooks).toHaveLength(1);
    // Same data, later cursor: the entity is no longer newer, so it is never
    // re-synthesized. Duplicate suppression downstream is a second line of
    // defence, not the only one.
    expect(second.webhooks).toEqual([]);
  });

  it("synthesizes `opened` only for entities created after the watermark", async () => {
    const { fetch } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) {
        return { body: [issueRow({ created_at: "2026-11-17T08:10:00Z", updated_at: "2026-11-17T08:10:00Z" })] };
      }
      return { body: [] };
    });

    const result = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });

    expect(result.webhooks.map((webhook) => webhook.deliveryId)).toEqual(["github:issue:9001:opened"]);
    expect(result.webhooks[0]).toMatchObject({
      kind: "opened",
      eventType: "pull_request",
      entityKey: `${REPOSITORY}#12`,
    });
  });

  it("carries submitted reviews as their own event", async () => {
    const { fetch } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) return { body: [issueRow()] };
      if (url.pathname.endsWith("/comments")) return { body: [] };
      if (url.pathname.endsWith("/reviews")) return { body: [reviewRow()] };
      return { body: [] };
    });

    const result = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });

    expect(result.webhooks).toHaveLength(1);
    expect(result.webhooks[0]).toMatchObject({
      deliveryId: "github:pull_request_review:7001",
      eventType: "pull_request_review",
      kind: "reviewed",
      entityKey: `${REPOSITORY}#12`,
      actor: "reviewer",
    });
  });

  it("ignores a pending review that was never submitted", async () => {
    const { fetch } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) return { body: [issueRow()] };
      if (url.pathname.endsWith("/reviews")) return { body: [reviewRow({ submitted_at: null })] };
      return { body: [] };
    });

    const result = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });

    expect(result.webhooks).toEqual([]);
  });

  it("resumes comments and reviews on separate axes and advances only when both drain", async () => {
    // Page 1 of each stream is full at `perPage: 1`, so both cap out in the
    // first pass — the case the reviewer flagged: a review newer than every
    // comment must not move the *comment* query past comments nobody read.
    const { fetch, calls } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      if (url.pathname.endsWith("/issues")) return { body: page === 1 ? [issueRow()] : [] };
      if (url.pathname.endsWith("/comments")) {
        const since = url.searchParams.get("since") ?? "";
        const rows = [
          commentRow({ id: 5001, created_at: "2026-11-17T08:21:00Z" }),
          commentRow({ id: 5002, created_at: "2026-11-17T08:22:00Z" }),
        ].filter((row) => String(row.created_at) > since);
        return { body: page === 1 ? rows.slice(0, 1) : rows.slice(1, 2) };
      }
      if (url.pathname.endsWith("/reviews")) {
        const rows = [
          reviewRow({ id: 7001, submitted_at: "2026-11-17T08:40:00Z" }),
          reviewRow({ id: 7002, submitted_at: "2026-11-17T08:41:00Z" }),
        ];
        return { body: page === 1 ? rows.slice(0, 1) : page === 2 ? rows.slice(1, 2) : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    expect(first.truncated).toBe(true);
    expect(first.webhooks).toHaveLength(4);
    // The repository watermark does not move: the entity is only half read.
    expect(first.nextCursor?.updatedAt).toBe(CURSOR.updatedAt);
    expect(first.nextCursor?.continuation).toEqual({
      listing: {
        since: "2026-11-17T07:59:59Z",
        page: 1,
        announceSince: CURSOR.updatedAt,
        delivered: [
          "github:issue_comment:5001",
          "github:issue_comment:5002",
          "github:pull_request_review:7001",
          "github:pull_request_review:7002",
        ],
      },
      entity: {
        entityNumber: 12,
        commentsDone: false,
        commentPosition: { createdAt: "2026-11-17T08:22:00Z", id: 5002 },
        commentsSince: CURSOR.updatedAt,
        commentsPage: 3,
        reviewsDone: false,
        reviewsPage: 3,
      },
    });

    calls.length = 0;
    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    const commentRequest = calls.find((url) => new URL(url).pathname.endsWith("/comments"));
    const reviewRequests = calls.filter((url) => new URL(url).pathname.endsWith("/reviews"));
    // Comments resume after the last one read (08:22) — not after the newest
    // review (08:41), which is what the previous single-timestamp cursor did.
    // One second before the resume position, because `since` filters on
    // `updated_at`: asking from the position's own second would hide comments
    // created in it.
    expect(new URL(commentRequest as string).searchParams.get("since")).toBe("2026-11-17T08:21:59Z");
    // The review stream resumes at page 3 instead of re-reading pages 1-2.
    expect(new URL(reviewRequests[0] as string).searchParams.get("page")).toBe("3");

    // Both streams are drained now, so the entity is complete and the
    // repository watermark finally moves past it.
    expect(second.truncated).toBe(false);
    expect(second.webhooks).toEqual([]);
    expect(second.nextCursor).toEqual({
      updatedAt: "2026-11-17T08:30:00Z",
      entityNumber: 12,
      continuation: null,
    });
  });

  it("keeps a same-second comment group across a page boundary", async () => {
    const sameInstant = "2026-11-17T08:22:00Z";
    const { fetch } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const since = url.searchParams.get("since") ?? "";
      if (url.pathname.endsWith("/issues")) return { body: page === 1 ? [issueRow()] : [] };
      if (url.pathname.endsWith("/comments")) {
        const rows = [
          commentRow({ id: 5002, created_at: sameInstant }),
          commentRow({ id: 5003, created_at: sameInstant }),
        ].filter((row) => String(row.created_at) > since);
        // Page 1 of each pass is full, so the stream stays open until a page
        // comes back short.
        return { body: rows.length >= page ? [rows[page - 1]] : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 1,
    });
    expect(first.webhooks.map((webhook) => webhook.deliveryId)).toEqual(["github:issue_comment:5002"]);

    // Resume with headroom to page through the rest of the tie.
    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 3,
    });

    // The comment already read is not repeated, and the same-timestamp sibling
    // is not lost.
    expect(second.webhooks.map((webhook) => webhook.deliveryId)).toEqual(["github:issue_comment:5003"]);
    expect(second.nextCursor).toEqual({
      updatedAt: "2026-11-17T08:30:00Z",
      entityNumber: 12,
      continuation: null,
    });
  });

  it("announces an entity first reached on a resumed page of a timestamp group", async () => {
    // Reported on this head: three entities share `updated_at`, the page budget
    // is two, so the third is only reached on the resumed page. Its
    // `created_at` equals the watermark the first pass advanced to, and the
    // bound was recomputed from that watermark — so its `opened` event was
    // dropped even though its creation had never been announced. The bound has
    // to belong to the catch-up run, not to the moving watermark.
    const sameInstant = "2026-11-17T08:22:00Z";
    const rows = [12, 13, 14].map((number) =>
      issueRow({
        id: 9000 + number,
        number,
        created_at: sameInstant,
        updated_at: sameInstant,
        html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
      }),
    );
    // The reviewer added a comment and a review at the moving watermark.
    // GitHub's `since` is exclusive, and the local comparison used the same
    // moving bound, so both were dropped even though #14 had never been read.
    const catchUpComment = commentRow({ id: 8014, created_at: sameInstant });
    const catchUpReview = reviewRow({ id: 7014, submitted_at: sameInstant });
    const { fetch } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const since = url.searchParams.get("since") ?? "";
      if (url.pathname.endsWith("/issues")) {
        const visible = rows.filter((row) => String(row.updated_at) > since);
        return { body: visible.length >= page ? [visible[page - 1]] : [] };
      }
      if (url.pathname.endsWith("/issues/14/comments")) {
        const visible = [catchUpComment].filter((row) => String(row.created_at) > since);
        return { body: page === 1 ? visible : [] };
      }
      if (url.pathname.endsWith("/pulls/14/reviews")) {
        return { body: page === 1 ? [catchUpReview] : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 2,
    });
    expect(first.truncated).toBe(true);
    expect(first.webhooks.map((webhook) => webhook.deliveryId)).toContain("github:issue:9012:opened");

    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    // The third entity is reached here for the first time; its creation has
    // never been delivered, so it still has to be — and so do its comment and
    // review at the same second, which belong to the catch-up run.
    expect(second.truncated).toBe(false);
    expect(second.webhooks.map((webhook) => webhook.deliveryId)).toEqual(
      expect.arrayContaining([
        "github:issue:9014:opened",
        "github:issue_comment:8014",
        "github:pull_request_review:7014",
      ]),
    );
    expect(second.nextCursor).toEqual({
      updatedAt: sameInstant,
      entityNumber: 14,
      continuation: null,
    });
  });

  it("re-reads the listing when an entity inside the drained prefix moves", async () => {
    // A page number is a position only while the filtered list stands still.
    // An entity already read gets updated between passes, which moves it to the
    // end of `sort=updated` and shifts everything else one slot earlier, so the
    // recorded page pointed past an unread entity and the listing reported
    // itself drained. The scan has to recover that entity instead of stepping
    // over it.
    const t0 = "2026-11-17T08:22:00Z";
    const t9 = "2026-11-17T08:40:00Z";
    let shifted = false;
    const row12 = issueRow({
      id: 9012,
      number: 12,
      created_at: t0,
      updated_at: t0,
      html_url: `https://github.com/${REPOSITORY}/pull/12`,
    });
    const row13 = issueRow({
      id: 9013,
      number: 13,
      created_at: t0,
      updated_at: t0,
      html_url: `https://github.com/${REPOSITORY}/pull/13`,
    });
    const row14 = issueRow({
      id: 9014,
      number: 14,
      created_at: t0,
      updated_at: t0,
      html_url: `https://github.com/${REPOSITORY}/pull/14`,
    });
    const rows = [row12, row13, row14];
    const { fetch } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const since = url.searchParams.get("since") ?? "";
      if (url.pathname.endsWith("/issues")) {
        // 12 gets updated between passes, so it moves to the end of
        // `sort=updated` and every other entity shifts one slot earlier.
        const ordered = shifted ? [row13, row14, { ...row12, updated_at: t9 }] : rows;
        const visible = ordered.filter((row) => String(row.updated_at) > since);
        return { body: visible.length >= page ? [visible[page - 1]] : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 2,
    });
    expect(first.truncated).toBe(true);

    shifted = true;
    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 3,
    });

    // 14 sat behind the recorded page only because 12 moved; it is unread and
    // must still arrive.
    expect(second.rebased).toBe(true);
    expect(second.webhooks.map((webhook) => webhook.deliveryId)).toContain("github:issue:9014:opened");
  });

  it("withholds an event the same catch-up run already delivered", async () => {
    // A rebase replays the drained prefix, and an entity updated between passes
    // comes back with the same `opened` and the same comment ids. Three
    // entities, a page budget of two, the first one updated between passes so it
    // moved to the end of the listing: the rebase recovered the unread entity,
    // and then re-delivered the first entity's creation and comment.
    const t0 = "2026-11-17T08:22:00Z";
    const t9 = "2026-11-17T08:40:00Z";
    let shifted = false;
    const row = (number: number): Record<string, unknown> =>
      issueRow({
        id: 9000 + number,
        number,
        created_at: t0,
        updated_at: t0,
        html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
      });
    const row12 = row(12);
    const row13 = row(13);
    const row14 = row(14);
    const { fetch } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const since = url.searchParams.get("since") ?? "";
      const number = Number(url.pathname.split("/").at(-2));
      if (url.pathname.endsWith("/issues")) {
        const ordered = shifted ? [row13, row14, { ...row12, updated_at: t9 }] : [row12, row13, row14];
        const visible = ordered.filter((entry) => String(entry.updated_at) > since);
        return { body: visible.length >= page ? [visible[page - 1]] : [] };
      }
      if (url.pathname.endsWith("/comments")) {
        return { body: page === 1 ? [commentRow({ id: 6000 + number, created_at: "2026-11-17T08:22:30Z" })] : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 2,
    });
    expect(first.truncated).toBe(true);
    expect(first.repeated).toBe(0);
    // The run carries what it delivered, because the next pass may replay it.
    expect(first.nextCursor?.continuation?.listing?.delivered).toEqual([
      "github:issue:9012:opened",
      "github:issue_comment:6012",
      "github:issue:9013:opened",
      "github:issue_comment:6013",
    ]);

    shifted = true;
    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 4,
    });
    expect(second.rebased).toBe(true);
    // 14 is unread and arrives; 12's creation and comment were delivered by the
    // pass that capped out, so the run withholds the replays and counts them
    // apart from what it would deliver instead of reporting two deliveries.
    expect(second.webhooks.map((webhook) => webhook.deliveryId)).toEqual([
      "github:issue:9014:opened",
      "github:issue_comment:6014",
    ]);
    expect(second.repeated).toBe(2);
    const deliveredFirst = new Set(first.webhooks.map((webhook) => webhook.deliveryId));
    expect(second.webhooks.filter((webhook) => deliveredFirst.has(webhook.deliveryId))).toEqual([]);
    // The run finished, so nothing is left to suppress in the next one.
    expect(second.nextCursor?.continuation).toBeNull();
  });

  it("stops delivering when the run spends its delivery-id budget", async () => {
    // The page cap bounds pages, not events: an entity carries its own
    // paginated comments, so a run still inside the listing budget records far
    // more ids than it may keep. Past the budget it cannot recognise a replay,
    // and a rebase re-reads entities it would have to guess about — one entity
    // with 350 comments replays 351 events on its own. Guessing would report one
    // change twice, so the run withholds and says its observation is partial.
    const t0 = "2026-11-17T08:22:00Z";
    const t9 = "2026-11-17T08:40:00Z";
    const numbers = Array.from({ length: 501 }, (_, index) => 100 + index);
    const first = numbers[0];
    // Ids of their own: sharing them with the one-comment entities would make
    // the run read two different comments as one delivery.
    const busy = Array.from({ length: 350 }, (_, index) => 70_000 + index);
    let shifted = false;
    const { fetch } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const perPage = Number(url.searchParams.get("per_page") ?? 100);
      const since = url.searchParams.get("since") ?? "";
      if (url.pathname.endsWith("/issues")) {
        const visible = numbers
          .map((number) =>
            issueRow({
              id: 9000 + number,
              number,
              created_at: t0,
              updated_at: number === first && shifted ? t9 : t0,
              html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
            }),
          )
          .filter((entry) => String(entry.updated_at) > since)
          // GitHub answers `sort=updated`: an entity updated between passes
          // moves to the end of the listing, which is what makes the recorded
          // page number meaningless.
          .sort((left, right) =>
            String(left.updated_at) === String(right.updated_at)
              ? Number(left.number) - Number(right.number)
              : String(left.updated_at) < String(right.updated_at)
                ? -1
                : 1,
          );
        return { body: visible.slice((page - 1) * perPage, page * perPage) };
      }
      if (url.pathname.endsWith("/comments")) {
        const number = Number(url.pathname.split("/").at(-2));
        const ids = number === first ? busy : [6000 + number];
        return {
          body: ids.slice((page - 1) * perPage, page * perPage).map((id) => commentRow({ id, created_at: t0 })),
        };
      }
      return { body: [] };
    });

    const pass1 = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });
    const passes = [pass1];

    // 500 entities fit into the default page budget; one of them carries 350
    // comments, so the run records 1,349 ids and keeps the first 1,000.
    expect(pass1.truncated).toBe(true);
    expect(pass1.repeated).toBe(0);
    expect(pass1.withheld).toBe(349);
    expect(pass1.incomplete).toBe(true);
    expect(pass1.webhooks.length + pass1.dropped).toBe(1_000);
    expect(pass1.nextCursor?.continuation?.listing?.delivered).toHaveLength(1_000);

    // The busy entity moves to the end, so the recorded page cannot be trusted
    // and a later pass reaches it again with all 351 of its events.
    shifted = true;
    let cursor = pass1.nextCursor;
    for (let round = 0; round < 5 && cursor?.continuation !== null; round += 1) {
      const next = await pollGithubRepository({
        organizationId: ORGANIZATION_ID,
        repository: REPOSITORY,
        cursor,
        fetch,
      });
      passes.push(next);
      cursor = next.nextCursor;
    }

    const later = passes.slice(1);
    // Not one event is delivered again: the replay is recognised because the
    // run still holds every id it recorded, which is what the budget buys.
    expect(later.flatMap((pass) => pass.webhooks.map((webhook) => webhook.deliveryId))).toEqual([]);
    expect(later.reduce((total, pass) => total + pass.repeated, 0)).toBe(351);
    expect(later.some((pass) => pass.incomplete)).toBe(true);
    expect(cursor?.continuation).toBeNull();
  });

  it("keeps same-second entities that span multiple polls", async () => {
    // GitHub's `since` is strictly after the timestamp it is given, so asking
    // from the watermark's own second hid every entity that shared it. Three
    // entities share one `updated_at` and two of them fit into one page
    // budget: the third was never listed again, and never reached the local
    // `(updatedAt, entityNumber)` comparison that would have kept it.
    const sameInstant = "2026-11-17T08:22:00Z";
    const rows = [12, 13, 14].map((number) =>
      issueRow({
        id: 9000 + number,
        number,
        updated_at: sameInstant,
        html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
      }),
    );
    const { fetch } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const since = url.searchParams.get("since") ?? "";
      if (url.pathname.endsWith("/issues")) {
        const visible = rows.filter((row) => String(row.updated_at) > since);
        return { body: visible.length >= page ? [visible[page - 1]] : [] };
      }
      if (url.pathname.endsWith("/comments")) {
        const number = Number(url.pathname.split("/").at(-2));
        return { body: page === 1 ? [commentRow({ id: 6000 + number, created_at: "2026-11-17T08:22:30Z" })] : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    // Two entities fit into the page budget; the third is still behind the cap.
    expect(first.truncated).toBe(true);
    expect(first.webhooks.map((webhook) => webhook.deliveryId)).toEqual([
      "github:issue_comment:6012",
      "github:issue_comment:6013",
    ]);
    expect(first.nextCursor?.continuation).toEqual({
      listing: {
        since: "2026-11-17T07:59:59Z",
        page: 3,
        announceSince: CURSOR.updatedAt,
        delivered: ["github:issue_comment:6012", "github:issue_comment:6013"],
      },
      entity: null,
    });

    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    // The third entity is read on the next poll, and the two that were already
    // read are not repeated.
    expect(second.webhooks.map((webhook) => webhook.deliveryId)).toEqual(["github:issue_comment:6014"]);
    expect(second.nextCursor).toEqual({
      updatedAt: sameInstant,
      entityNumber: 14,
      continuation: null,
    });
  });

  it("keeps paging when one timestamp group is larger than the page budget", async () => {
    // The comment request used to restart at page one on every pass, so a group
    // of comments sharing a timestamp that does not fit into one page budget was
    // re-read forever: every pass emitted nothing and the position never moved.
    const sameInstant = "2026-11-17T08:22:00Z";
    const rows = [5002, 5003, 5004, 5005, 5006].map((id) => commentRow({ id, created_at: sameInstant }));
    const { fetch, calls } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      const since = url.searchParams.get("since") ?? "";
      if (url.pathname.endsWith("/issues")) return { body: page === 1 ? [issueRow()] : [] };
      if (url.pathname.endsWith("/comments")) {
        const visible = rows.filter((row) => String(row.created_at) > since);
        return { body: visible.length >= page ? [visible[page - 1]] : [] };
      }
      return { body: [] };
    });

    let cursor: GithubPollCursor | null = CURSOR;
    const delivered: string[] = [];
    for (let pass = 0; pass < 6; pass += 1) {
      const result = await pollGithubRepository({
        organizationId: ORGANIZATION_ID,
        repository: REPOSITORY,
        cursor,
        fetch,
        perPage: 1,
        maxPages: 2,
      });
      delivered.push(...result.webhooks.map((webhook) => webhook.deliveryId));
      cursor = result.nextCursor;
      if (!result.truncated) break;
    }

    // Every comment of the group arrives exactly once, ...
    expect(delivered).toEqual([
      "github:issue_comment:5002",
      "github:issue_comment:5003",
      "github:issue_comment:5004",
      "github:issue_comment:5005",
      "github:issue_comment:5006",
    ]);
    // ... and the request paged forward instead of re-reading the same prefix.
    // The bound narrows to the last comment read, so it moves once the position
    // leaves the group; the page restarts at one for the new list and keeps
    // moving forward from there.
    const pages = calls
      .filter((url) => new URL(url).pathname.endsWith("/comments"))
      .map((url) => new URL(url).searchParams.get("page"));
    expect(pages).toEqual(["1", "2", "1", "2", "3", "4", "5", "6"]);
    expect(cursor).toEqual({
      updatedAt: "2026-11-17T08:30:00Z",
      entityNumber: 12,
      continuation: null,
    });
  });

  it("does not re-read a stream that already finished", async () => {
    const { fetch, calls } = fetchStub((url) => {
      const page = Number(url.searchParams.get("page"));
      if (url.pathname.endsWith("/issues")) return { body: page === 1 ? [issueRow()] : [] };
      if (url.pathname.endsWith("/comments")) return { body: [] }; // drained at once
      if (url.pathname.endsWith("/reviews")) {
        return { body: page === 1 ? [reviewRow({ id: 7001 })] : page === 2 ? [reviewRow({ id: 7002 })] : [] };
      }
      return { body: [] };
    });

    const first = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    expect(first.webhooks).toHaveLength(2);
    expect(first.nextCursor?.continuation).toMatchObject({
      entity: { commentsDone: true, reviewsDone: false, reviewsPage: 3 },
    });

    calls.length = 0;
    const second = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: first.nextCursor,
      fetch,
      perPage: 1,
      maxPages: 2,
    });

    // The finished comment stream is not requested again; only the reviews
    // continue, from the page after the last one read.
    expect(calls.some((url) => new URL(url).pathname.endsWith("/comments"))).toBe(false);
    expect(
      new URL(calls.find((url) => new URL(url).pathname.endsWith("/reviews")) as string).searchParams.get("page"),
    ).toBe("3");
    expect(second.webhooks).toEqual([]);
    expect(second.nextCursor).toEqual({
      updatedAt: "2026-11-17T08:30:00Z",
      entityNumber: 12,
      continuation: null,
    });
  });

  it("surfaces a rate-limit refusal with the time to wait", async () => {
    // Relative to the wall clock, not to the fixture: a reset time in the past
    // legitimately means "retry now", which would make this case time-dependent.
    const reset = String(Math.floor(Date.now() / 1000) + 60);
    const { fetch } = fetchStub(() => ({
      status: 403,
      body: { message: "API rate limit exceeded" },
      headers: { "x-ratelimit-reset": reset },
    }));

    const failure = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    }).catch((thrown: unknown) => thrown);

    expect(failure).toBeInstanceOf(GithubPollHttpError);
    expect((failure as GithubPollHttpError).status).toBe(403);
    expect((failure as GithubPollHttpError).retryAfterMs).toBeGreaterThan(0);
  });

  it("reuses the shared normalizer, so polled and webhook events agree", async () => {
    const comment = commentRow();
    const issue = issueRow();
    const { fetch } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) return { body: [issue] };
      if (url.pathname.endsWith("/comments")) return { body: [comment] };
      return { body: [] };
    });

    const polled = await pollGithubRepository({
      organizationId: ORGANIZATION_ID,
      repository: REPOSITORY,
      cursor: CURSOR,
      fetch,
    });
    const fromWebhook = normalizeGithubWebhook(
      "issue_comment",
      {
        action: "created",
        repository: { full_name: REPOSITORY },
        sender: comment.user,
        issue: {
          number: issue.number,
          title: issue.title,
          body: issue.body,
          html_url: issue.html_url,
          state: issue.state,
          draft: issue.draft,
          assignees: issue.assignees,
          author_association: issue.author_association,
          user: issue.user,
          pull_request: issue.pull_request,
        },
        comment: {
          body: comment.body,
          html_url: comment.html_url,
          author_association: comment.author_association,
          user: comment.user,
        },
      },
      {
        provider: "github",
        source: { organizationId: ORGANIZATION_ID, externalId: `poll:${REPOSITORY}` },
        stableDeliveryId: "github:issue_comment:5001",
        ingressAuthority: "verified_signature",
      },
    );

    // The two ingresses differ in exactly the two fields that describe the
    // ingress: the delivery id and the authority. Everything a card, an
    // audience resolver or an entity projection reads must be identical.
    const semantic = (event: NonNullable<typeof fromWebhook.event>) => {
      const { stableDeliveryId: _deliveryId, ingressAuthority: _authority, ...rest } = event;
      return rest;
    };
    expect(semantic(polled.webhooks[0]?.webhook.event as NonNullable<typeof fromWebhook.event>)).toEqual(
      semantic(fromWebhook.event as NonNullable<typeof fromWebhook.event>),
    );
  });
});

describe("runGithubPollDryRunOnce", () => {
  it("counts what it would deliver and keeps its cursor between passes", async () => {
    let phase = 1;
    const { fetch } = fetchStub((url) => {
      if (url.pathname.endsWith("/issues")) {
        return { body: [issueRow(phase === 1 ? {} : { updated_at: "2026-11-17T08:50:00Z" })] };
      }
      if (url.pathname.endsWith("/comments")) {
        return { body: phase === 1 ? [] : [commentRow({ created_at: "2026-11-17T08:45:00Z" })] };
      }
      return { body: [] };
    });
    const state = createGithubPollDryRunState();
    const targets = [
      { organizationId: ORGANIZATION_ID, repository: REPOSITORY },
      { organizationId: ORGANIZATION_ID, repository: "acme/other" },
    ];

    // Pin "now" so the first pass starts its watermark before the fixture
    // times; otherwise the assertion depends on the wall clock.
    const now = () => new Date("2026-11-17T08:05:00Z");
    const first = await runGithubPollDryRunOnce({ targets, state, fetch, now });
    phase = 2;
    const second = await runGithubPollDryRunOnce({ targets, state, fetch, now });
    const third = await runGithubPollDryRunOnce({ targets, state, fetch, now });

    expect(first.repositories).toBe(2);
    // The first pass establishes the watermark; it never backfills history.
    expect(first.wouldDeliver).toBe(0);
    // One new comment per repository once the data actually moved.
    expect(second.wouldDeliver).toBe(2);
    expect(second.failures).toBe(0);
    expect(state.size).toBe(2);
    // The in-memory cursor advanced, so the third pass is quiet.
    expect(third.wouldDeliver).toBe(0);
  });

  it("isolates one failing repository from the rest", async () => {
    const { fetch } = fetchStub((url) => {
      if (url.pathname.includes("acme/broken")) return { status: 404, body: { message: "Not Found" } };
      if (url.pathname.endsWith("/issues")) return { body: [issueRow()] };
      return { body: [] };
    });

    const summary = await runGithubPollDryRunOnce({
      targets: [
        { organizationId: ORGANIZATION_ID, repository: "acme/broken" },
        { organizationId: ORGANIZATION_ID, repository: REPOSITORY },
      ],
      state: createGithubPollDryRunState(),
      fetch,
    });

    expect(summary.failures).toBe(1);
    expect(summary.repositories).toBe(2);
    // The healthy repository was still polled.
    expect(summary.requests).toBeGreaterThan(0);
  });

  it("does not let a second tick share the cursor of a running poll", async () => {
    // The interval does not wait for the previous tick. Two passes reading one
    // cursor each build their own delivery-id set from the same starting point,
    // so both deliver what they see, and the pass that ends last writes its older
    // cursor over the newer one — the same event twice and a cursor that went
    // backwards.
    const t0 = "2026-11-17T08:22:00Z";
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    const fetchImpl: GithubPollFetch = async (raw) => {
      const url = new URL(raw);
      if (!held && url.pathname.endsWith("/issues")) {
        // The older pass is parked here, mid-listing, when the next tick fires.
        held = true;
        await gate;
      }
      const body = url.pathname.endsWith("/issues")
        ? [issueRow({ id: 9001, number: 12, created_at: t0, updated_at: t0 })]
        : [];
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body } as GithubPollResponse;
    };
    const state = createGithubPollDryRunState();
    const targets = [{ organizationId: ORGANIZATION_ID, repository: REPOSITORY }];
    const now = () => new Date("2026-11-17T08:05:00Z");

    const first = runGithubPollDryRunOnce({ targets, state, fetch: fetchImpl, now });
    // The first pass reached the held request synchronously; a second tick now.
    expect(held).toBe(true);
    const second = await runGithubPollDryRunOnce({ targets, state, fetch: fetchImpl, now });

    expect(second.skipped).toBe(1);
    expect(second.wouldDeliver).toBe(0);
    // The skipped tick must not touch the cursor the running pass owns.
    expect(state.size).toBe(0);

    release();
    const firstResult = await first;
    expect(firstResult.skipped).toBe(0);
    // The running pass owns the cursor: it is the only writer, so the watermark
    // it establishes cannot be overwritten by a pass that started earlier.
    expect(state.size).toBe(1);
    expect(state.get(`${ORGANIZATION_ID}\u0000${REPOSITORY}`)?.continuation).toBeNull();
  });

  it("polls the same repository again once the previous pass finished", async () => {
    // The guard is per in-flight pass, not a one-shot lock: a finished poll must
    // not stop the next tick.
    const t0 = "2026-11-17T08:22:00Z";
    const { fetch } = fetchStub((url) =>
      url.pathname.endsWith("/issues")
        ? { body: [issueRow({ id: 9001, number: 12, created_at: t0, updated_at: t0 })] }
        : { body: [] },
    );
    const state = createGithubPollDryRunState();
    const targets = [{ organizationId: ORGANIZATION_ID, repository: REPOSITORY }];
    const now = () => new Date("2026-11-17T08:05:00Z");

    const first = await runGithubPollDryRunOnce({ targets, state, fetch, now });
    const second = await runGithubPollDryRunOnce({ targets, state, fetch, now });

    expect(first.skipped).toBe(0);
    expect(second.skipped).toBe(0);
    // The first tick only establishes the watermark (a poll never backfills);
    // the second one is the tick that sees the change and delivers it once.
    expect(first.wouldDeliver).toBe(0);
    expect(second.wouldDeliver).toBe(1);
    expect(second.requests).toBeGreaterThan(0);
  });
});
