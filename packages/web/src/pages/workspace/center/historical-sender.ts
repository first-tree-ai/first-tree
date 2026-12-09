/**
 * Display name for a historical message written by a removed IM integration
 * (`senderKind === "integration"`).
 *
 * Such a sender never resolves to an Agent, so its raw `senderId` must not be
 * shown. Older Feishu rows stored the external author's display name in
 * `metadata.feishu.externalAuthor.displayName`; read it defensively because
 * the shared Feishu schema no longer exists, and fall back to a neutral label.
 */
export const EXTERNAL_SENDER_FALLBACK_NAME = "External user";

function readRecord(value: unknown, key: string): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  const child: unknown = Reflect.get(value, key);
  return typeof child === "object" && child !== null && !Array.isArray(child) ? { ...child } : null;
}

export function historicalIntegrationSenderName(metadata: Record<string, unknown> | null | undefined): string {
  const author = readRecord(readRecord(metadata, "feishu"), "externalAuthor");
  const displayName = author?.displayName;
  if (typeof displayName === "string") {
    const trimmed = displayName.replace(/\s+/g, " ").trim();
    if (trimmed.length > 0) return trimmed;
  }
  return EXTERNAL_SENDER_FALLBACK_NAME;
}
