/** Normalize a GitHub repository reference (bare `owner/repo`, scp-like SSH, or HTTPS/SSH URL) to lowercase `owner/repo`. */
export function normalizeGithubRepo(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  const withoutGit = stripGitSuffix(raw);

  const bare = parseBareRepo(withoutGit);
  if (bare) return bare;

  const scpLike = parseScpLikeRepo(withoutGit);
  if (scpLike) return scpLike;

  return parseUrlRepo(withoutGit);
}

function stripGitSuffix(value: string): string {
  const withoutTrailingSlash = trimTrailingSlashes(value);
  return withoutTrailingSlash.endsWith(".git") ? withoutTrailingSlash.slice(0, -4) : withoutTrailingSlash;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(0, end);
}

function normalizeOwnerRepo(owner: string, repo: string): string | null {
  if (!owner || !repo) return null;
  if (owner.includes("/") || repo.includes("/")) return null;
  return `${owner}/${repo}`.toLowerCase();
}

function parseBareRepo(value: string): string | null {
  if (value.includes("://") || value.includes(":") || value.startsWith("/")) return null;
  const parts = value.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  return normalizeOwnerRepo(owner, repo);
}

function parseScpLikeRepo(value: string): string | null {
  if (value.includes("://")) return null;
  const match = /^(?:[^@\s/]+@)?([^:\s/]+):(.+)$/.exec(value);
  if (!match) return null;
  const host = match[1]?.toLowerCase();
  const path = match[2];
  if (host !== "github.com" || !path) return null;
  const parts = path.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  return normalizeOwnerRepo(owner, repo);
}

function parseUrlRepo(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== "github.com") return null;
  if (url.protocol !== "https:" && url.protocol !== "ssh:") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  return normalizeOwnerRepo(owner, repo);
}
