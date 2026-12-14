import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Windows checkouts with core.autocrlf materialize text files with CRLF while
// the committed manifest records SHA-256 over LF. Normalize the bytes we hash
// in memory only — never rewrite the file on disk.
export function hashArtifact(path) {
  const bytes = readFileSync(path);
  const normalized = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) continue;
    normalized[length] = bytes[i];
    length += 1;
  }
  return createHash("sha256").update(normalized.subarray(0, length)).digest("hex");
}
