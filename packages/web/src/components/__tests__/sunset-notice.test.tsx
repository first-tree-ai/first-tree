// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SunsetAnnouncementPage } from "../../pages/sunset-announcement.js";
import { addAskAgentNavLock, clearAskAgentNavLocks } from "../chat/ask-agent-nav-lock.js";
import { SunsetNotice } from "../sunset-notice.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const sunsetMock = vi.hoisted(() => ({ value: { sunsetAt: null as Date | null, settled: true } }));
const authMock = vi.hoisted(() => ({ value: { isAuthenticated: false } }));
vi.mock("../../hooks/use-server-channel.js", () => ({ useSunsetState: () => sunsetMock.value }));
vi.mock("../../auth/auth-context.js", () => ({ useAuth: () => authMock.value }));

let root: Root | null = null;

async function render(path: string): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/"
            element={
              <>
                <SunsetNotice />
                <p>Home</p>
              </>
            }
          />
          <Route path="/announcements/shutdown" element={<SunsetAnnouncementPage />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return container;
}

async function clickNotice(container: HTMLElement): Promise<void> {
  await act(async () => container.querySelector<HTMLElement>("[data-sunset-notice]")?.click());
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  clearAskAgentNavLocks();
  authMock.value.isAuthenticated = false;
});

describe("sunset notice and announcement", () => {
  it("shows nothing on a deployment without a shutdown time", async () => {
    sunsetMock.value.sunsetAt = null;
    expect((await render("/")).textContent).toBe("Home");
    expect((await render("/announcements/shutdown")).textContent).toBe("Home");
  });

  it("opens the announcement, which links to the export and the guide", async () => {
    sunsetMock.value.sunsetAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000);
    const container = await render("/");
    expect(container.textContent).toContain("shuts down in 7 days");
    await clickNotice(container);
    expect(container.querySelector("h1")?.textContent).toBe("First Tree Cloud is shutting down");
    const links = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toContain("/settings/data");
    expect(links.some((href) => href?.endsWith("/docs/self-hosting.md"))).toBe(true);
  });

  it("uses the past tense after the shutdown", async () => {
    sunsetMock.value.sunsetAt = new Date(Date.now() - 1_000);
    expect((await render("/")).textContent).toContain("shut down on");
    expect((await render("/announcements/shutdown")).textContent).toContain("has shut down");
  });

  it("does not leave the page while an Ask agent attempt is pending", async () => {
    sunsetMock.value.sunsetAt = new Date(Date.now() + 60_000);
    const container = await render("/");
    addAskAgentNavLock({ chatId: "chat-1", requestId: "req-1" });
    await clickNotice(container);
    expect(container.textContent).toContain("Home");
  });
});
