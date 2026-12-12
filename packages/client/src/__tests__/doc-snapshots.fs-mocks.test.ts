import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_ATTACHMENT_BYTES } from "@first-tree/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttachmentUploader, BuildDocAttachmentsOptions } from "../runtime/doc-snapshots.js";

const ORG_ID = "11111111-1111-4111-8111-111111111111";

function noopUploader(): BuildDocAttachmentsOptions {
  let seq = 0;
  const uploader: AttachmentUploader = {
    async uploadAttachment(o) {
      seq += 1;
      const bytes = Buffer.from(o.bytes);
      return {
        id: `00000000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`,
        mimeType: o.mimeType,
        filename: o.filename,
        sizeBytes: bytes.byteLength,
      };
    },
  };
  return { uploader, orgId: ORG_ID };
}

describe("buildMessageDocumentSnapshots — filesystem failure edges", () => {
  afterEach(() => {
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
  });

  it("reports a read failure as unreadable", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-read-fail-"));
    const target = join(root, "unreadable.md");
    await writeFile(target, "# unreadable\n", "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      return {
        ...actual,
        // Capture reads through `open` (stat-first, bounded read), so block
        // the handle instead of `readFile`.
        open: (path: string, flags?: string) => {
          if (path === targetReal) throw new Error("blocked open");
          return actual.open(path, flags);
        },
      };
    });

    try {
      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions, skipped } = await buildMessageDocumentSnapshots(
        "see unreadable.md",
        root,
        noopUploader(),
      );

      expect(refs).toEqual([]);
      expect(skipped).toBe(1);
      expect(failedMentions).toEqual([{ raw: "unreadable.md", reason: "unreadable" }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports a file that grows past the cap between stat and read as too-large", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-grow-race-"));
    const target = join(root, "growing.md");
    const grownBuf = Buffer.from(`# grown\n${"g".repeat(10 * 1024 * 1024 + 1)}`, "utf8");
    await writeFile(target, "# ok\n", "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      // The capture-time `stat` reports the grown file while the
      // resolution-time `stat` still sees the small one: the capture path
      // must then reject via its own stat/limit checks, not read 10 MiB.
      let captureStatSeen = false;
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal && captureStatSeen)
            return Promise.resolve({ size: grownBuf.byteLength, isFile: () => true });
          if (path === targetReal) captureStatSeen = true;
          return actual.stat(path);
        },
      };
    });

    try {
      await writeFile(join(root, "grown.md"), grownBuf);

      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions, skipped } = await buildMessageDocumentSnapshots(
        "see growing.md",
        root,
        noopUploader(),
      );

      expect(refs).toEqual([]);
      expect(skipped).toBe(1);
      expect(failedMentions).toEqual([{ raw: "growing.md", reason: "too-large" }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the growth fallback bounded: uploads a file that grew within the cap without a full-size re-read", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-grow-bounded-"));
    const target = join(root, "grew-slightly.md");
    // Both stat calls (resolution + capture) see 5 bytes; `open` exposes a
    // file that has grown to ~2 MiB — past the stat-size buffer but within
    // the 10 MiB cap. The continuation read must finish on the SAME handle,
    // bounded, without a full-size re-read.
    const smallBuf = Buffer.from("# ok\n", "utf8");
    const grownBuf = Buffer.from(`# grown within cap\n${"w".repeat(2 * 1024 * 1024)}\n`, "utf8");
    await writeFile(target, smallBuf, "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let statCalls = 0;
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal && statCalls < 2) {
            statCalls += 1;
            return Promise.resolve({ size: smallBuf.byteLength, isFile: () => true });
          }
          if (path === targetReal && statCalls === 2) {
            statCalls += 1;
            return Promise.resolve({ size: grownBuf.byteLength, isFile: () => true });
          }
          return actual.stat(path);
        },
        // The growth fallback must NOT re-read through readFile: the old
        // implementation allocated the whole grown file here.
        readFile: (path: string) => {
          if (path === targetReal) {
            throw new Error("readFile must not be used on the growth-fallback path");
          }
          return actual.readFile(path);
        },
        open: (path: string, flags?: string) => {
          if (path === targetReal) return actual.open(join(root, "grown.md"), flags);
          return actual.open(path, flags);
        },
      };
    });

    try {
      await writeFile(join(root, "grown.md"), grownBuf);

      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions, skipped } = await buildMessageDocumentSnapshots(
        "see grew-slightly.md",
        root,
        noopUploader(),
      );

      // The grown-but-in-cap file uploads successfully through the bounded
      // fallback, with the full grown byte length and matching sha.
      expect(refs).toHaveLength(1);
      expect(refs[0]?.size).toBe(grownBuf.byteLength);
      expect(refs[0]?.sha256).toBe(createHash("sha256").update(grownBuf).digest("hex"));
      expect(failedMentions).toEqual([]);
      expect(skipped).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps reading to EOF when the file grows again after the size sample", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-grow-again-"));
    const target = join(root, "grew-again.md");
    // 301 bytes. The stale sample says 100, but the file keeps growing after
    // it: the old re-stat fallback stopped at 100 and uploaded that prefix as
    // a complete file. The same-handle read must reach EOF.
    const fullBuf = Buffer.from(`# doc\n${"x".repeat(295)}`, "utf8");
    await writeFile(target, "# ok\n", "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let statCalls = 0;
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal) {
            statCalls += 1;
            // #1 resolution, #2 capture: small; #3 is the old fallback's
            // re-sample and reports a size the file has already outgrown.
            return Promise.resolve({ size: statCalls <= 2 ? 5 : 100, isFile: () => true });
          }
          return actual.stat(path);
        },
        open: (path: string, flags?: string) => {
          if (path !== targetReal) return actual.open(path, flags);
          return Promise.resolve({
            async read(buffer: Buffer, offset: number, length: number, at: number) {
              const bytesRead = Math.max(0, Math.min(length, fullBuf.length - at));
              if (bytesRead > 0) fullBuf.copy(buffer, offset, at, at + bytesRead);
              return { bytesRead, buffer };
            },
            async close() {},
          });
        },
      };
    });

    try {
      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions } = await buildMessageDocumentSnapshots("see grew-again.md", root, noopUploader());

      // The full grown file is uploaded, not the stale 100-byte prefix.
      expect(refs).toHaveLength(1);
      expect(refs[0]?.size).toBe(fullBuf.byteLength);
      expect(refs[0]?.sha256).toBe(createHash("sha256").update(fullBuf).digest("hex"));
      expect(failedMentions).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not throw when the file shrinks below the bytes already read", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-shrink-"));
    const target = join(root, "shrinking.md");
    const firstChunk = Buffer.from("# ok\n!", "utf8");
    await writeFile(target, firstChunk, "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let statCalls = 0;
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal) {
            statCalls += 1;
            // #1 resolution, #2 capture: 5 bytes; #3 (old fallback only)
            // reports a shrink below the 6 bytes already read — the old
            // `Buffer.allocUnsafe(size - total)` throws there.
            return Promise.resolve({ size: statCalls <= 2 ? 5 : 3, isFile: () => true });
          }
          return actual.stat(path);
        },
        open: (path: string, flags?: string) => {
          if (path !== targetReal) return actual.open(path, flags);
          let reads = 0;
          return Promise.resolve({
            async read(buffer: Buffer, offset: number, length: number) {
              reads += 1;
              if (reads > 1) return { bytesRead: 0, buffer };
              const bytesRead = Math.min(length, firstChunk.length);
              firstChunk.copy(buffer, offset, 0, bytesRead);
              return { bytesRead, buffer };
            },
            async close() {},
          });
        },
      };
    });

    try {
      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions } = await buildMessageDocumentSnapshots("see shrinking.md", root, noopUploader());

      // No RangeError: the capture completes with the bytes read before EOF.
      expect(refs).toHaveLength(1);
      expect(refs[0]?.size).toBe(firstChunk.byteLength);
      expect(failedMentions).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("retains only the bytes read when the continuation returns short reads", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-short-read-"));
    const target = join(root, "short-reads.md");
    // Both stat calls (resolution + capture) see 5 bytes; the handle then
    // serves a grown ~2 MiB file one byte at a time. Each short read used to
    // retain a full 64 KiB backing buffer via `chunk.subarray`, far exceeding
    // the bytes charged against the budget; the capture must retain only the
    // bytes actually read.
    const smallBuf = Buffer.from("# ok\n", "utf8");
    const grownBuf = Buffer.from(`# grown short reads\n${"s".repeat(2 * 1024 * 1024)}\n`, "utf8");
    await writeFile(target, smallBuf, "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let statCalls = 0;
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal) {
            statCalls += 1;
            return Promise.resolve({ size: statCalls <= 2 ? smallBuf.byteLength : 100, isFile: () => true });
          }
          return actual.stat(path);
        },
        open: (path: string, flags?: string) => {
          if (path !== targetReal) return actual.open(path, flags);
          return Promise.resolve({
            async read(buffer: Buffer, offset: number, _length: number, at: number) {
              // Serve exactly one byte per read (or nothing at EOF).
              const bytesRead = Math.max(0, Math.min(1, grownBuf.length - at));
              if (bytesRead > 0) grownBuf.copy(buffer, offset, at, at + bytesRead);
              return { bytesRead, buffer };
            },
            async close() {},
          });
        },
      };
    });

    try {
      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions } = await buildMessageDocumentSnapshots("see short-reads.md", root, noopUploader());

      // The full file is reassembled byte-by-byte, sha and size intact.
      expect(refs).toHaveLength(1);
      expect(refs[0]?.size).toBe(grownBuf.byteLength);
      expect(refs[0]?.sha256).toBe(createHash("sha256").update(grownBuf).digest("hex"));
      expect(failedMentions).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clamps the final continuation read to the remaining budget when the file grows past the cap", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-remainder-"));
    const target = join(root, "remainder.md");
    // Both stat calls (resolution + capture) see 5 bytes; the handle serves a
    // file larger than the cap. The growth pushes the read budget down to a
    // tiny remainder: the final read must request only the remaining budget
    // (never chunk.length), so no bytes beyond cap+1 are read or copied.
    const smallBuf = Buffer.from("# ok\n", "utf8");
    const grownBuf = Buffer.from(`# grown past cap\n${"p".repeat(10 * 1024 * 1024 + 100)}`, "utf8");
    await writeFile(target, smallBuf, "utf8");
    const targetReal = await realpath(target);

    let maxRequested = 0;
    let finalRequested = -1;
    let bytesReadTotal = 0;
    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let statCalls = 0;
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal) {
            statCalls += 1;
            return Promise.resolve({ size: statCalls <= 2 ? smallBuf.byteLength : 100, isFile: () => true });
          }
          return actual.stat(path);
        },
        open: (path: string, flags?: string) => {
          if (path !== targetReal) return actual.open(path, flags);
          return Promise.resolve({
            async read(buffer: Buffer, offset: number, length: number, at: number) {
              maxRequested = Math.max(maxRequested, length);
              const bytesRead = Math.max(0, Math.min(length, grownBuf.length - at));
              if (bytesRead > 0) grownBuf.copy(buffer, offset, at, at + bytesRead);
              if (bytesRead > 0) bytesReadTotal += bytesRead;
              if (bytesRead === 0 || bytesReadTotal > 10 * 1024 * 1024) finalRequested = length;
              return { bytesRead, buffer };
            },
            async close() {},
          });
        },
      };
    });

    try {
      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions } = await buildMessageDocumentSnapshots("see remainder.md", root, noopUploader());

      // The capture is rejected, and no read ever copied bytes past cap+1.
      expect(refs).toEqual([]);
      expect(failedMentions).toEqual([{ raw: "remainder.md", reason: "too-large" }]);
      expect(bytesReadTotal).toBeLessThanOrEqual(MAX_ATTACHMENT_BYTES + 1);
      // The final iteration clamps to the small remaining budget instead of
      // asking for the full chunk length.
      expect(finalRequested).toBeGreaterThan(0);
      expect(finalRequested).toBeLessThanOrEqual(maxRequested);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("treats a self stat failure during resolution as missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "doc-snap-stat-fail-"));
    const target = join(root, "stat-fail.md");
    await writeFile(target, "# stat fail\n", "utf8");
    const targetReal = await realpath(target);

    vi.resetModules();
    vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      return {
        ...actual,
        stat: (path: string) => {
          if (path === targetReal) throw new Error("blocked stat");
          return actual.stat(path);
        },
      };
    });

    try {
      const { buildMessageDocumentSnapshots } = await import("../runtime/doc-snapshots.js");
      const { refs, failedMentions } = await buildMessageDocumentSnapshots("see stat-fail.md", root, noopUploader());

      expect(refs).toEqual([]);
      expect(failedMentions).toEqual([{ raw: "stat-fail.md", reason: "missing" }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
