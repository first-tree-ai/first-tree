import { ArrowRight, TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import { useSunsetState } from "../hooks/use-server-channel.js";
import { describeSunset, SUNSET_ANNOUNCEMENT_PATH } from "../lib/sunset.js";
import { isAskAgentNavLocked } from "./chat/ask-agent-nav-lock.js";

/**
 * Shutdown notice at the top of the landing page and the app shells. The
 * complete bar links to the announcement page.
 *
 * It renders only when the server publishes a shutdown time, so self-hosted
 * deployments of the same build never show it. It has no dismiss control on
 * purpose: a user who hides it could lose data.
 */
export function SunsetNotice() {
  const { sunsetAt } = useSunsetState();
  if (!sunsetAt) return null;
  const { ended, dateLabel, remainingLabel } = describeSunset(sunsetAt);

  return (
    <Link
      to={SUNSET_ANNOUNCEMENT_PATH}
      data-sunset-notice
      // A pending Ask agent attempt owns the current page. Do not unmount it.
      onClick={(event) => {
        if (isAskAgentNavLocked()) event.preventDefault();
      }}
      className="flex shrink-0 items-center justify-center gap-2 px-4 py-2 text-body focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      style={{
        background: "var(--color-warn-soft)",
        color: "var(--color-warn)",
        borderBottom: "var(--hairline) solid var(--border)",
      }}
    >
      <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className="min-w-0">
        <span className="font-medium">
          {ended
            ? `First Tree Cloud shut down on ${dateLabel}.`
            : `First Tree Cloud shuts down ${remainingLabel}, on ${dateLabel}.`}
        </span>{" "}
        Export your data and run your own server.
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 font-medium underline underline-offset-2">
        Details
        <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
      </span>
    </Link>
  );
}
