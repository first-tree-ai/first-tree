import type { Readable } from "node:stream";
import { BadRequestError } from "../../errors.js";

const NEWLINE = 0x0a;

export type NdjsonLimits = { maxBytes: number; maxLineBytes: number };
export type NdjsonLine = { lineNumber: number; value: unknown };

/**
 * Read a byte stream as NDJSON. Memory use stays below one line plus one chunk.
 *
 * The iterator does not destroy the stream when the consumer stops early. The
 * stream is the request socket, and the caller still has to send an error
 * response through it.
 */
export async function* readNdjson(stream: Readable, limits: NdjsonLimits): AsyncGenerator<NdjsonLine> {
  let totalBytes = 0;
  let lineNumber = 0;
  let pending: Buffer[] = [];
  let pendingBytes = 0;

  const append = (part: Buffer): void => {
    pendingBytes += part.byteLength;
    if (pendingBytes > limits.maxLineBytes) {
      throw new BadRequestError(`Line ${lineNumber + 1} of the import file is too long`);
    }
    if (part.byteLength > 0) pending.push(part);
  };
  const takeLine = (): NdjsonLine | null => {
    lineNumber++;
    const text = Buffer.concat(pending, pendingBytes).toString("utf8").trim();
    pending = [];
    pendingBytes = 0;
    return text.length === 0 ? null : { lineNumber, value: parseLine(text, lineNumber) };
  };

  for await (const raw of stream.iterator({ destroyOnReturn: false })) {
    const chunk: Buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    totalBytes += chunk.byteLength;
    if (totalBytes > limits.maxBytes) {
      throw new BadRequestError(`The import file is larger than the limit of ${limits.maxBytes} bytes`);
    }
    let start = 0;
    let end = chunk.indexOf(NEWLINE, start);
    while (end !== -1) {
      append(chunk.subarray(start, end));
      const line = takeLine();
      if (line) yield line;
      start = end + 1;
      end = chunk.indexOf(NEWLINE, start);
    }
    append(chunk.subarray(start));
  }
  const last = takeLine();
  if (last) yield last;
}

function parseLine(text: string, lineNumber: number): unknown {
  try {
    // PostgreSQL text and jsonb cannot store NUL characters.
    return JSON.parse(text, (_key, value: unknown) =>
      typeof value === "string" && value.includes("\0") ? value.replaceAll("\0", "") : value,
    );
  } catch {
    throw new BadRequestError(`Line ${lineNumber} of the import file is not valid JSON`);
  }
}
