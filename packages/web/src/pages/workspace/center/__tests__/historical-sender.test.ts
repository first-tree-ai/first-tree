import { describe, expect, it } from "vitest";
import { EXTERNAL_SENDER_FALLBACK_NAME, historicalIntegrationSenderName } from "../historical-sender.js";

describe("historicalIntegrationSenderName", () => {
  it("uses the stored external author display name", () => {
    expect(historicalIntegrationSenderName({ feishu: { externalAuthor: { displayName: "  Lin\n Wei " } } })).toBe(
      "Lin Wei",
    );
  });

  it("falls back to a neutral label for missing or malformed metadata", () => {
    for (const metadata of [
      undefined,
      null,
      {},
      { feishu: "broken" },
      { feishu: { externalAuthor: null } },
      { feishu: { externalAuthor: { displayName: 42 } } },
      { feishu: { externalAuthor: { displayName: "   " } } },
    ]) {
      expect(historicalIntegrationSenderName(metadata)).toBe(EXTERNAL_SENDER_FALLBACK_NAME);
    }
  });
});
