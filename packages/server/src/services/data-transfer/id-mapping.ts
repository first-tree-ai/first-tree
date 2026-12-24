import { createHash } from "node:crypto";
import { DATA_EXPORT_ID_REGEX } from "@first-tree/shared";

const UUID_V7_TIMESTAMP_HEX_LENGTH = 12;

/**
 * Map ids of an export file to ids that belong to one importing member.
 *
 * The file is untrusted, so its ids are never used directly: a crafted file
 * could otherwise address rows of another Team. The map is deterministic for
 * each importing member. As a result, a second import of the same file finds
 * the existing rows and does not create duplicates.
 */
export class ImportIdMapper {
  constructor(
    private readonly importer: { memberId: string; humanAgentId: string },
    private readonly sourceHumanAgentId: string,
  ) {}

  map(sourceId: string): string {
    if (sourceId === this.sourceHumanAgentId) return this.importer.humanAgentId;
    return deriveId(this.importer.memberId, sourceId);
  }

  /**
   * Rewrite each string that is exactly an id, at any depth. Message content
   * and metadata refer to agents, messages, and attachments this way.
   */
  mapDeep(value: unknown): unknown {
    if (typeof value === "string") return DATA_EXPORT_ID_REGEX.test(value) ? this.map(value) : value;
    if (Array.isArray(value)) return value.map((entry) => this.mapDeep(entry));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.mapDeep(entry)]));
    }
    return value;
  }
}

/**
 * Keep the UUID version, and for v7 also the timestamp prefix. Message order
 * uses the id as a tie-breaker, and schemas validate the version.
 */
function deriveId(memberId: string, sourceId: string): string {
  const hash = createHash("sha256").update(`first-tree-import:${memberId}:${sourceId.toLowerCase()}`).digest("hex");
  const source = DATA_EXPORT_ID_REGEX.test(sourceId) ? sourceId.toLowerCase().replaceAll("-", "") : null;
  const sourceVersion = source?.charAt(12) ?? "4";
  const version = /[1-8]/.test(sourceVersion) ? sourceVersion : "4";
  const prefix = source && version === "7" ? source.slice(0, UUID_V7_TIMESTAMP_HEX_LENGTH) : hash.slice(0, 12);
  const variant = ((Number.parseInt(hash.charAt(16), 16) & 0x3) | 0x8).toString(16);
  const hex = `${prefix}${version}${hash.slice(13, 16)}${variant}${hash.slice(17, 32)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
