import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError } from "../errors.js";
import { GITHUB_API_BASE } from "../services/scm/github/api-base.js";
import {
  fetchInstallation,
  getRepository,
  listInstallationRepos,
  mintInstallationToken,
  refreshAppUserToken,
} from "../services/scm/github/app.js";
import { declareEntityFollow } from "../services/scm/github/entity-follow.js";
import { fetchWithDeadline, GITHUB_FETCH_DEADLINE_MS } from "../services/scm/github/fetch-deadline.js";
import { createUserRepo, listUserRepos } from "../services/scm/github/oauth.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Stub the global `fetch` (the layer `fetchWithDeadline` calls) with a
 * handler that never settles until its `init.signal` aborts — the stall
 * the deadline must break. Returns a getter because the signal is only
 * known once the call site invokes `fetch`.
 */
function stubGlobalFetchWithStall(): () => AbortSignal | undefined {
  let captured: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (_url, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("fetchWithDeadline must pass a signal");
      captured = signal;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    }),
  );
  return () => captured;
}

describe("fetchWithDeadline", () => {
  it("bounds the default deadline at 15s so credential-bearing requests cannot hang", () => {
    expect(GITHUB_FETCH_DEADLINE_MS).toBe(15_000);
  });

  it("aborts a stalled GitHub response with a stable error instead of hanging", async () => {
    const stalledSignal = stubGlobalFetchWithStall();
    await expect(fetchWithDeadline(`${GITHUB_API_BASE}/user`, undefined)).rejects.toMatchObject({
      name: "GithubRequestTimeoutError",
      message: expect.stringContaining(`timed out after ${GITHUB_FETCH_DEADLINE_MS}ms: ${GITHUB_API_BASE}/user`),
    });
    expect(stalledSignal()?.aborted).toBe(true);
  }, 20_000);

  it("aborts a stalled response quickly under a custom deadline", async () => {
    stubGlobalFetchWithStall();
    const started = Date.now();
    await expect(fetchWithDeadline(`${GITHUB_API_BASE}/user`, undefined, 50)).rejects.toMatchObject({
      name: "GithubRequestTimeoutError",
      message: expect.stringContaining("timed out after 50ms"),
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("leaves non-timeout failures untouched", async () => {
    const doFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("failed to fetch"));
    await expect(fetchWithDeadline(`${GITHUB_API_BASE}/user`, undefined, 50, doFetch)).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});

describe("credential-bearing call sites pass a deadline signal to fetch", () => {
  const INSTALLATION_BODY = {
    id: 1,
    account: { id: 5, login: "acme", type: "Organization" },
    permissions: {},
    events: [],
  };
  const TOKEN_BODY = {
    token: "ghs_fake_installation_token",
    expires_at: "2099-01-01T00:00:00Z",
    permissions: {},
    repository_selection: "all",
  };
  const REPO_BODY = {
    name: "repo",
    full_name: "owner/repo",
    owner: { login: "owner" },
    clone_url: "https://github.com/owner/repo.git",
    html_url: "https://github.com/owner/repo",
    private: false,
    default_branch: "main",
  };
  const REFRESH_BODY = {
    access_token: "access",
    refresh_token: "refresh",
    expires_in: 28_800,
    refresh_token_expires_in: 15_778_800,
    scope: "",
  };

  it.each([
    {
      name: "fetchInstallation (OAuth callback path)",
      body: INSTALLATION_BODY,
      call: () => fetchInstallation("app-jwt", 1),
    },
    { name: "mintInstallationToken (token mint)", body: TOKEN_BODY, call: () => mintInstallationToken("app-jwt", 1) },
    {
      name: "getRepository (Context Tree binding check)",
      body: REPO_BODY,
      call: () => getRepository("inst-token", "owner", "repo"),
    },
    {
      name: "listInstallationRepos (repo picker)",
      body: { repositories: [] },
      call: () => listInstallationRepos("inst-token", { maxPages: 1 }),
    },
    {
      name: "refreshAppUserToken (user-token refresh)",
      body: REFRESH_BODY,
      call: () => refreshAppUserToken("cid", "secret", "refresh"),
    },
    {
      name: "listUserRepos (OAuth repo picker)",
      body: [],
      call: () => listUserRepos("access-token", { maxPages: 1 }),
    },
    {
      name: "createUserRepo (repo create)",
      body: REPO_BODY,
      call: () => createUserRepo("access-token", { name: "new-repo", private: false }),
    },
  ])("$name", async ({ body, call }) => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_url, init) => {
        if (init?.signal) signals.push(init.signal);
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    await call();
    expect(signals.length).toBeGreaterThan(0);
    for (const signal of signals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
    }
  });
});

describe("declareEntityFollow bounds its own fetch default", () => {
  function fakeDbReturningInstallation(): Parameters<typeof declareEntityFollow>[0] {
    return {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              { installationId: 1234, suspendedAt: null, hubOrganizationId: "org", accountLogin: "acme" },
            ],
          }),
        }),
      }),
    } as unknown as Parameters<typeof declareEntityFollow>[0];
  }

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const followParams = {
    chatId: "chat",
    organizationId: "org",
    humanAgentId: "human",
    delegateAgentId: "delegate",
    boundVia: "human_declared",
    entity: "owner/repo#1",
    rebind: false,
  } as const;

  it("aborts a stalled token mint instead of hanging and maps it to its stable 503", async () => {
    const stalledSignal = stubGlobalFetchWithStall();
    const started = Date.now();
    const pending = declareEntityFollow(
      fakeDbReturningInstallation(),
      {
        appCredentials: { appId: "123456", privateKeyPem: privateKey },
      },
      followParams,
    );
    await expect(pending).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(stalledSignal()?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 25_000);
});
