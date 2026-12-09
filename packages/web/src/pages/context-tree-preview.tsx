import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ContextType, useMemo } from "react";
import { Route, Routes } from "react-router";
import { AuthContext } from "../auth/auth-context.js";
import { PageHeader } from "../components/ui/page-header.js";
import { SettingsRepositoriesPage } from "./settings/repositories.js";
import { SettingsLayout } from "./settings.js";

/**
 * DEV-only visual preview for the Context setup. Renders the REAL full
 * Settings → Repositories page (sidebar + header + both repo models) in each
 * state. Mounted with a seeded React Query cache + a mock AuthContext so the
 * real components render with no backend.
 * Visual review only — buttons hit dead mocks.
 */

const ORG = "org-preview";

const BOUND = { repo: "https://github.com/acme/acme-context", branch: "main" };
const UNBOUND = { repo: null, branch: null };
const CODE_REPOSITORIES = [
  {
    id: "repo-web",
    organizationId: ORG,
    type: "repo",
    scope: "team",
    ownerAgentId: null,
    name: "first-tree",
    repoCanonicalKey: "github.com/acme/first-tree",
    defaultEnabled: "recommended",
    status: "active",
    payload: { url: "https://github.com/acme/first-tree.git", defaultBranch: "main" },
    createdBy: "member-preview",
    updatedBy: "member-preview",
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
  },
];
const GITHUB_APP_READY = {
  installationId: 42,
  accountLogin: "acme",
  accountType: "Organization",
  accountGithubId: 42,
  repositorySelection: "selected",
  permissions: { metadata: "read", pull_requests: "write" },
  events: ["pull_request"],
  suspended: false,
  manageUrl: "https://github.com/organizations/acme/settings/installations/42",
  createdAt: "2026-07-16T00:00:00.000Z",
  updatedAt: "2026-07-16T00:00:00.000Z",
};

type Seed = ReadonlyArray<readonly [readonly unknown[], unknown]>;

function useSeededClient(seed: Seed): QueryClient {
  return useMemo(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { staleTime: Number.POSITIVE_INFINITY, gcTime: Number.POSITIVE_INFINITY, retry: false },
      },
    });
    for (const [key, data] of seed) client.setQueryData([...key], data);
    return client;
  }, [seed]);
}

function mockAuth(role: string, onboardingCompletedAt: string | null): ContextType<typeof AuthContext> {
  return { role, organizationId: ORG, onboardingCompletedAt, meLoaded: true } as unknown as ContextType<
    typeof AuthContext
  >;
}

/** The REAL Settings → Repositories page (sidebar + header + panels) for one state. */
function FullPageCase({ title, authRole, seed }: { title: string; authRole: string; seed: Seed }) {
  const qc = useSeededClient(seed);
  const auth = mockAuth(authRole, "2026-01-01T00:00:00.000Z");
  return (
    <div style={{ marginBottom: "var(--sp-6)" }}>
      <div className="text-eyebrow" style={{ color: "var(--fg-3)", marginBottom: "var(--sp-2)" }}>
        {title}
      </div>
      <div
        style={{
          border: "var(--hairline) solid var(--border)",
          borderRadius: "var(--radius-panel)",
          overflow: "hidden",
          background: "var(--bg)",
        }}
      >
        <QueryClientProvider client={qc}>
          <AuthContext.Provider value={auth}>
            <Routes>
              <Route element={<SettingsLayout activePathname="/settings/repositories" />}>
                <Route path="*" element={<SettingsRepositoriesPage />} />
              </Route>
            </Routes>
          </AuthContext.Provider>
        </QueryClientProvider>
      </div>
    </div>
  );
}

export function ContextTreePreviewPage() {
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", padding: "var(--sp-6)" }}>
      <PageHeader title="Repositories — preview" subtitle="DEV-only visual review of repository settings." />

      <div style={{ marginTop: "var(--sp-5)" }}>
        <FullPageCase
          title="Settings → Repositories · admin, team HAS a tree"
          authRole="admin"
          seed={[
            [["team-resources"], CODE_REPOSITORIES],
            [["org-setting", ORG, "context_tree", "raw"], BOUND],
            [["github-app-installation", ORG], GITHUB_APP_READY],
          ]}
        />
        <FullPageCase
          title="Settings → Repositories · admin, no Context Tree yet"
          authRole="admin"
          seed={[
            [["team-resources"], CODE_REPOSITORIES],
            [["org-setting", ORG, "context_tree", "raw"], UNBOUND],
          ]}
        />
        <FullPageCase
          title="Settings → Repositories · member (read-only)"
          authRole="member"
          seed={[
            [["team-resources"], CODE_REPOSITORIES],
            [["org-setting", ORG, "context_tree", "safe"], BOUND],
            [["github-app-installation", ORG], GITHUB_APP_READY],
          ]}
        />
      </div>
    </div>
  );
}
