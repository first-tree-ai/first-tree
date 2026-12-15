// @vitest-environment happy-dom

import type { GithubAppInstallationOutput } from "@first-tree/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client.js";
import {
  buildTreeSeedTask,
  clearCreateTreeIntent,
  describeCreateFailure,
  hasCreateTreeIntent,
  installationReadiness,
  rememberCreateTreeIntent,
} from "../context-tree-create-flow.js";

function installation(overrides: Partial<GithubAppInstallationOutput> = {}): GithubAppInstallationOutput {
  return {
    installationId: 1,
    accountType: "User",
    accountLogin: "octo",
    accountGithubId: 2,
    permissions: { administration: "write", contents: "write", workflows: "write" },
    events: [],
    suspended: false,
    manageUrl: "https://github.com/settings/installations/1",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  clearCreateTreeIntent();
  vi.useRealTimers();
});

describe("installationReadiness", () => {
  it("classifies missing, suspended, short-permission, and ready installations", () => {
    expect(installationReadiness(null)).toEqual({ kind: "missing" });
    expect(installationReadiness(installation({ suspended: true }))).toEqual({
      kind: "suspended",
      manageUrl: "https://github.com/settings/installations/1",
    });
    expect(installationReadiness(installation({ permissions: { contents: "read", metadata: "read" } }))).toEqual({
      kind: "permissions",
      manageUrl: "https://github.com/settings/installations/1",
      missing: ["administration", "contents", "workflows"],
    });
    expect(installationReadiness(installation())).toEqual({ kind: "ready" });
  });
});

describe("describeCreateFailure", () => {
  it.each([
    [403, "installation_permissions_insufficient", "manage_installation", "Workflows write access"],
    [503, "no_installation", "connect_github", "GitHub isn't connected"],
    [503, "suspended", "manage_installation", "suspended"],
    [503, "not_configured", "retry", "isn't set up on this First Tree server"],
    [409, "context_tree_repo_owned_by_other_org", "retry", "another team's Context Tree"],
    [409, "context_tree_repo_access_required", "manage_installation", "can't access it yet"],
    [409, "repo_unavailable", "manage_installation", "repository access"],
    [409, "context_tree_repo_account_mismatch", "relink_github", "personal account"],
    [403, "github_user_token_required", "relink_github", "personal account"],
    [503, "github_user_token_required", "relink_github", "Reconnect GitHub"],
    [403, "refresh_failed", "relink_github", "session has expired"],
    [502, "upstream", "retry", "Couldn't reach GitHub"],
  ])("maps %s %s", (status, code, action, text) => {
    const failure = describeCreateFailure(new ApiError(status, "raw server text", undefined, code));
    expect(failure.action).toBe(action);
    expect(failure.code).toBe(code);
    expect(failure.message).toContain(text);
    expect(failure.message).not.toContain("raw server text");
  });

  it.each([
    [409, "reload", "already has a Context Tree"],
    [403, "reload", "Only Team admins"],
    [404, "reload", "isn't available"],
    [503, "retry", "isn't available right now"],
    [500, "retry", "Couldn't create the Context Tree"],
  ])("maps a code-less %s", (status, action, text) => {
    const failure = describeCreateFailure(new ApiError(status, "raw"));
    expect(failure.action).toBe(action);
    expect(failure.message).toContain(text);
  });

  it("treats non-API errors as retryable", () => {
    expect(describeCreateFailure(new TypeError("Failed to fetch"))).toMatchObject({ action: "retry", code: null });
  });
});

describe("create intent marker", () => {
  it("is scoped to one Team and expires", () => {
    vi.useFakeTimers();
    rememberCreateTreeIntent("org-1");
    expect(hasCreateTreeIntent("org-1")).toBe(true);
    expect(hasCreateTreeIntent("org-2")).toBe(false);
    expect(hasCreateTreeIntent(null)).toBe(false);
    vi.advanceTimersByTime(31 * 60 * 1000);
    expect(hasCreateTreeIntent("org-1")).toBe(false);
    expect(window.sessionStorage.getItem("context:create-tree-intent")).toBeNull();
  });

  it("clears only the named Team's marker when given one", () => {
    rememberCreateTreeIntent("org-2");
    clearCreateTreeIntent("org-1");
    expect(hasCreateTreeIntent("org-2")).toBe(true);
    clearCreateTreeIntent("org-2");
    expect(hasCreateTreeIntent("org-2")).toBe(false);
  });

  it("drops a corrupt marker", () => {
    window.sessionStorage.setItem("context:create-tree-intent", "{not json");
    expect(hasCreateTreeIntent("org-1")).toBe(false);
    expect(window.sessionStorage.getItem("context:create-tree-intent")).toBeNull();
  });
});

describe("buildTreeSeedTask", () => {
  const tree = { htmlUrl: "https://github.com/acme/acme-context-tree", branch: "main" as const };

  it("lists the repos and asks for a reviewed pull request", () => {
    const text = buildTreeSeedTask(tree, ["acme/api", "acme/web"]);
    expect(text).toContain("Context Tree repo: https://github.com/acme/acme-context-tree (branch main)");
    expect(text).toContain("- acme/api\n- acme/web");
    expect(text).toContain("context-tree-write");
    expect(text).toContain("Don't push to main directly");
  });

  it("caps a long repo list and handles a Team with none", () => {
    const many = Array.from({ length: 35 }, (_, i) => `acme/repo-${String(i).padStart(2, "0")}`);
    const text = buildTreeSeedTask(tree, many);
    expect(text).toContain("- acme/repo-29");
    expect(text).not.toContain("- acme/repo-30");
    expect(text).toContain("- …and 5 more");
    expect(buildTreeSeedTask(tree, [])).toContain("no code repos registered yet");
  });
});
