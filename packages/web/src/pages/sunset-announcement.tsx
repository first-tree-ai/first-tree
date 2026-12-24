import { ArrowLeft } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Link, Navigate } from "react-router";
import { useAuth } from "../auth/auth-context.js";
import { FirstTreeLogo } from "../components/first-tree-logo.js";
import { Button } from "../components/ui/button.js";
import { useSunsetState } from "../hooks/use-server-channel.js";
import { DATA_SETTINGS_PATH, describeSunset, SELF_HOSTING_GUIDE_URL, SOURCE_REPOSITORY_URL } from "../lib/sunset.js";

/** Public shutdown announcement. A deployment without a shutdown time has none. */
export function SunsetAnnouncementPage() {
  const { sunsetAt, settled } = useSunsetState();
  const { isAuthenticated } = useAuth();

  useEffect(() => {
    if (!sunsetAt) return;
    const previous = document.title;
    document.title = "First Tree Cloud is shutting down";
    return () => {
      document.title = previous;
    };
  }, [sunsetAt]);

  if (!settled) return null;
  if (!sunsetAt) return <Navigate to="/" replace />;
  const { ended, dateTimeLabel, remainingLabel } = describeSunset(sunsetAt);

  return (
    <div className="h-dvh-screen overflow-y-auto bg-background text-foreground">
      <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-6 py-4">
        <span className="flex items-center gap-2">
          <FirstTreeLogo width={16} height={18} />
          <span className="text-title">First Tree</span>
        </span>
        <Button asChild variant="ghost" size="sm">
          <Link to="/">
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            {isAuthenticated ? "Back to workspace" : "Back to home"}
          </Link>
        </Button>
      </header>

      <main className="mx-auto w-full max-w-2xl px-6 pb-16 pt-8">
        <h1 className="m-0 text-headline">
          {ended ? "First Tree Cloud has shut down" : "First Tree Cloud is shutting down"}
        </h1>
        <p className="mt-4 text-lead text-fg-2">
          {ended ? (
            <>
              The hosted service ended on <time dateTime={sunsetAt.toISOString()}>{dateTimeLabel}</time>.
            </>
          ) : (
            <>
              The hosted service stops {remainingLabel}, on{" "}
              <time dateTime={sunsetAt.toISOString()}>{dateTimeLabel}</time>. First Tree stays open source, and you can
              continue on your own server.
            </>
          )}
        </p>

        <AnnouncementSection title="What changes">
          <p className="m-0">
            After that time you cannot sign in to the hosted service, and connected agents stop receiving messages.
            Code, agent workspaces, and Context Tree repositories on your computers and Git hosts are not affected.
          </p>
        </AnnouncementSection>

        <AnnouncementSection title="What to do before then">
          <ol className="m-0 flex list-decimal flex-col gap-3 pl-5">
            <li>
              <strong className="font-semibold text-foreground">Export your data.</strong> Each member exports their own
              chats, attachments, and agents. Repeat this for each team.
            </li>
            <li>
              <strong className="font-semibold text-foreground">Run your own server.</strong> The self-hosting guide
              covers the database, sign-in, and the server image.
            </li>
            <li>
              <strong className="font-semibold text-foreground">Import the file.</strong> Sign in to your server, open
              Settings, then Import &amp; Export. Connect a computer to your agents and continue your chats.
            </li>
          </ol>
        </AnnouncementSection>

        <AnnouncementSection title="What the export leaves out">
          <p className="m-0">
            Credentials never leave the server, so enter environment variables and MCP servers again. Team repositories,
            skills, documents, and scheduled jobs are not part of the file. Write down the ones you need.
          </p>
        </AnnouncementSection>

        <div className="mt-8 flex flex-wrap gap-2">
          <Button asChild>
            <Link to={DATA_SETTINGS_PATH}>{isAuthenticated ? "Export my data" : "Sign in to export"}</Link>
          </Button>
          <Button asChild variant="outline">
            <a href={SELF_HOSTING_GUIDE_URL} target="_blank" rel="noopener noreferrer">
              Self-hosting guide
            </a>
          </Button>
          <Button asChild variant="ghost">
            <a href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
              Source code
            </a>
          </Button>
        </div>
      </main>
    </div>
  );
}

function AnnouncementSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8 text-subtitle font-normal text-fg-2">
      <h2 className="mb-2 mt-0 text-title text-foreground">{title}</h2>
      {children}
    </section>
  );
}
