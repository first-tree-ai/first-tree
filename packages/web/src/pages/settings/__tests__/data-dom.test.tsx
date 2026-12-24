// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api/client.js";
import { SettingsDataPage } from "../data.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const clientMocks = vi.hoisted(() => ({ apiFetchRaw: vi.fn() }));
vi.mock("../../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../api/client.js")>()),
  apiFetchRaw: clientMocks.apiFetchRaw,
}));
vi.mock("../../../auth/auth-context.js", () => ({
  useAuth: () => ({ organizationId: "org-target", teamDisplayName: "Acme" }),
}));

const HEADER = {
  type: "header",
  format: "first-tree-export",
  version: 1,
  exportedAt: "2026-12-24T00:00:00.000Z",
  source: { organizationId: "org-source", organizationName: "Old Team", humanAgentId: "human" },
};
const END = { type: "end", counts: { agents: 1, chats: 2, messages: 1200, attachments: 0, documents: 3, skills: 1 } };

function exportFile(records: unknown[]): File {
  return new File([records.map((record) => `${JSON.stringify(record)}\n`).join("")], "export.ndjson");
}

let root: Root | null = null;
let container: HTMLElement;

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((element) => element.textContent?.includes(text));
}

async function choose(file: File): Promise<void> {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("file input missing");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}

beforeEach(async () => {
  clientMocks.apiFetchRaw.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <SettingsDataPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("SettingsDataPage", () => {
  it("downloads the export and reports the counts", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    clientMocks.apiFetchRaw.mockResolvedValue(new Response(exportFile([HEADER, END])));
    await act(async () => button("Export data")?.click());
    await flush();
    expect(clientMocks.apiFetchRaw).toHaveBeenCalledWith("/orgs/org-target/data-transfer/export");
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Exported 2 chats, 1,200 messages");
  });

  it("does not save an export that was cut short", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    clientMocks.apiFetchRaw.mockResolvedValue(new Response(exportFile([HEADER])));
    await act(async () => button("Export data")?.click());
    await flush();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("incomplete");
  });

  it("previews a file, imports it, and shows the result", async () => {
    clientMocks.apiFetchRaw.mockResolvedValue(
      Response.json({
        agents: { created: 1, skipped: 0 },
        chats: { created: 2, skipped: 0 },
        messages: { created: 1200, skipped: 0 },
        attachments: { created: 0, skipped: 0, failed: 1 },
        documents: { created: 0, skipped: 0, disabled: 3 },
        skills: { created: 0, skipped: 0, failed: 0, forbidden: 1 },
      }),
    );
    const file = exportFile([HEADER, END]);
    await choose(file);
    expect(container.textContent).toContain("2 chats, 1,200 messages, 3 documents, and 1 skill from Old Team");
    expect(clientMocks.apiFetchRaw).not.toHaveBeenCalled();

    await act(async () => button("Import data")?.click());
    await flush();
    expect(clientMocks.apiFetchRaw).toHaveBeenCalledWith(
      "/orgs/org-target/data-transfer/import",
      expect.objectContaining({ method: "POST", body: file }),
    );
    expect(container.textContent).toContain("Imported 2 chats, 1,200 messages");
    expect(container.textContent).toContain("1 attachment did not fit");
    expect(container.textContent).toContain("3 documents not imported: set FIRST_TREE_DOCS_ENABLED=true");
    expect(container.textContent).toContain("1 skill not imported: ask a team admin");
  });

  it("accepts a file from before documents and skills were exported", async () => {
    await choose(exportFile([HEADER, { type: "end", counts: { agents: 1, chats: 2, messages: 5, attachments: 0 } }]));
    expect(container.textContent).toContain("0 documents, and 0 skills from Old Team");
    expect(button("Import data")).toBeDefined();
  });

  it("rejects wrong files before the upload", async () => {
    await choose(new File(["hello"], "notes.txt"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not a First Tree export");
    await choose(exportFile([{ ...HEADER, source: { ...HEADER.source, organizationId: "org-target" } }, END]));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("current team");
    expect(button("Import data")).toBeUndefined();
  });

  it("shows the server's reason when an import fails", async () => {
    clientMocks.apiFetchRaw.mockRejectedValue(new ApiError(403, "This Team has reached its agent limit (1)"));
    await choose(exportFile([HEADER, END]));
    await act(async () => button("Import data")?.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("agent limit (1).");
  });
});
