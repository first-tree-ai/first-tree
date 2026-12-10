import {
  type AttachmentRef,
  attachmentRefsFromMetadata,
  type CapabilityEntry,
  CHAT_ENGAGEMENT_STATUSES,
  type ChatDetail,
  type ChatParticipantDetail,
  COMPOSER_ACCEPT_ATTRIBUTE,
  chatMetadataSchema,
  type DocSnapshotFailReason,
  documentContextSchema,
  extractMentions,
  FIRST_CHAT_ORIENTATION_CHAT_STATES,
  imageAttachmentRefsFromMetadata,
  isImageBatchRefContent,
  isImageRefContent,
  isLandingCampaignTrialChatLocked,
  type MentionParticipant,
  parseProviderRetryEventMessage,
  type RequestResolution,
  type RuntimeAuthProvider,
  readAskAgentMessageMetadata,
  readFirstChatOrientationChatState,
  readFirstChatOrientationMessageMetadata,
  statusReasonFromProviderRetryEvent,
} from "@first-tree/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUp,
  AtSign,
  Check,
  Download,
  ExternalLink,
  Eye,
  ListFilter,
  Menu,
  MessageSquare,
  PanelRight,
  Paperclip,
  X,
  X as XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  createContext,
  memo,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Components } from "react-markdown";
import { useSearchParams } from "react-router";
import { getClient } from "../../../api/activity.js";
import { getAgentResources } from "../../../api/agent-resources.js";
import { chatAgentStatusQueryKey, fetchChatAgentStatuses } from "../../../api/agent-status.js";
import { getAgentSkills } from "../../../api/agents.js";
import { downloadAttachment, uploadAttachment, uploadMimeFor } from "../../../api/attachments.js";
import {
  type FileMessageContent,
  getChat,
  type ImageBatchRefContent,
  type ImageRefContent,
  listChatMessages,
  listChatOpenRequests,
  type MessageWithDelivery,
  type PaginatedMessages,
  patchChatEngagement,
  readFileAsBase64,
  renameChat,
  sendChatMessage,
  sendFileMessageBatch,
} from "../../../api/chats.js";
import { putImage } from "../../../api/image-store.js";
import { cacheMessages, getCachedMessages } from "../../../api/message-store.js";
import { getReadState, type ReadState, setReadState } from "../../../api/read-state-store.js";
import {
  agentSessionsQueryKey,
  asErrorPayload,
  chatSessionEventsQueryKey,
  listChatSessionEvents,
  type SessionEventRow,
} from "../../../api/sessions.js";
import { useAuth } from "../../../auth/auth-context.js";
import { AddParticipantDropdown } from "../../../components/add-participant-dropdown.js";
import { Avatar as RealAvatar } from "../../../components/avatar.js";
import { AgentHovercard } from "../../../components/chat/agent-hovercard.js";
import { sendAskAnswer } from "../../../components/chat/ask-answer-transport.js";
import { type AskAnswer, AskTakeover, clearAskTakeoverDraft } from "../../../components/chat/ask-takeover.js";
import { awaitedAgentsFromMessage, ChatOfflineNotice } from "../../../components/chat/chat-offline-notice.js";
import { ComposeStatusBar } from "../../../components/chat/compose-status-bar.js";
import {
  GITHUB_SYSTEM_SENDER_NAME,
  GithubEventCardMessage,
  GithubSystemAvatar,
  isGithubEventCardContent,
  isTrustedGithubDispatcherMessage,
} from "../../../components/chat/github-event-card.js";
import {
  GITLAB_SYSTEM_SENDER_NAME,
  GitlabEventCardMessage,
  GitlabSystemAvatar,
  isGitlabEventCardContent,
  isTrustedGitlabDispatcherMessage,
} from "../../../components/chat/gitlab-event-card.js";
import { ImageRefGallery } from "../../../components/chat/image-ref-gallery.js";
import {
  ONBOARDING_ORIENTATION_CONTINUE_MESSAGE,
  OnboardingOrientation,
  onboardingOrientationComposerPlaceholder,
} from "../../../components/chat/onboarding-orientation.js";
import {
  historyContainsThirdParty,
  isPairConversationMessage,
  listConversedAgentIds,
} from "../../../components/chat/pair-conversation.js";
import {
  contentStartsWithMention,
  findBlockingRequest,
  findThreadableRequestId,
  readMentions,
  readRequestPayload,
  readResolution,
} from "../../../components/chat/request-state.js";
import { useAskAgent } from "../../../components/chat/use-ask-agent.js";
import { WorkingTurn } from "../../../components/chat/working-turn.js";
import { HistoryGapBanner } from "../../../components/history-gap-banner.js";
import {
  composerPickerVisible,
  MentionAutocompletePopover,
  type MentionCandidate,
  useMentionAutocomplete,
} from "../../../components/mention-autocomplete.js";
import { MentionHighlightOverlay } from "../../../components/mention-highlight-overlay.js";
import { NewMessagesPill } from "../../../components/new-messages-pill.js";
import {
  installTimelineMentionCopy,
  type RenderedMentionParticipant,
  rehypeMentions,
} from "../../../components/rehype-mentions.js";
import {
  detectSlashTrigger,
  mergeSlashSkills,
  resolveMentionContext,
  SlashCommandPopover,
  type SlashSkillInfo,
  type SlashSystemCommand,
  strictCommandName,
  teamSkillRowsToSlashSkills,
  useSlashCommand,
} from "../../../components/slash-command-autocomplete.js";
import { Button } from "../../../components/ui/button.js";
import { FileChip } from "../../../components/ui/file-chip.js";
import { ImageLightbox, type LightboxImage } from "../../../components/ui/image-lightbox.js";
import { Markdown, type MarkdownProps } from "../../../components/ui/markdown.js";
import { Popover } from "../../../components/ui/popover.js";
import { StatusGlyph } from "../../../components/ui/status-glyph.js";
import { useToast } from "../../../components/ui/toast.js";
import { UnreadDivider } from "../../../components/unread-divider.js";
import { useMentionComposer } from "../../../components/use-mention-composer.js";
import { useChatScroll } from "../../../hooks/use-chat-scroll.js";
import { useGitlabEntityPresentation } from "../../../hooks/use-gitlab-entity-presentation.js";
import { useReadTracker } from "../../../hooks/use-read-tracker.js";
import { viewOf } from "../../../lib/agent-status-view.js";
import { attachmentIdFromHref, parseFailedDocHref, wrapFailedDocMentions } from "../../../lib/doc-preview-links.js";
import { parkFailedDraftIfSwitched } from "../../../lib/draft-store.js";
import { gitlabEntityLinkPresentation } from "../../../lib/gitlab-entity-link.js";
import { isNavigableWebHref } from "../../../lib/safe-href.js";
import { formatTokenUsageTitle, processedTokenCount } from "../../../lib/token-usage.js";
import { useAgentIdentityMap, useAgentNameMap } from "../../../lib/use-agent-name-map.js";
import { useAutoResizeTextarea } from "../../../lib/use-autoresize-textarea.js";
import { useChatDraftText } from "../../../lib/use-chat-draft-text.js";
import { useChatMessageFilter } from "../../../lib/use-chat-message-filter.js";
import { useClientMap } from "../../../lib/use-client-map.js";
import { ATTACHMENT_RETENTION_NOTE, isAttachmentGoneError } from "../../../lib/use-image-src.js";
import { useOrgAgents } from "../../../lib/use-org-agents.js";
import { usePendingAttachments } from "../../../lib/use-pending-attachments.js";
import { cn } from "../../../lib/utils.js";
import { findGapAfterMessageId } from "../../../utils/chat-gap.js";
import {
  computeRequiresMention,
  isSelfOnlySpeakerRoster,
  SELF_ONLY_COMPOSER_PLACEHOLDER,
  shouldPrimeMentionOnFocus,
} from "../../../utils/requires-mention.js";
import { filterEventsForTimeline } from "../../../utils/session-timeline.js";
import { PROVIDER_LABEL } from "../../clients/cards/shared/providers.js";
import { RuntimeAuthControls } from "../../clients/cards/shared/runtime-auth-controls.js";
import { loginTargetProvider } from "../../clients/cards/shared/runtime-auth-view.js";
import { MobileCurrentStateCard } from "../../mobile/current-state-card.js";
import { applyPersistedChatRename } from "../chat-title-cache.js";
import { needYouQueryOptions, removeResolvedNeedYouRequest } from "../need-you/query.js";
import { GitHubSection } from "../right-sidebar/github-section.js";
import { ChatRightSidebar } from "../right-sidebar/index.js";
import { ParticipantsSection } from "../right-sidebar/participants-section.js";
import { ChatSummary } from "./chat-summary.js";
import { chatTokenUsageQueryOptions } from "./chat-token-usage-query.js";
import { historicalIntegrationSenderName } from "./historical-sender.js";

const SIDEBAR_OPEN_STORAGE_KEY = "first-tree:chat-right-sidebar:open:v1";
const LANDING_TRIAL_CHAT_ENDED_PLACEHOLDER =
  'Your trial chat has ended. To keep using First Tree, click "Set up First Tree for your team" ' +
  "at the top of the page to create your team.";

/**
 * Read the user's stored right-rail preference. Returns `null` when the
 * user has never toggled the rail (no stored key) so the caller can apply a
 * description-driven default; an explicit `"1"` / `"0"` is honored as the
 * user's own choice.
 */
function loadSidebarOpen(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY);
    if (raw === null) return null;
    return raw === "1";
  } catch {
    return null;
  }
}

function saveSidebarOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // localStorage may be unavailable (private mode); ignore.
  }
}

function formatClockTime(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-GB", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

// Compact token count for the composer marker: 1234 → "1.2k", 2_500_000 → "2.5M".
function formatTokenCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

function ReadReceipt({ msg, myAgentId }: { msg: MessageWithDelivery; myAgentId: string | null }) {
  if (!myAgentId || msg.senderId !== myAgentId) return null;
  const status = msg.deliveryStatus ?? "sent";
  if (status === "acked") {
    return (
      <span className="mono text-caption" style={{ color: "var(--primary)" }} title="Agent has started processing">
        ✓✓ read
      </span>
    );
  }
  if (status === "delivered") {
    return (
      <span className="mono text-caption" style={{ color: "var(--fg-3)" }} title="Delivered to agent inbox">
        ✓✓
      </span>
    );
  }
  return (
    <span className="mono text-caption" style={{ color: "var(--fg-4)" }} title="Sent">
      ✓ sent
    </span>
  );
}

/** Single-client poll cadence while an in-product login is in flight. */
const CHAT_LOGIN_POLL_MS = 3000;

/** Grace window after a click for the daemon to publish `pendingAuth` before
 *  the poll disarms on its own. Mirrors RuntimeAuthControls' starting latch. */
const STARTING_LATCH_MS = 30_000;

/**
 * In-chat "needs login" entry point. Rendered under a credential-category
 * error row so the user can start the in-product login for the failing agent's
 * client + provider directly from the chat — without leaving for the Computers
 * page. Reuses the daemon login flow + markers via `RuntimeAuthControls`:
 *
 *   - `forceConnectable` makes the shared control render the "Connect <label>"
 *     button even though install-only detection no longer keys a logged-out
 *     "Connect" affordance off capability `state` — the credential failure that
 *     produced this error row IS the trigger.
 *   - The control reads the live capability entry (this client's `pendingAuth` /
 *     `lastAuthError` for the provider) to show "finishing in browser" /
 *     terminal-failure-retry, so we fetch the client and poll while a login is
 *     in flight, mirroring `RuntimeAuthControls`' own cadence.
 *
 * `provider` is the already-normalized login target (see `loginTargetProvider`):
 * a `claude-code-tui` failure arrives here as `claude-code`, so the capability
 * lookup + `startRuntimeAuth` both key off the provider the daemon can drive.
 */
function ChatRuntimeLoginButton({ clientId, provider }: { clientId: string; provider: RuntimeAuthProvider }) {
  // A login attempt began at this wall-clock instant. Only an in-flight attempt
  // arms the poll; it disarms the moment the attempt resolves (see below).
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // Re-derive on every poll tick so the `expiresAt` / lastAuthError windows are
  // evaluated against the current clock, not a value frozen at mount.
  const [nowMs, setNowMs] = useState(() => Date.now());
  // True once a login STARTED from this button resolved successfully. The error
  // row is a persistent timeline event, so without a local terminal latch the
  // control would keep rendering "Connect" and re-invite a now-pointless login
  // after the user already signed in (the capability entry alone cannot tell
  // "credential failure, please log in" from "already logged in" — both are
  // `state: "ok"` with no markers). Renders a terminal "Signed in" affordance.
  const [succeeded, setSucceeded] = useState(false);
  // Whether the CURRENT attempt has observed a live `pendingAuth` (the daemon
  // actually launched the browser login). Resolving from a state that saw
  // pending — with no failure and an `ok` entry — is the success signal; a
  // resolution that never saw pending is the backstop timeout, not a success.
  const sawPendingRef = useRef(false);

  const clientQuery = useQuery({
    queryKey: ["clients", "single", clientId],
    queryFn: () => getClient(clientId),
    // Derived poll: only while a started attempt is still unresolved — a fixed
    // boolean that nothing clears would poll forever (review Fix 3). Otherwise
    // rely on the one mount fetch (the entry is otherwise static).
    refetchInterval: (query) => {
      if (startedAt === null) return false;
      const live = chatLoginAttemptLive(query.state.data?.capabilities[provider] ?? null, startedAt, nowMs);
      return live ? CHAT_LOGIN_POLL_MS : false;
    },
    staleTime: 30_000,
  });
  const entry = clientQuery.data?.capabilities[provider] ?? null;

  // Track whether THIS attempt ever saw a live `pendingAuth`. The daemon
  // publishes it once it launches the browser login; its later disappearance
  // (with no failure) is the success transition.
  useEffect(() => {
    if (startedAt === null) return;
    if (entry?.pendingAuth) sawPendingRef.current = true;
  }, [entry?.pendingAuth, startedAt]);

  // Resolve the armed attempt. Two ways it ends:
  //
  //   1. SUCCESS: a `pendingAuth` we observed has now cleared with NO failure at/
  //      after the click and the runtime still installed (`state: "ok"`). This is
  //      the daemon completing the login and re-probing — detected directly (not
  //      via `chatLoginAttemptLive`, whose post-pending backstop would otherwise
  //      hold the attempt "live" for the full 30s window). Latch a terminal
  //      signed-in affordance so the persistent ErrorRow stops re-inviting login.
  //   2. OTHERWISE resolved (a terminal failure at/after the click, or the
  //      pending window / never-launched backstop elapsing): just disarm and let
  //      `RuntimeAuthControls` render its retry copy or the Connect button.
  //
  // Either way, clearing `startedAt` collapses `refetchInterval` back to `false`.
  useEffect(() => {
    if (startedAt === null) return;
    const failureAt = entry?.lastAuthError ? Date.parse(entry.lastAuthError.at) : null;
    const failedSinceStart = failureAt !== null && !Number.isNaN(failureAt) && failureAt >= startedAt;
    const okState = entry == null || entry.state === "ok";
    const succeededNow = sawPendingRef.current && !failedSinceStart && !entry?.pendingAuth && okState;
    if (succeededNow) {
      sawPendingRef.current = false;
      setSucceeded(true);
      setStartedAt(null);
      return;
    }
    if (chatLoginAttemptLive(entry, startedAt, nowMs)) return;
    sawPendingRef.current = false;
    setStartedAt(null);
  }, [entry, startedAt, nowMs]);

  // Advance the clock on each poll tick so a time-only resolution (the pending
  // window simply elapsing, with no fresh capabilities push) still disarms.
  useEffect(() => {
    if (startedAt === null) return;
    const id = setInterval(() => setNowMs(Date.now()), CHAT_LOGIN_POLL_MS);
    return () => clearInterval(id);
  }, [startedAt]);

  // Terminal success: stop offering Connect. The login this row prompted is done.
  if (succeeded) {
    return (
      <p className="text-caption font-medium" style={{ color: "var(--success)", margin: 0 }}>
        Signed in to {PROVIDER_LABEL[provider]} — try sending again.
      </p>
    );
  }

  return (
    <RuntimeAuthControls
      clientId={clientId}
      provider={provider}
      entry={entry}
      forceConnectable
      // The shared control invalidates `["clients"]`; mirror that into the
      // single-row query this button reads from, and arm the in-flight poll.
      onStarted={() => {
        sawPendingRef.current = false;
        setStartedAt(Date.now());
        setNowMs(Date.now());
        void clientQuery.refetch();
      }}
    />
  );
}

/**
 * Whether the in-chat login attempt that began at `startedAt` is still
 * unresolved for `entry` — the predicate that arms/disarms the single-client
 * poll. The attempt is DONE (returns false) once any terminal signal lands:
 *
 *   - a `lastAuthError` recorded at/after the click (terminal failure), or
 *   - the `pendingAuth.expiresAt` window has elapsed,
 *
 * and is otherwise considered in flight (a live `pendingAuth`, or the brief gap
 * between the click and the daemon publishing one). The first poll that observes
 * a resolution clears the latch in the effect above.
 */
function chatLoginAttemptLive(entry: CapabilityEntry | null, startedAt: number, nowMs: number): boolean {
  const failureAt = entry?.lastAuthError ? Date.parse(entry.lastAuthError.at) : null;
  if (failureAt !== null && !Number.isNaN(failureAt) && failureAt >= startedAt) return false;
  const pending = entry?.pendingAuth ?? null;
  if (pending) {
    const expiresMs = Date.parse(pending.expiresAt);
    // A live, non-expired pending marker means the attempt is still running.
    if (Number.isNaN(expiresMs) || expiresMs > nowMs) return true;
    // Pending exists but its window elapsed → resolved (timed out).
    return false;
  }
  // No pending marker yet: keep polling only briefly after the click so the
  // daemon has a window to publish one; past that, treat it as resolved.
  return nowMs - startedAt < STARTING_LATCH_MS;
}

function ErrorRow({
  event,
  agentNameFn,
  clientIdForAgent,
  ownsClient,
}: {
  event: SessionEventRow;
  agentNameFn?: (id: string) => string;
  /** Resolve the emitting agent's pinned client id, for the in-chat login entry
   *  point. Null when the agent is not on a client (no login button is shown). */
  clientIdForAgent?: (agentId: string) => string | null;
  /** True only when the caller OWNS the given client (it is in their
   *  `GET /me/clients` set). The login button is gated on this, mirroring the
   *  server's `assertClientOwner`: a teammate's agent runs on a computer the
   *  caller does not own, so the Connect click would only 4xx. Required so the
   *  gate fails CLOSED — an absent predicate must withhold the button, not
   *  default it open. */
  ownsClient: (clientId: string) => boolean;
}) {
  const payload = asErrorPayload(event.payload);
  const retryPayload = payload ? parseProviderRetryEventMessage(payload.message) : null;
  const retryReason = retryPayload ? statusReasonFromProviderRetryEvent(retryPayload) : null;
  // A credential failure means the provider is installed but logged out; offer
  // an inline login when we can resolve the failing agent's client AND the
  // caller owns that client (only then can the server-side login actually run).
  const resolvedClientId =
    retryReason?.category === "credential" && clientIdForAgent ? clientIdForAgent(event.agentId) : null;
  const loginClientId = resolvedClientId && ownsClient(resolvedClientId) ? resolvedClientId : null;
  // `claude-code-tui` shares the Claude Code keychain and is not a distinct
  // Connect target — normalize it to the `claude-code` login target.
  const loginProvider = retryReason ? loginTargetProvider(retryReason.provider) : null;
  const ts = formatClockTime(event.createdAt);
  // Resolve the emitting agent so the header reads "error · <agent> · runtime · …".
  // Falls back gracefully if the lookup function isn't provided (legacy callers).
  const agentName = agentNameFn ? agentNameFn(event.agentId) : null;
  const fatal = !retryPayload || retryPayload.userSeverity === "error";
  const color =
    retryPayload?.userSeverity === "info"
      ? "var(--fg-4)"
      : retryPayload?.userSeverity === "warning"
        ? "var(--state-blocked)"
        : "var(--state-error)";
  const wash =
    retryPayload?.userSeverity === "info"
      ? "color-mix(in oklch, var(--fg-4) 6%, transparent)"
      : retryPayload?.userSeverity === "warning"
        ? "color-mix(in oklch, var(--state-blocked) 8%, transparent)"
        : "color-mix(in oklch, var(--state-error) 6%, transparent)";
  const label = retryPayload ? retryPayload.event.replace(/^provider_/, "").replace(/_/g, " ") : "error";
  const message = retryPayload
    ? [
        retryReason?.label ?? label,
        retryPayload.attempt
          ? `attempt ${retryPayload.attempt}${retryPayload.maxAttempts ? `/${retryPayload.maxAttempts}` : ""}`
          : null,
        retryPayload.nextRetryAt ? `next ${formatClockTime(retryPayload.nextRetryAt)}` : null,
        retryPayload.messagePreview,
      ]
        .filter(Boolean)
        .join(" · ")
    : (payload?.message ?? "(invalid error payload)");
  return (
    <div
      // Anchor for the compose rail's jump-to-timeline (failed → this agent's error).
      data-error-agent={fatal ? event.agentId : undefined}
      // Every provider reason, including waiting/retrying/warning rows, is
      // evidence for the Inspector's reason summary without becoming a
      // failure-status anchor.
      data-status-reason-agent={retryReason ? event.agentId : undefined}
      style={{
        padding: "var(--sp-1_5) var(--sp-2_5)",
        borderLeft: `var(--hairline-bold) solid ${color}`,
        // Intentionally fainter than --state-error-soft (14%): this inline error row
        // already carries a solid --hairline-bold error borderLeft, so the wash stays at 6%.
        background: wash,
        borderRadius: "0 var(--radius-input) var(--radius-input) 0",
      }}
    >
      <div data-error-header className="mono uppercase text-caption" style={{ color, overflowWrap: "anywhere" }}>
        {label}
        {agentName ? ` · ${agentName}` : ""} · {payload?.source ?? "unknown"} · {ts}
      </div>
      <div
        data-error-message
        className="text-label"
        style={{
          marginTop: 2,
          color: "var(--fg-2)",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {message}
      </div>
      {loginClientId && loginProvider && (
        <div style={{ marginTop: "var(--sp-1_5)" }}>
          <ChatRuntimeLoginButton clientId={loginClientId} provider={loginProvider} />
        </div>
      )}
    </div>
  );
}

/**
 * Small inline avatar used in the message timeline. Always renders via
 * the shared `<Avatar>` component so every speaker — self, peer agents,
 * humans — gets the same visual treatment: uploaded image when present,
 * otherwise a hue-seeded color disc + first initial. `seed` is the
 * sender's agent UUID, which makes the fallback color stable across
 * reloads and identical to the left-rail `ChatRowAvatar` for the same
 * agent.
 *
 * `name` is typed as required but accepts `undefined` defensively:
 * `useAgentNameMap` should always return a string (uuid fallback), but a
 * version-skewed backend can leak partial message rows where the wire
 * `senderId` is missing entirely. Falling back to "?" keeps the timeline
 * rendering instead of crashing the whole chat view.
 */
function Avatar({
  name,
  imageUrl,
  seed,
  colorToken,
}: {
  name: string;
  imageUrl?: string | null;
  seed?: string;
  colorToken?: string | null;
}) {
  const safeName = name ?? "?";
  return (
    <RealAvatar
      src={imageUrl ?? null}
      name={safeName}
      seed={seed ?? safeName}
      colorToken={colorToken ?? null}
      size={20}
    />
  );
}

type MessageRowProps = {
  msg: MessageWithDelivery;
  /** Participant explicitly tagged by a request action (Ask agent,
   *  its reply, or a resolving answer). Ordinary routed chat messages do not
   *  receive a synthetic tag. */
  requestTagAgentId: string | null;
  myAgentId: string | null;
  agentNameFn: (id: string) => string;
  agentAvatarFn: (id: string) => string | null;
  agentColorTokenFn: (id: string) => string | null;
  mentionParticipants: RenderedMentionParticipant[];
  /** Trial surface: render sender avatar/name as plain identity, without the
   *  AgentHovercard whose actions ("View profile" → /agents/:id, "New chat" →
   *  /?c=draft) would navigate out of the controlled trial conversation. */
  isTrial: boolean;
  orientationCompleted: boolean;
  orientationHidden: boolean;
  orientationContinuing: boolean;
  onOrientationContinue: (bootstrap: MessageWithDelivery) => void;
};

const GitlabInstanceOriginContext = createContext<string | null>(null);

type MessageBodyProps = {
  msg: MessageWithDelivery;
  requestTagAgentId: string | null;
  myAgentId: string | null;
  mentionParticipants: RenderedMentionParticipant[];
};

type MessageMarkdownProps = {
  children: string;
  components: Components;
  rehypePlugins: MarkdownProps["rehypePlugins"];
};

/**
 * Render the request action's routing target with the same visual and copy
 * contract as an inline `@mention`. Web request actions intentionally keep the
 * user's visible body unchanged, so the persisted routing metadata is the only
 * place their target lives. This tag makes that relationship visible without
 * rewriting chat history.
 */
function RequestAgentTag({
  participant,
  participants,
  isSelf,
}: {
  participant: RenderedMentionParticipant;
  participants: readonly RenderedMentionParticipant[];
  isSelf: boolean;
}) {
  const canonicalName = participant.name?.trim();
  if (!canonicalName) return null;
  const displayName = participant.displayName?.trim() || canonicalName;
  const duplicateDisplayName =
    participants.filter((candidate) => {
      const candidateDisplayName = candidate.displayName?.trim() || candidate.name?.trim();
      if (!candidateDisplayName) return false;
      return candidateDisplayName.toLowerCase() === displayName.toLowerCase();
    }).length > 1;
  const disambiguate = duplicateDisplayName && displayName !== canonicalName;
  const displayLabel = `@${displayName}`;
  const identityLabel = disambiguate ? `${displayLabel} (@${canonicalName})` : displayLabel;

  return (
    <div data-request-agent-tag className="flex flex-wrap" style={{ marginBottom: "var(--sp-1)" }}>
      <span
        className={cn("mention-chip", isSelf && "is-self")}
        data-mention-agent-id={participant.agentId}
        data-mention-name={canonicalName}
        data-mention-display-name={displayName}
        title={identityLabel}
      >
        <span className="mention-chip-display">{displayLabel}</span>
        {disambiguate ? <span className="mention-chip-handle">(@{canonicalName})</span> : null}
      </span>
    </div>
  );
}

const MessageMarkdown = memo(function MessageMarkdown({ children, components, rehypePlugins }: MessageMarkdownProps) {
  return (
    <Markdown components={components} rehypePlugins={rehypePlugins}>
      {children}
    </Markdown>
  );
});

const MessageBody = memo(function MessageBody({
  msg,
  requestTagAgentId,
  myAgentId,
  mentionParticipants,
}: MessageBodyProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const gitlabInstanceOrigin = useContext(GitlabInstanceOriginContext);
  // Generic attachment refs (doc-preview is the first consumer; kind:
  // "document"). Keyed by attachmentId so the `attachment:<id>` link click can
  // look the ref up and seed the drawer's cache. Old messages (legacy inline
  // shape) have no `metadata.attachments` -> empty map -> no preview, plain text.
  const docAttachmentRefs = useMemo(() => {
    const map = new Map<string, AttachmentRef>();
    for (const ref of attachmentRefsFromMetadata(msg.metadata)) {
      if (ref.kind === "document") map.set(ref.attachmentId, ref);
    }
    return map;
  }, [msg.metadata]);
  const metadataImages = useMemo(
    () =>
      imageAttachmentRefsFromMetadata(msg.metadata).map((ref) => ({
        imageId: ref.attachmentId,
        filename: ref.filename,
      })),
    [msg.metadata],
  );
  // Attachment refs to render as download chips: everything in
  // `metadata.attachments` that is NOT already surfaced as an inline
  // `[display](attachment:<id>)` link in the body (the agent doc-capture
  // flow, which keeps its drawer link). Human composer uploads carry the ref
  // with no inline link, so they render here as a FileChip. For a `file`
  // image-batch message the linked body lives in the batch `caption` (a doc +
  // image agent send: image thumbnails + a doc link in the caption), so read
  // that too — otherwise the doc would double-render as caption link AND chip.
  const chipAttachmentRefs = useMemo(() => {
    const body =
      typeof msg.content === "string"
        ? msg.content
        : isImageBatchRefContent(msg.content)
          ? (msg.content.caption ?? "")
          : "";
    return attachmentRefsFromMetadata(msg.metadata).filter(
      (ref) => ref.kind !== "image" && !body.includes(`attachment:${ref.attachmentId}`),
    );
  }, [msg.metadata, msg.content]);
  const failedDocMentions = useMemo(() => failedDocMentionsFromMetadata(msg.metadata), [msg.metadata]);
  // Resolve a visible label only when this token's persisted mention ID still
  // identifies the current owner of the canonical handle. System-level
  // addressedAgentIds can include recipients unrelated to a particular token
  // and therefore are not identity evidence. Handles can be released and
  // reused after an agent is deleted; resolving history from the chat's
  // current name map alone would then visibly reassign the old mention to a
  // different person. Legacy rows without structured mentions degrade safely
  // to their original `@handle` text.
  const historicalMentionAgentIds = useMemo(() => new Set(readMentions(msg.metadata)), [msg.metadata]);
  // Successful doc captures are already explicit `[display](attachment:<id>)`
  // links the runtime rewrote into the message body — web does NOT re-linkify
  // bare tokens any more. The only scanner-driven rewrite left is wrapping the
  // runtime-reported FAILED mentions into inert-chip placeholder hrefs
  // (`#doc-failed?reason=...`); the `a` override renders those as disabled chips.
  // Web-composed messages (`source === "web"`) are left untouched so paths a
  // human types render exactly as authored.
  const textContent = useMemo<string | null>(() => {
    // `request` is included so RequestCard's `body` (the long narrative /
    // decision context) renders through the same markdown path as
    // text/markdown — without this it falls back to "" and the card shows
    // only the chip + answer block (QA: missing body on expanded requests).
    if (msg.format !== "text" && msg.format !== "markdown" && msg.format !== "request") return null;
    if (typeof msg.content !== "string") return JSON.stringify(msg.content);
    if (msg.source === "web") return msg.content;
    if (failedDocMentions && failedDocMentions.size > 0) {
      return wrapFailedDocMentions(msg.content, failedDocMentions);
    }
    return msg.content;
  }, [msg.format, msg.content, msg.source, failedDocMentions]);
  const requestTagParticipant = useMemo(
    () => mentionParticipants.find((participant) => participant.agentId === requestTagAgentId) ?? null,
    [mentionParticipants, requestTagAgentId],
  );
  const requestTagAlreadyInline = useMemo(() => {
    if (!requestTagParticipant?.name) return false;
    const visibleContent =
      typeof msg.content === "string"
        ? msg.content
        : isImageBatchRefContent(msg.content)
          ? (msg.content.caption ?? "")
          : "";
    return contentStartsWithMention(visibleContent, [requestTagParticipant.name]);
  }, [msg.content, requestTagParticipant]);
  // Highlight `@<participant>` tokens in sent messages with the same
  // chip styling the composer's mirror overlay uses. Code blocks and
  // link text are skipped by the plugin itself, so a message containing
  // `\`@param\`` or a quoted handle inside a markdown link keeps its
  // original rendering. `selfAgentId` flips chips that target the viewer
  // into a higher-priority tone — see `.mention-chip.is-self` in index.css.
  const messageRehypePlugins = useMemo(
    () => [
      rehypeMentions(mentionParticipants, {
        selfAgentId: myAgentId,
        allowedAgentIds: historicalMentionAgentIds,
      }),
    ],
    [historicalMentionAgentIds, mentionParticipants, myAgentId],
  );
  const markdownComponents = useMemo<Components>(
    () => ({
      a({ href, children, ...props }) {
        // Inert chip for runtime-reported snapshot failures: the magic
        // `#doc-failed?reason=...` href is emitted by `wrapFailedDocMentions`
        // around tokens the runtime couldn't snapshot. Gate detection on
        // (a) the message actually carrying failedMentions metadata, so a
        // user-typed `[anything](#doc-failed?reason=missing)` in a web-source
        // message cannot spoof a system-rendered failure chip (round-2
        // review), and (b) the href parsing successfully to a known reason
        // — anything else falls through to the regular `<a>` rendering and
        // click-to-preview path. `void props` keeps the unused-vars rule
        // happy without splattering anchor-only attributes onto a non-anchor.
        if (typeof href === "string" && failedDocMentions && failedDocMentions.size > 0) {
          const failedReason = parseFailedDocHref(href);
          if (failedReason) {
            void props;
            return (
              <span
                title={failedDocReasonTooltip(failedReason)}
                data-doc-failed-reason={failedReason}
                style={{
                  fontFamily:
                    "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
                  background: "var(--bg-sunken)",
                  color: "var(--fg-3)",
                  borderRadius: "var(--radius-input)",
                  padding: "0 var(--sp-1)",
                  border: "var(--hairline) dashed var(--border)",
                  cursor: "not-allowed",
                  fontSize: "0.9em",
                }}
              >
                {children}
              </span>
            );
          }
        }
        // Doc-preview links are `attachment:<id>` (the runtime rewrites a
        // captured mention into one). issue 831: a link whose href is neither a
        // doc-preview attachment nor a navigable web URL (e.g. an agent-written
        // worktree path) has no route on the cloud origin and 404s when
        // clicked — render its text as plain text instead of a dead link.
        const attachmentId = typeof href === "string" ? attachmentIdFromHref(href) : null;
        if (!attachmentId && !isNavigableWebHref(href)) {
          return <>{children}</>;
        }
        const onClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
          if (
            !href ||
            event.defaultPrevented ||
            event.button !== 0 ||
            event.metaKey ||
            event.altKey ||
            event.ctrlKey ||
            event.shiftKey
          ) {
            return;
          }

          const clickedAttachmentId = attachmentIdFromHref(href);
          if (!clickedAttachmentId) return;

          event.preventDefault();
          // Seed the drawer's React Query ref cache (keyed by attachmentId) with
          // EVERY doc ref this message carries — so the drawer opens
          // synchronously and an in-doc cross-link to a sibling doc in the same
          // message hits cache too. The drawer fetches the bytes on demand from
          // `GET /attachments/:id`.
          const messageRefs = [...docAttachmentRefs.values()];
          for (const ref of messageRefs) {
            queryClient.setQueryData(docAttachmentRefQueryKey(ref.attachmentId), ref);
          }
          // Also seed the FULL per-message ref list under its own key so the
          // drawer can enumerate same-message siblings on the seeded path
          // (relative `other.md` links) without re-fetching the messages window.
          queryClient.setQueryData(docMessageAttachmentRefsQueryKey(msg.id), messageRefs);
          const next = new URLSearchParams(searchParams);
          next.set("docChat", msg.chatId);
          next.set("docMsg", msg.id);
          next.set("docAttachment", clickedAttachmentId);
          setSearchParams(next);
        };

        const gitlabPresentation =
          typeof children === "string" && children === href
            ? gitlabEntityLinkPresentation(href, gitlabInstanceOrigin)
            : null;

        return (
          <a
            {...props}
            href={href}
            title={gitlabPresentation?.title ?? props.title}
            onClick={onClick}
            target="_blank"
            rel="noopener noreferrer"
          >
            {gitlabPresentation?.label ?? children}
          </a>
        );
      },
    }),
    [
      docAttachmentRefs,
      failedDocMentions,
      gitlabInstanceOrigin,
      msg.chatId,
      msg.id,
      queryClient,
      searchParams,
      setSearchParams,
    ],
  );

  return (
    <div
      className="text-body"
      style={{
        color: "var(--fg)",
        marginTop: 2,
      }}
    >
      {requestTagParticipant && !requestTagAlreadyInline ? (
        <RequestAgentTag
          participant={requestTagParticipant}
          participants={mentionParticipants}
          isSelf={requestTagParticipant.agentId === myAgentId}
        />
      ) : null}
      {msg.format === "file" && isImageBatchRefContent(msg.content) ? (
        <ImageBatchFromRef
          content={msg.content}
          markdownComponents={markdownComponents}
          rehypePlugins={messageRehypePlugins}
        />
      ) : msg.format === "file" && isInlineImageContent(msg.content) ? (
        <InlineImage content={msg.content} />
      ) : msg.format === "file" && isImageRefContent(msg.content) ? (
        <StandaloneImageRef content={msg.content} />
      ) : msg.format === "text" || msg.format === "markdown" || msg.format === "request" ? (
        // A `request` ("ask") renders as a normal message — just its markdown
        // body. The answering surface is the AskTakeover overlay; the timeline
        // carries no separate card / status-label chrome for it.
        <MessageMarkdown components={markdownComponents} rehypePlugins={messageRehypePlugins}>
          {textContent ?? ""}
        </MessageMarkdown>
      ) : msg.format === "card" && isGithubEventCardContent(msg.content) ? (
        <GithubEventCardMessage content={msg.content} />
      ) : msg.format === "card" && isGitlabEventCardContent(msg.content) ? (
        <GitlabEventCardMessage content={msg.content} />
      ) : (
        <pre
          className="mono text-label"
          style={{
            background: "var(--bg-sunken)",
            padding: 8,
            borderRadius: "var(--radius-input)",
            overflow: "auto",
            maxHeight: 160,
          }}
        >
          {JSON.stringify(msg.content, null, 2)}
        </pre>
      )}
      <ImageRefGallery
        images={metadataImages}
        hasLeadingContent={typeof msg.content === "string" && msg.content.trim().length > 0}
      />
      {chipAttachmentRefs.length > 0 && (
        <div className="flex flex-col items-start" style={{ gap: 6, marginTop: 6 }}>
          {chipAttachmentRefs.map((ref) => (
            <MessageAttachmentChip key={ref.attachmentId} attachmentId={ref.attachmentId} filename={ref.filename} />
          ))}
        </div>
      )}
    </div>
  );
}, areMessageBodyPropsEqual);

/**
 * Received file/document chip whose whole body is the download action. When
 * the attachment row is gone server-side (message attachments are retained
 * for 14 days) the 404 disables the chip, swaps it to the error state, and
 * exposes the reason through the tooltip / aria-label / sr-only text instead
 * of failing silently. A transient failure keeps the chip downloadable and
 * surfaces an ordinary toast.
 */
function MessageAttachmentChip({ attachmentId, filename }: { attachmentId: string; filename: string }) {
  const { addToast } = useToast();
  const [gone, setGone] = useState(false);
  return (
    <button
      type="button"
      disabled={gone}
      onClick={() => {
        if (gone) return;
        downloadAttachment(attachmentId, filename).catch((error: unknown) => {
          if (isAttachmentGoneError(error)) {
            setGone(true);
            return;
          }
          addToast({
            title: "Download failed",
            description: `"${filename}" couldn't be downloaded. Try again.`,
          });
        });
      }}
      aria-label={gone ? `${filename} is no longer available; ${ATTACHMENT_RETENTION_NOTE}` : `Download ${filename}`}
      className={
        gone
          ? "cursor-not-allowed border-none bg-transparent p-0 text-left"
          : "cursor-pointer border-none bg-transparent p-0 text-left"
      }
    >
      <FileChip
        filename={filename}
        state={gone ? "error" : "idle"}
        title={gone ? `Attachment expired or unavailable (${ATTACHMENT_RETENTION_NOTE}).` : undefined}
        trailing={gone ? undefined : <Download className="size-4 text-muted-foreground" />}
      />
      {gone ? (
        <span className="sr-only">{`Attachment expired or unavailable (${ATTACHMENT_RETENTION_NOTE}).`}</span>
      ) : null}
    </button>
  );
}

const MessageRow = memo(function MessageRow({
  msg,
  requestTagAgentId,
  myAgentId,
  agentNameFn,
  agentAvatarFn,
  agentColorTokenFn,
  mentionParticipants,
  isTrial,
  orientationCompleted,
  orientationHidden,
  orientationContinuing,
  onOrientationContinue,
}: MessageRowProps) {
  // GitHub-dispatcher cards keep the human-agent uuid in `senderId` so
  // routing / read-receipts / mention-resolution stay consistent, but we
  // re-attribute the row to a synthetic "GitHub" sender in the UI. The
  // gate is conjunctive (`source` + `format` + content shape + metadata
  // marker) because `sendMessageSchema` accepts arbitrary metadata — a
  // metadata-only check would let any agent spoof a "from GitHub" card by
  // posting plain text with the marker set. `isSelf` is also overridden
  // so the recipient does not see their own name color treatment on a
  // card the dispatcher wrote on their row.
  const isGithubSystem = isTrustedGithubDispatcherMessage(msg);
  const isGitlabSystem = isTrustedGitlabDispatcherMessage(msg);
  // Historical rows from a removed IM integration carry an `integration`
  // sender that never resolves to an Agent; never treat them as the viewer.
  const isIntegrationSender = msg.senderKind === "integration";
  const isSystem = isGithubSystem || isGitlabSystem || isIntegrationSender;
  const senderName = isGithubSystem
    ? GITHUB_SYSTEM_SENDER_NAME
    : isGitlabSystem
      ? GITLAB_SYSTEM_SENDER_NAME
      : isIntegrationSender
        ? historicalIntegrationSenderName(msg.metadata)
        : agentNameFn(msg.senderId);
  const isSelf = !isSystem && myAgentId === msg.senderId;
  const orientationTargetAgentId = firstChatOrientationTargetAgentId(msg);
  const orientationTargetName = orientationTargetAgentId ? agentNameFn(orientationTargetAgentId) : null;
  const isOrientationPresentation = !orientationHidden && isFirstChatOrientationMessage(msg);
  const ownsOrientation = myAgentId !== null && msg.senderId === myAgentId;

  if (isOrientationPresentation) {
    return (
      <div
        className="[&>section]:mt-0"
        data-message-id={msg.id}
        data-onboarding-orientation-row
        style={{ padding: "var(--sp-1_5) 0" }}
      >
        <OnboardingOrientation
          // The member who started onboarding owns the pending handoff. Other
          // members may encounter the trusted bootstrap later in shared
          // history; keep its body/sender hidden for them too, but present it
          // as a passive replay entry so they cannot consume someone else's
          // first-chat transition.
          completed={orientationCompleted || !ownsOrientation}
          continuing={orientationContinuing}
          targetAgentName={orientationTargetName}
          onContinue={() => onOrientationContinue(msg)}
        />
      </div>
    );
  }

  return (
    <div
      className="grid"
      data-message-id={msg.id}
      style={{
        gridTemplateColumns: "var(--sp-5) 1fr",
        columnGap: 8,
        padding: "var(--sp-1_5) 0",
      }}
    >
      {isGithubSystem ? (
        <GithubSystemAvatar size={20} />
      ) : isGitlabSystem ? (
        <GitlabSystemAvatar size={20} />
      ) : isIntegrationSender ? (
        <span className="block self-start rounded-full" data-historical-integration-sender>
          <Avatar name={senderName} seed={senderName} />
        </span>
      ) : isTrial ? (
        <span className="block self-start rounded-full">
          <Avatar
            name={senderName}
            imageUrl={agentAvatarFn(msg.senderId)}
            seed={msg.senderId}
            colorToken={agentColorTokenFn(msg.senderId)}
          />
        </span>
      ) : (
        <AgentHovercard
          agentId={msg.senderId}
          chatId={msg.chatId}
          name={senderName}
          placement="right"
          triggerClassName="block cursor-pointer self-start rounded-full"
        >
          <Avatar
            name={senderName}
            imageUrl={agentAvatarFn(msg.senderId)}
            seed={msg.senderId}
            colorToken={agentColorTokenFn(msg.senderId)}
          />
        </AgentHovercard>
      )}
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline" style={{ gap: 8 }}>
          {isSystem || isTrial ? (
            <span
              className="mono text-body font-semibold"
              style={{ color: isSelf ? "var(--fg)" : "var(--primary)", minWidth: 0, overflowWrap: "anywhere" }}
            >
              {senderName}
            </span>
          ) : (
            <AgentHovercard
              agentId={msg.senderId}
              chatId={msg.chatId}
              name={senderName}
              placement="bottom"
              triggerClassName="min-w-0 max-w-full cursor-pointer text-left hover:underline"
            >
              <span
                className="mono text-body font-semibold"
                style={{ color: isSelf ? "var(--fg)" : "var(--primary)", minWidth: 0, overflowWrap: "anywhere" }}
              >
                {senderName}
              </span>
            </AgentHovercard>
          )}
          <span className="mono text-caption" style={{ color: "var(--fg-4)" }}>
            {formatClockTime(msg.createdAt)}
          </span>
          <span style={{ marginLeft: "auto" }}>
            <ReadReceipt msg={msg} myAgentId={myAgentId} />
          </span>
        </div>
        <MessageBody
          msg={msg}
          requestTagAgentId={requestTagAgentId}
          myAgentId={myAgentId}
          mentionParticipants={mentionParticipants}
        />
      </div>
    </div>
  );
}, areMessageRowPropsEqual);

function areMessageRowPropsEqual(prev: MessageRowProps, next: MessageRowProps): boolean {
  return (
    messageRenderFieldsEqual(prev.msg, next.msg) &&
    prev.requestTagAgentId === next.requestTagAgentId &&
    prev.myAgentId === next.myAgentId &&
    prev.agentNameFn === next.agentNameFn &&
    prev.agentAvatarFn === next.agentAvatarFn &&
    prev.agentColorTokenFn === next.agentColorTokenFn &&
    prev.isTrial === next.isTrial &&
    prev.orientationCompleted === next.orientationCompleted &&
    prev.orientationHidden === next.orientationHidden &&
    prev.orientationContinuing === next.orientationContinuing &&
    prev.onOrientationContinue === next.onOrientationContinue &&
    mentionParticipantsEqual(prev.mentionParticipants, next.mentionParticipants)
  );
}

function areMessageBodyPropsEqual(prev: MessageBodyProps, next: MessageBodyProps): boolean {
  return (
    messageBodyFieldsEqual(prev.msg, next.msg) &&
    prev.requestTagAgentId === next.requestTagAgentId &&
    prev.myAgentId === next.myAgentId &&
    mentionParticipantsEqual(prev.mentionParticipants, next.mentionParticipants)
  );
}

function isFirstChatOrientationMessage(msg: MessageWithDelivery): boolean {
  return (
    msg.source === "api" && msg.format === "text" && readFirstChatOrientationMessageMetadata(msg.metadata) !== null
  );
}

function isOwnedFirstChatOrientationMessage(msg: MessageWithDelivery, myAgentId: string | null): boolean {
  return myAgentId !== null && msg.senderId === myAgentId && isFirstChatOrientationMessage(msg);
}

function completedFirstChatOrientationMessageIds(
  messages: readonly MessageWithDelivery[],
  lifecycleCompleted: boolean,
): Set<string> {
  const completed = new Set<string>();
  if (lifecycleCompleted) {
    for (const message of messages) {
      if (isFirstChatOrientationMessage(message)) completed.add(message.id);
    }
    return completed;
  }
  for (let bootstrapIndex = 0; bootstrapIndex < messages.length; bootstrapIndex += 1) {
    const bootstrap = messages[bootstrapIndex];
    if (!bootstrap || !isFirstChatOrientationMessage(bootstrap)) continue;
    const targetAgentId = firstChatOrientationTargetAgentId(bootstrap);
    if (!targetAgentId) continue;
    for (let messageIndex = bootstrapIndex + 1; messageIndex < messages.length; messageIndex += 1) {
      const candidate = messages[messageIndex];
      if (candidate?.senderId === bootstrap.senderId && messageRoutesToAgent(candidate, targetAgentId)) {
        completed.add(bootstrap.id);
        break;
      }
    }
  }
  return completed;
}

function firstChatOrientationTargetAgentId(msg: MessageWithDelivery): string | null {
  const mentions = readMentions(msg.metadata);
  return mentions.length === 1 ? (mentions[0] ?? null) : null;
}

function messageRoutesToAgent(msg: MessageWithDelivery, agentId: string): boolean {
  const addressedAgentIds = msg.metadata?.addressedAgentIds;
  if (Array.isArray(addressedAgentIds) && addressedAgentIds.includes(agentId)) return true;
  return readMentions(msg.metadata).includes(agentId);
}

function messageRenderFieldsEqual(a: MessageWithDelivery, b: MessageWithDelivery): boolean {
  return (
    messageBodyFieldsEqual(a, b) &&
    a.createdAt === b.createdAt &&
    (a.deliveryStatus ?? null) === (b.deliveryStatus ?? null)
  );
}

function messageBodyFieldsEqual(a: MessageWithDelivery, b: MessageWithDelivery): boolean {
  return (
    a.id === b.id &&
    a.chatId === b.chatId &&
    a.senderId === b.senderId &&
    a.senderKind === b.senderKind &&
    a.senderProvider === b.senderProvider &&
    a.format === b.format &&
    a.source === b.source &&
    a.inReplyTo === b.inReplyTo &&
    jsonLikeEqual(a.content, b.content) &&
    jsonLikeEqual(a.metadata, b.metadata)
  );
}

function mentionParticipantsEqual(
  a: readonly RenderedMentionParticipant[],
  b: readonly RenderedMentionParticipant[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    if (left.agentId !== right.agentId || left.name !== right.name || left.displayName !== right.displayName) {
      return false;
    }
  }
  return true;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonLikeEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonLikeEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isJsonRecord(a) || !isJsonRecord(b)) return false;
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i];
    if (!key || key !== bKeys[i]) return false;
    if (!jsonLikeEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * For snapshot-variant `documentContext`, return a map from the agent's
 * written raw token (suffix-stripped — wire format) to the failure reason.
 * Empty / absent variants return undefined so callers can short-circuit the
 * wrapping pass.
 */
export function failedDocMentionsFromMetadata(
  metadata: Record<string, unknown> | undefined,
): Map<string, DocSnapshotFailReason> | undefined {
  const parsed = documentContextSchema.safeParse(metadata?.documentContext);
  if (!parsed.success || parsed.data.kind !== "snapshot") return undefined;
  const failed = parsed.data.failedMentions;
  if (!failed || failed.length === 0) return undefined;
  const map = new Map<string, DocSnapshotFailReason>();
  for (const entry of failed) map.set(entry.raw, entry.reason);
  return map;
}

/**
 * User-facing tooltip text for an inert-chip reason. Kept in this file (not
 * the shared lib) because copy lives with the surface that renders it.
 */
function failedDocReasonTooltip(reason: DocSnapshotFailReason): string {
  switch (reason) {
    case "missing":
      return "文档不存在";
    case "out-of-fence":
      return "文档不在当前工作区";
    case "hidden-segment":
      return "路径包含受限段";
    case "too-large":
      return "文档超过预览大小限制";
    case "budget-exceeded":
      return "本条消息引用文档过多";
    case "unreadable":
      return "无法读取该文档";
  }
}

/**
 * React Query key for a doc `AttachmentRef`, keyed solely by attachmentId (the
 * blob is immutable, so the id is a stable cache key independent of which
 * message referenced it). The chat-view click handler seeds the ref here so the
 * drawer can read filename / sha256 / source.path without re-deriving them.
 */
export function docAttachmentRefQueryKey(attachmentId: string): readonly unknown[] {
  return ["chat-doc-attachment-ref", attachmentId] as const;
}

/**
 * React Query key for the FULL list of doc `AttachmentRef`s a single message
 * carries, keyed by messageId. The chat-view click handler seeds this so the
 * drawer can enumerate same-message sibling docs (relative `other.md` links)
 * on the seeded (no-fetch) path — `docAttachmentRefQueryKey` alone is keyed by
 * attachmentId and can't be enumerated. The cold-load / deep-link path falls
 * back to recovering the list from the chat's messages window.
 */
export function docMessageAttachmentRefsQueryKey(msgId: string): readonly unknown[] {
  return ["chat-doc-message-attachment-refs", msgId] as const;
}

function isInlineImageContent(content: unknown): content is FileMessageContent {
  if (typeof content !== "object" || content === null) return false;
  const c = content as Record<string, unknown>;
  return typeof c.data === "string" && typeof c.mimeType === "string" && (c.mimeType as string).startsWith("image/");
}

/**
 * Chat-image thumbnail styling.
 *
 * - `standalone` (a single-image message): shown at its natural aspect within
 *   a width AND height cap, so a tall image no longer runs the full column.
 * The width caps are `min(<desktop cap>, 100%)` so they never exceed the
 * (narrow, on mobile) message column — an inline `maxWidth` would otherwise
 * override the responsive `img { max-width: 100% }` preflight and overflow the
 * shared mobile chat surface.
 */
const STANDALONE_IMG_STYLE = {
  maxWidth: "min(25rem, 100%)",
  maxHeight: 360,
  borderRadius: "var(--radius-panel)",
  cursor: "zoom-in",
  display: "block",
} satisfies CSSProperties;
function StandaloneImageRef({ content }: { content: ImageRefContent }) {
  return <ImageRefGallery images={[content]} />;
}

/**
 * A single inline base64 image message (no attachment row): the thumbnail plus
 * its own lightbox. Download in the lightbox saves the `data:` URL directly.
 */
function InlineImage({ content }: { content: FileMessageContent }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const filename = content.filename ?? "image";
  const dataSrc = `data:${content.mimeType};base64,${content.data}`;
  const images: LightboxImage[] = [{ dataSrc, filename }];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpenIndex(0)}
        aria-label={`Open image ${filename}`}
        className="block border-none bg-transparent p-0"
        style={{ marginTop: 4, maxWidth: "100%", minWidth: 0 }}
      >
        <img src={dataSrc} alt={filename} style={STANDALONE_IMG_STYLE} />
      </button>
      <ImageLightbox images={images} index={openIndex} onIndexChange={setOpenIndex} />
    </>
  );
}

/**
 * Render a batched image message: optional caption rendered as markdown
 * (matching the regular text path so mention chips and links look the
 * same), then the images as a tidy equal-height gallery. One bubble per send,
 * one shared lightbox that pages through the batch.
 */
function ImageBatchFromRef({
  content,
  markdownComponents,
  rehypePlugins,
}: {
  content: ImageBatchRefContent;
  markdownComponents: Components;
  rehypePlugins: MarkdownProps["rehypePlugins"];
}) {
  const caption = content.caption?.trim() ?? "";
  return (
    <div className="flex flex-col" style={{ gap: 4 }}>
      {caption.length > 0 ? (
        <Markdown components={markdownComponents} rehypePlugins={rehypePlugins}>
          {caption}
        </Markdown>
      ) : null}
      <ImageRefGallery images={content.attachments} hasLeadingContent={caption.length > 0} />
    </div>
  );
}

type TimelineItem =
  | { kind: "message"; at: string; key: string; data: MessageWithDelivery }
  | { kind: "event"; at: string; key: string; data: SessionEventRow }
  | { kind: "workgroup"; at: string; key: string; events: SessionEventRow[]; startedAt: string };

/**
 * Resolve the one participant whose tag must remain visible on request-action
 * history rows:
 *   - a trusted Ask agent clarification targets the original asker;
 *   - its matching agent reply targets the human who asked for clarification;
 *   - a resolving Submit/Skip answer targets the agent that raised the request.
 *
 * The relation is derived from trusted metadata plus the loaded parent row.
 * Agent replies normally already start with a server-normalized mention; the
 * target is still returned so MessageBody can guarantee the pill without
 * duplicating that inline chip.
 */
function requestTagTargetAgentId(
  message: MessageWithDelivery,
  messagesById: ReadonlyMap<string, MessageWithDelivery>,
): string | null {
  const askAgent = readAskAgentMessageMetadata(message.metadata);
  if (askAgent) return askAgent.agentId;

  const resolution = readResolution(message.metadata);
  if (resolution) {
    const request = messagesById.get(resolution.request);
    if (request?.format === "request") return request.senderId;
    return readMentions(message.metadata)[0] ?? null;
  }

  if (!message.inReplyTo) return null;
  const clarification = messagesById.get(message.inReplyTo);
  if (!clarification) return null;
  const clarificationMarker = readAskAgentMessageMetadata(clarification.metadata);
  if (!clarificationMarker || clarificationMarker.agentId !== message.senderId) return null;
  return readMentions(message.metadata)[0] ?? clarification.senderId;
}

type ChatTimelineProps = {
  mobile: boolean;
  currentState: ReactNode;
  itemCount: number;
  visibleItems: readonly TimelineItem[];
  hiddenByBlock: number;
  readOnly: boolean;
  /** Trial surface: forwarded to each MessageRow to render plain sender
   *  identity (no navigating hovercard). */
  isTrial: boolean;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** The timeline's `relative` wrapper, used as the chat-summary overlay's
   *  positioning context (the summary card is portaled into it). */
  overlayContainerRef: RefObject<HTMLDivElement | null>;
  messagesEndRef: RefObject<HTMLDivElement | null>;
  defaultWorkgroupOpen: boolean;
  agentNameFn: (id: string) => string;
  /** Resolve an agent's pinned client id for the in-chat login entry point. */
  clientIdForAgent: (id: string) => string | null;
  /** True only when the caller owns the given client (in `GET /me/clients`). */
  ownsClient: (clientId: string) => boolean;
  agentAvatarFn: (id: string) => string | null;
  agentColorTokenFn: (id: string) => string | null;
  myAgentId: string | null;
  chatId: string;
  /** Non-human agent participants — drives the inline offline notice. */
  agents: ChatParticipantDetail[];
  mentionParticipants: RenderedMentionParticipant[];
  dockRequestId: string | undefined;
  gapAfterMessageId: string | null;
  firstNewItemIdx: number;
  dividerRef: RefObject<HTMLDivElement | null>;
  pillCount: number;
  onPillClick: () => void;
  orientationContinuing: boolean;
  orientationLifecycleCompleted: boolean;
  orientationHidden: boolean;
  onOrientationContinue: (bootstrap: MessageWithDelivery) => void;
};

const ChatTimeline = memo(function ChatTimeline({
  mobile,
  currentState,
  itemCount,
  visibleItems,
  hiddenByBlock,
  readOnly,
  isTrial,
  scrollContainerRef,
  overlayContainerRef,
  messagesEndRef,
  defaultWorkgroupOpen,
  agentNameFn,
  clientIdForAgent,
  ownsClient,
  agentAvatarFn,
  agentColorTokenFn,
  myAgentId,
  chatId,
  agents,
  mentionParticipants,
  dockRequestId,
  gapAfterMessageId,
  firstNewItemIdx,
  dividerRef,
  pillCount,
  onPillClick,
  orientationContinuing,
  orientationLifecycleCompleted,
  orientationHidden,
  onOrientationContinue,
}: ChatTimelineProps) {
  const messagesById = useMemo(() => {
    const map = new Map<string, MessageWithDelivery>();
    for (const item of visibleItems) {
      if (item.kind === "message") map.set(item.data.id, item.data);
    }
    return map;
  }, [visibleItems]);
  const completedOrientationMessageIds = useMemo(() => {
    const messageItems = visibleItems.filter(
      (item): item is Extract<TimelineItem, { kind: "message" }> => item.kind === "message",
    );
    return completedFirstChatOrientationMessageIds(
      messageItems.map((item) => item.data),
      orientationLifecycleCompleted,
    );
  }, [orientationLifecycleCompleted, visibleItems]);
  // Which non-human agents this turn awaits a reply from — routing-derived from
  // the latest message's persisted recipients (metadata.addressedAgentIds, which
  // includes the system addressedToAgentIds routing the onboarding bootstrap uses
  // but `mentions` omits). See awaitedAgentsFromMessage.
  const lastMessageItem = [...visibleItems].reverse().find((it) => it.kind === "message");
  const awaitedAgents = awaitedAgentsFromMessage(
    lastMessageItem?.kind === "message" ? lastMessageItem.data.metadata : undefined,
    agents,
  );
  return (
    <div ref={overlayContainerRef} className="relative flex-1 flex flex-col min-h-0">
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto"
        data-chat-timeline-scroll
        style={{ padding: `var(--sp-2_5) ${mobile ? "var(--sp-4)" : "var(--sp-6)"}` }}
      >
        <div style={{ maxWidth: "clamp(55rem, 75%, 70rem)", margin: "0 auto", width: "100%" }}>
          {currentState}
          {itemCount === 0 && (
            <div
              className="flex flex-col items-center text-body"
              style={{ color: "var(--fg-3)", padding: "var(--sp-8) 0", gap: 6 }}
            >
              <MessageSquare className="h-8 w-8" style={{ opacity: 0.3 }} />
              {readOnly ? "No messages yet" : "Send a message to start the conversation"}
            </div>
          )}
          <div className="flex flex-col" style={{ gap: 4 }}>
            {visibleItems.flatMap((item, idx) => {
              let node: ReactNode = null;
              if (item.kind === "workgroup") {
                // Default to folded while chatDetail is still loading — opening
                // a group chat's card for one frame and then folding it after
                // chatDetail resolves is worse than under-opening direct chats
                // by the same one-frame window.
                node = (
                  <WorkingTurn
                    key={item.key}
                    events={item.events}
                    startedAt={item.startedAt}
                    defaultOpen={defaultWorkgroupOpen}
                    agentNameFn={agentNameFn}
                    agentAvatarFn={agentAvatarFn}
                    agentColorTokenFn={agentColorTokenFn}
                  />
                );
              } else if (item.kind === "event") {
                const ev = item.data;
                switch (ev.kind) {
                  case "error":
                    node = (
                      <ErrorRow
                        key={item.key}
                        event={ev}
                        agentNameFn={agentNameFn}
                        clientIdForAgent={clientIdForAgent}
                        ownsClient={ownsClient}
                      />
                    );
                    break;
                  default:
                    // assistant_text / tool_call / thinking are folded into
                    // the workgroup card above; turn_end is filtered upstream;
                    // anything else is dropped.
                    node = null;
                }
              } else {
                const msg = item.data;
                node = (
                  <MessageRow
                    key={item.key}
                    msg={msg}
                    requestTagAgentId={requestTagTargetAgentId(msg, messagesById)}
                    myAgentId={myAgentId}
                    agentNameFn={agentNameFn}
                    agentAvatarFn={agentAvatarFn}
                    agentColorTokenFn={agentColorTokenFn}
                    mentionParticipants={mentionParticipants}
                    isTrial={isTrial}
                    orientationCompleted={completedOrientationMessageIds.has(msg.id)}
                    orientationHidden={orientationHidden}
                    orientationContinuing={orientationContinuing}
                    onOrientationContinue={onOrientationContinue}
                  />
                );
              }
              // Insert the gap banner immediately after the last cached
              // message when there's a known break between cache and the
              // server window.
              const isGapAnchor = item.kind === "message" && item.data.id === gapAfterMessageId;
              // Insert the "New Messages" divider before the first item
              // whose message id is strictly newer than the current anchor
              // (snapshotted at chat-open; re-armed when the divider scrolls
              // past the viewport top — see the IntersectionObserver above).
              const showDivider = idx === firstNewItemIdx;
              const prelude = showDivider ? <UnreadDivider key="unread-divider" ref={dividerRef} /> : null;
              const epilogue =
                isGapAnchor && item.kind === "message" ? <HistoryGapBanner key={`gap-after-${item.data.id}`} /> : null;
              if (prelude || epilogue) {
                const out: ReactNode[] = [];
                if (prelude) out.push(prelude);
                out.push(node);
                if (epilogue) out.push(epilogue);
                return out;
              }
              return node;
            })}
            {/* Blocking truncation marker: the conversation past the question is
                hidden until I answer it above. Keeps the cut from reading as a
                load error / empty tail. */}
            {hiddenByBlock > 0 ? (
              <div
                className="mono text-caption"
                style={{ color: "var(--fg-4)", textAlign: "center", padding: "var(--sp-3) 0 var(--sp-1)" }}
              >
                {`Answer the question above to see ${hiddenByBlock} newer ${
                  hiddenByBlock === 1 ? "message" : "messages"
                }`}
              </div>
            ) : null}
          </div>
          {/* No offline-agent notice on the trial surface: its "Reconnect"
              action navigates to /settings/computers (an escape hatch), and a
              service-managed trial agent has no computer for the user to
              reconnect anyway — liveness is First Tree's concern here. */}
          {isTrial ? null : <ChatOfflineNotice chatId={chatId} agents={awaitedAgents} />}
          <div ref={messagesEndRef} />
        </div>
      </div>
      {/* Floating "↓ N new messages" pill — surfaces whenever there are messages
          newer than the user's session high watermark. Own sends never trigger
          the pill because send paths pre-advance the watermark to the new
          message id. */}
      {pillCount > 0 && !dockRequestId ? <NewMessagesPill count={pillCount} onClick={onPillClick} /> : null}
    </div>
  );
});

/**
 * Renders the provider entity link beside an SCM-owned chat title. The URL is
 * persisted only after the provider ingress authority validates its origin;
 * manual/follow-only chats carry no provider anchor metadata and render none.
 *
 * Defensive parsing: `metadata` is typed `Record<string, unknown>` on the
 * wire, so we narrow inline rather than trust the shape. A schema parse would
 * be ideologically purer but the cost of pulling Zod into a render path for a
 * 2-field check isn't worth it.
 */
function EntityLink({ metadata }: { metadata: Record<string, unknown> | undefined }) {
  const parsed = chatMetadataSchema.safeParse(metadata);
  if (!parsed.success || (parsed.data.source !== "github" && parsed.data.source !== "gitlab")) return null;
  const url = parsed.data.entityUrl ?? null;
  if (!url) return null;
  const provider = parsed.data.source === "github" ? "GitHub" : "GitLab";
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`View on ${provider}`}
      className="inline-flex items-center"
      style={{ color: "var(--fg-3)", padding: "0 var(--sp-1)", textDecoration: "none" }}
    >
      <ExternalLink className="h-3.5 w-3.5" />
    </a>
  );
}

/** How long the group-mention tip bubble stays up (no-interaction ceiling). */
const MENTION_TIP_MS = 4000;
/** Exit-animation duration before the tip bubble unmounts. */
const MENTION_TIP_EXIT_MS = 300;

export function ChatView({
  agentId,
  chatId,
  initialChatDetail,
  readOnly = false,
  titleFallback,
  joinAction,
  narrow = false,
  onShowConversations = null,
  presentation = "workspace",
  isTrial = false,
}: {
  agentId: string;
  chatId: string;
  /** Chat detail already fetched by the chat-id shell. Used to avoid an
   * immediate same-key refetch when ChatView mounts for the same chat. */
  initialChatDetail?: ChatDetail;
  /** When true, render watching mode: timeline only, no rename, no [+] participant,
   *  composer slot replaced with a Join panel. */
  readOnly?: boolean;
  /** Landing-campaign trial surface: hide chat-management escape hatches
   *  (add participant, agent pause/resume) without switching to watcher mode —
   *  the trial keeps its live composer for the awaiting-user answer flow. */
  isTrial?: boolean;
  /** Pre-loaded title shown while `chatDetail` is still fetching — typically
   *  the row's `title` from the `me/chats` cache the chat list already has hot.
   *  Without it, the header flashes "…" on every cold open. */
  titleFallback?: string | null;
  /** Bundled join contract: when present in `readOnly`, the Join panel renders
   *  the button + inline error/loading. All three travel together — passing
   *  `error` without `onJoin` would render a dead error with no recovery. */
  joinAction?: {
    onJoin: () => void;
    joining: boolean;
    error: string | null;
  };
  /** Workspace shell is in narrow-viewport mode (<768). Two effects:
   *  (1) `onShowConversations` is non-null, so we render a hamburger in
   *  the chat header; (2) mobile presentation can replace the full details
   *  rail with a participants sheet. */
  narrow?: boolean;
  /** Generic narrow Workspace keeps the full details rail, including GitHub
   * state. `/m/chat` opts into the smaller mobile participants sheet. */
  presentation?: "workspace" | "mobile";
  /** Non-null only in narrow mode. Invoking it summons the conversation-
   *  list overlay (which lives in `WorkspacePage`). */
  onShowConversations?: (() => void) | null;
}) {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const inspectAskMode = searchParams.get("showAsk") === "false";
  const agentName = useAgentNameMap();
  const agentIdentity = useAgentIdentityMap();
  /**
   * Avatar URL resolver derived from the identity map: returns the
   * sender's resolved avatar (uploaded agent image, or — for human
   * agents — the backing user's GitHub avatar). `null` when the agent
   * is missing from the identity map or has no avatar; the timeline
   * row's `<Avatar>` then falls back to a hue-seeded color disc +
   * initial.
   */
  const agentAvatar = useCallback((id: string) => agentIdentity(id)?.avatarImageUrl ?? null, [agentIdentity]);
  /**
   * Manager-selected hue override (`hue-0..7`) for the sender. `null`
   * when no override is set, in which case the fallback hue is derived
   * from a deterministic djb2 hash on the agent UUID. Threading this
   * through the timeline keeps a manager's color choice in sync with
   * `ChatRowAvatar` on the left rail (both feed `resolveAvatarHue`).
   */
  const agentColorToken = useCallback((id: string) => agentIdentity(id)?.avatarColorToken ?? null, [agentIdentity]);
  const { agentId: myAgentId, memberId: myMemberId, organizationId, user } = useAuth();
  // Unsent draft text, cached per user + chat in browser-local storage so it
  // survives chat switches and reloads (ChatView is not remounted on switch).
  // Clearing the draft on send empties its stored entry.
  const [draft, setDraft] = useChatDraftText(user?.id ?? null, chatId);
  // Viewer-chosen timeline filter ("show only my conversation with agent X"),
  // cached per user + chat in browser-local storage. Distinct from the
  // `?focus=` URL param below: the param is a TRANSIENT view a navigation
  // (e.g. "Show earlier chat" on an ask review) applies for this visit only,
  // while this stored value is an explicit user choice that survives reloads.
  const [storedFilterAgentId, setStoredFilterAgentId] = useChatMessageFilter(user?.id ?? null, chatId);
  // Always-current chat id for async send rollbacks: a send that FAILS after
  // the user switched chats must restore its rejected text into the originating
  // chat, never the one now in view (the draft state is shared and ChatView
  // isn't remounted on switch). Synced in a layout effect — it runs only for
  // COMMITTED renders (so a concurrent render React starts then abandons can't
  // leave the ref pointing at a chat that never committed, which a render-phase
  // write would) and synchronously in the commit phase before any async
  // send-failure callback for that frame can fire (so there's no stale window,
  // unlike a passive effect). Only read inside async callbacks.
  const chatIdRef = useRef(chatId);
  useLayoutEffect(() => {
    chatIdRef.current = chatId;
  }, [chatId]);
  // Always-current draft text, for async failure callbacks that must decide
  // whether the user typed something new during the in-flight window (a
  // stale closure would misjudge the rollback guards). Same commit
  // discipline as `chatIdRef` above.
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  // Always-current committed search params, for async callbacks that must
  // not act on the snapshot captured when their operation STARTED (e.g. the
  // need-you queue advance: a manual chat switch mid-send deletes `nq`, and
  // the stale closure must not resurrect it). Same commit discipline as
  // `chatIdRef` above.
  const latestSearchParamsRef = useRef(searchParams);
  useLayoutEffect(() => {
    latestSearchParamsRef.current = searchParams;
  }, [searchParams]);
  const [cursor, setCursor] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Group-mention tip bubble: a transient popover above the send button, shown
  // only when a group send is attempted with no @mention. `"hidden"` = not
  // rendered; `"in"` = shown (entrance anim); `"out"` = playing the exit anim
  // before unmount. Driven by `flashMentionTip` / `dismissMentionTip` below.
  const [mentionTip, setMentionTip] = useState<"hidden" | "in" | "out">("hidden");
  // Mirror of `mentionTip` for cheap reads inside callbacks (avoids re-creating
  // them on every phase change); lets `dismissMentionTip` early-out when already
  // hidden instead of arming a needless timer on every keystroke.
  const mentionTipPhaseRef = useRef(mentionTip);
  mentionTipPhaseRef.current = mentionTip;
  const mentionTipHoldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mentionTipExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The chat that owns the current tip. The bubble only renders while this
  // matches the viewed `chatId`, so a tip from a previous chat can never paint
  // in the next one — a render-time guard that holds regardless of effect timing.
  const mentionTipChatId = useRef<string | null>(null);
  // Answering a blocking ask is owned by the AskTakeover overlay, which composes
  // its own text + @mentions + image attachments. `askBusy` disables the card
  // while its resolving reply is in flight (kept true through success so the
  // card stays inert until the resolved request unmounts it — no double-submit);
  // `askError` surfaces a send failure IN the card (the composer is covered).
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const { pendingAttachments, addFiles, removeAttachment, clearAttachments, restoreAttachments } =
    usePendingAttachments({
      onError: setUploadError,
      // Dismiss a stale upload error (e.g. "file too large") the moment the
      // user adds or removes an attachment — they're already fixing it.
      onChange: () => setUploadError(null),
    });
  const clearMentionTipTimers = useCallback(() => {
    if (mentionTipHoldTimer.current) clearTimeout(mentionTipHoldTimer.current);
    if (mentionTipExitTimer.current) clearTimeout(mentionTipExitTimer.current);
    mentionTipHoldTimer.current = null;
    mentionTipExitTimer.current = null;
  }, []);
  // Show the tip on a blocked send attempt (Enter or clicking the dimmed send
  // button). Re-arming resets the timers so a repeat attempt refreshes the
  // bubble rather than stacking timers. Auto-hides after MENTION_TIP_MS via a
  // brief exit phase.
  const flashMentionTip = useCallback(() => {
    clearMentionTipTimers();
    // Stamp the chat that owns this tip so the render gate can refuse to paint
    // it in any other chat, even for a single frame before effects run.
    mentionTipChatId.current = chatId;
    setMentionTip("in");
    mentionTipHoldTimer.current = setTimeout(() => {
      setMentionTip("out");
      mentionTipExitTimer.current = setTimeout(() => setMentionTip("hidden"), MENTION_TIP_EXIT_MS);
    }, MENTION_TIP_MS);
  }, [clearMentionTipTimers, chatId]);
  // Dismiss early (user started typing, addressed someone, or the gate lifted):
  // play the exit anim if currently shown, otherwise just ensure it's hidden.
  const dismissMentionTip = useCallback(() => {
    // Already gone — nothing to dismiss (skips per-keystroke timer churn).
    if (mentionTipPhaseRef.current === "hidden") return;
    clearMentionTipTimers();
    setMentionTip((prev) => (prev === "in" ? "out" : "hidden"));
    mentionTipExitTimer.current = setTimeout(() => setMentionTip("hidden"), MENTION_TIP_EXIT_MS);
  }, [clearMentionTipTimers]);
  useEffect(() => clearMentionTipTimers, [clearMentionTipTimers]);
  // Hard-reset on chat switch. ChatView is long-lived across chats, so a tip
  // triggered in one group chat must not linger into the next — the gate-lift
  // effect won't fire when both chats are group/no-mention (the gate stays
  // true). The render gate (`mentionTipChatId.current === chatId`) already keeps
  // a stale tip from painting in the new chat; this pre-paint `useLayoutEffect`
  // additionally drains the timers and hard-hides so no exit animation plays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chatId is a reset trigger — the body doesn't read it, but the tip must clear whenever the viewed chat changes
  useLayoutEffect(() => {
    clearMentionTipTimers();
    setMentionTip("hidden");
    mentionTipChatId.current = null;
  }, [chatId, clearMentionTipTimers]);
  // Right-rail visibility. The rail holds participants + GitHub bindings; the
  // running summary now lives in the pinned ChatSummary above the stream, not
  // here. Default: the user's stored preference if they have ever toggled the
  // rail (a global preference, not per-chat), otherwise collapsed for the full
  // reading column.
  const storedSidebarPref = useRef<boolean | null>(loadSidebarOpen());
  const useMobileDetailsSheet = presentation === "mobile";
  // Touch-optimized composer: on the phone surface the action toolbar moves
  // out of the textarea's bottom-padding overlay into a normal flow row, tap
  // targets grow to the ~44 touch minimum, the box rests at one line, the placeholder drops
  // the desktop keyboard-shortcut teaching text, and Enter inserts a newline
  // (soft keyboards have no Shift+Enter, so send is the button only). Gated on
  // the mobile route rather than a viewport query so the structural + sizing
  // changes flip together with one signal; font-size stays synced separately
  // via the `--composer-font-size` zoom guard on both the textarea and mirror.
  const composerMobile = presentation === "mobile";
  const [showSidebar, setShowSidebar] = useState<boolean>(storedSidebarPref.current ?? false);
  const [showMobileDetails, setShowMobileDetails] = useState(false);
  const detailsOpen = useMobileDetailsSheet ? showMobileDetails : showSidebar;
  // Persist only genuine user choices (toggle / dismiss / open), never the
  // transient doc-preview stash — that must not masquerade as an explicit
  // preference. `setSidebarByUser` writes through to localStorage;
  // system-driven changes use `setShowSidebar`.
  const setSidebarByUser = useCallback(
    (open: boolean | ((v: boolean) => boolean)) => {
      if (useMobileDetailsSheet) {
        setShowMobileDetails((prev) => (typeof open === "function" ? open(prev) : open));
        return;
      }
      setShowSidebar((prev) => {
        const next = typeof open === "function" ? open(prev) : open;
        storedSidebarPref.current = next;
        saveSidebarOpen(next);
        return next;
      });
    },
    [useMobileDetailsSheet],
  );

  // The chat id the description-driven rail default was last applied for.
  // Doc-preview opens to the right of chat-view (mounted at workspace level);
  // we render two right rails on the same row, so when the user clicks a doc
  // link we collapse this sidebar to give the preview the right slot it
  // expects. Stash whether the sidebar was visible at the moment doc-preview
  // opened so we can auto-restore it when the preview closes — the user did
  // not ask to dismiss the sidebar, they only opened a doc.
  const hasDocPreview = Boolean(searchParams.get("docChat") && searchParams.get("docAttachment"));
  const sidebarBeforeDocPreviewRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (hasDocPreview) {
      if (sidebarBeforeDocPreviewRef.current === null) {
        sidebarBeforeDocPreviewRef.current = showSidebar;
        if (showSidebar) setShowSidebar(false);
      }
    } else if (sidebarBeforeDocPreviewRef.current !== null) {
      const restore = sidebarBeforeDocPreviewRef.current;
      sidebarBeforeDocPreviewRef.current = null;
      if (restore) setShowSidebar(true);
    }
  }, [hasDocPreview, showSidebar]);
  const toggleSidebar = useCallback(() => {
    // When doc-preview is open the sidebar icon means "swap to chat
    // details": close the preview AND open the sidebar in one click.
    // Without this branch the click would only flip showSidebar, which
    // the auto-restore effect above would immediately revert because
    // hasDocPreview is still true.
    if (hasDocPreview) {
      const next = new URLSearchParams(searchParams);
      next.delete("docChat");
      next.delete("docMsg");
      // Current owner of which doc is open (attachment-ref model).
      next.delete("docAttachment");
      // Legacy params from the pre-convergence `docPath` model — still cleared
      // so a stale URL minted before the migration also clears cleanly.
      next.delete("docAgent");
      next.delete("docPath");
      next.delete("docBase");
      setSearchParams(next, { replace: true });
      sidebarBeforeDocPreviewRef.current = true;
      return;
    }
    setSidebarByUser((v) => !v);
  }, [hasDocPreview, searchParams, setSearchParams, setSidebarByUser]);
  // Esc closes the rail when it's open AND the focus is not inside an
  // editable element (textarea / input). Otherwise pressing Esc to
  // dismiss an IME composition or clear a draft would unexpectedly
  // collapse the rail too. Skip while doc-preview owns the right rail —
  // its own component handles Esc to close itself.
  useEffect(() => {
    if (!detailsOpen || hasDocPreview) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A nested top layer (for example a dialog or autocomplete) owns the first
      // Escape and marks it handled. Keep the details rail open until the next
      // Escape instead of dismissing two layers in one keypress.
      if (event.defaultPrevented) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        const tag = active.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || active.isContentEditable) return;
      }
      setSidebarByUser(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [detailsOpen, hasDocPreview, setSidebarByUser]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const readOnlyComposerRef = useRef<HTMLDivElement | null>(null);
  const blockedComposerRef = useRef<HTMLDivElement | null>(null);
  // Shared focus target for every inspect-mode composer branch (the reopen
  // button, the fail-closed pending/error panel) and ComposeStatusBar's
  // fallback — typed as HTMLElement so both element kinds can attach.
  const inspectComposerRef = useRef<HTMLElement | null>(null);
  // The composer footer band — wraps BOTH the request dock (with its option
  // radios) and the composer. The Enter-to-resolve backstop binds its keydown
  // listener here, not on `window`, so it only sees keys from inside the
  // composer/dock subtree: a portaled dialog (custom Select listbox, Radix
  // dialog) rendered over a still-mounted chat can't bubble Enter into it and
  // silently resolve the pinned question in the background.
  const composerFooterRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // Scrollable container that holds the message timeline. Ref is wired
  // up on the corresponding <div> below; consumed by useChatScroll (for
  // ResizeObserver-stabilised scrolling) and useReadTracker (as the
  // IntersectionObserver root).
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  // Non-editable selections dispatch `copy` at the focused node (often body or
  // the composer), not at the message element that contains the selection.
  // Listen on the owning document so ordinary and cross-message timeline copy
  // always reaches the canonical-handle rewrite, then scope strictly back to
  // this chat's scroll container through the selection Range.
  useEffect(() => {
    const ownerDocument = scrollContainerRef.current?.ownerDocument ?? document;
    return installTimelineMentionCopy(ownerDocument, () => scrollContainerRef.current);
  }, []);
  // Positioning context for the chat-summary floating card: the expanded
  // summary is portaled into the timeline's `relative` wrapper and laid out
  // `absolute; top:0` over the message area, so it never occupies stream space
  // (no reflow) and always has a real scroll target under the cursor.
  const overlayContainerRef = useRef<HTMLDivElement>(null);

  // useChatScroll is declared up here (rather than alongside the M2
  // jump-to-position logic below) because `sendMut`'s onSuccess
  // needs to call `scrollToBottom` — and sendMut is declared
  // shortly after this point. The hook only depends on
  // `scrollContainerRef`, which is just a ref.
  const { scrollToBottomImmediate, scrollToMessageImmediate, scrollToBottom, scrollToMessage, isAtBottom } =
    useChatScroll(scrollContainerRef);

  // Auto-grow the composer up to the CSS `max-height` cap (10.5rem ≈ 8
  // visible lines). Same hook as the new-chat composer for a consistent
  // typing experience across both entry points. NOTE: the call site lives
  // further down, right after `mentionComposer` — the effect must be
  // driven by the textarea's actual bound value (`displayText`).
  /** Once-per-chat guard for the focus auto-prime: after the user has
   * focused the input even once, we don't keep slapping `@` back into an
   * empty draft. Reset when switching chats. */
  const focusPrimedRef = useRef(false);
  // Current-draft provenance for the single `@` inserted by focus auto-prime.
  // This is intentionally narrower than `focusPrimedRef`: the latter only
  // means auto-prime has ever happened in this chat, while this flag means the
  // current draft is still the untouched auto-prime token.
  const autoPrimedDraftRef = useRef(false);
  /** Once-per-session set of chatIds we've pre-filled. Set semantics
   * (not a single ref) so revisiting an empty chat we already touched
   * doesn't re-stamp the greeting on top of the user's cleared draft.
   * Persists for the life of the ChatView component. */
  const prefilledChatsRef = useRef<Set<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset is intentionally chatId-scoped.
  useEffect(() => {
    focusPrimedRef.current = false;
    autoPrimedDraftRef.current = false;
  }, [chatId]);

  // Hydrate timeline from local IndexedDB cache so chat-switches feel
  // instant (no spinner-then-content flash). Cache scope is messages only;
  // session_events / session_outputs are session-lifecycle scoped on the
  // server (see agent-hub/client-runtime.md) and intentionally not cached.
  // staleTime: Infinity — cache lookup never re-fetches; React Query's
  // gcTime keeps the result in memory for instant re-display when the user
  // bounces between chats.
  const { data: cachedMessages } = useQuery({
    queryKey: ["chat-messages-cache", chatId],
    queryFn: () => getCachedMessages(chatId),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  // Server fetch — same 5s polling as before, plus a fire-and-forget
  // write-through to the cache so subsequent opens hit hot. The cache
  // write is intentionally not awaited: it must never delay rendering or
  // surface as an error to the user; on IndexedDB unavailability it
  // silently no-ops.
  //
  // FOLLOW-UP: this loads only the latest 50 messages (no pagination) and
  // the events query below only the primary agent's events. The status
  // surfaces' "jump to timeline" gates clickability on what's actually
  // mounted (useMountedAnchors), so older / non-primary-agent anchors
  // simply aren't clickable yet. Full jump coverage needs message
  // pagination + multi-agent event loading — tracked as a separate effort.
  //
  // TODO(perf): the write-through re-upserts all 50 messages every 5s
  // (~600 idempotent IDB puts/min/chat). Functionally correct because
  // upsert is keyed by [chatId, messageId], but most writes overwrite
  // identical rows. A future iteration can diff against the cached set
  // and only write rows whose id is new or whose deliveryStatus changed.
  // Flagged by yuezengwu in PR 286 review — non-blocking.
  const { data: messagesData } = useQuery({
    queryKey: ["chat-messages", chatId],
    queryFn: async () => {
      const fresh = await listChatMessages(chatId, { limit: 50 });
      void cacheMessages(chatId, fresh.items);
      return fresh;
    },
    refetchInterval: 5_000,
  });

  // The viewer's open questions in this chat, fetched independently of the
  // capped 50-message timeline window above. The blocking answer UI unions
  // these into its derivation (`blockingMessages`) so an open ask that has
  // scrolled past the latest page still surfaces. Same 5s poll + WS
  // invalidation as the timeline; the query usually returns 0–1 rows.
  // The composer also gates on this query's mount-scoped confirmation: until
  // a fetch completes in this mount, an empty derivation is unknown, not
  // "no requests" — see `openRequestsUnverified` below.
  const openRequestsQuery = useQuery({
    queryKey: ["chat-open-requests", chatId],
    queryFn: () => listChatOpenRequests(chatId),
    refetchInterval: 5_000,
  });
  const { data: openRequestsData } = openRequestsQuery;

  const {
    data: chatDetail,
    isLoading: chatDetailLoading,
    isFetching: chatDetailFetching,
  } = useQuery({
    queryKey: ["chat-detail", chatId],
    queryFn: () => getChat(chatId),
    enabled: !!chatId,
    initialData: initialChatDetail?.id === chatId ? initialChatDetail : undefined,
    staleTime: 10_000,
  });

  // A globally addressed chat may render before the shell finishes switching
  // Teams. Bind the trust decision to the rendered chat's Team, never to the
  // transient shell selection, and refresh it so remote connection changes
  // eventually replace (or remove) the compact-label trust boundary.
  const chatOrganizationId = chatDetail?.organizationId ?? null;
  const { instanceOrigin: gitlabInstanceOrigin, markdownComponents: askMarkdownComponents } =
    useGitlabEntityPresentation(chatOrganizationId);

  // Fetch one chat-scoped batch with an independent newest-first window per
  // non-human speaker. Chat membership is the disclosure boundary, so a
  // private speaker is inspectable here without becoming org-discoverable.
  // One batch also prevents the old N-query fanout as group size grows.
  const { data: eventFeedsData } = useQuery({
    queryKey: chatSessionEventsQueryKey(chatId),
    queryFn: () => listChatSessionEvents(chatId, { limit: 200, direction: "desc" }),
  });

  // The right rail no longer auto-opens per chat: the running summary moved to
  // the pinned ChatSummary (above the stream), so the rail — now just
  // participants + GitHub bindings — simply follows the user's stored
  // open/closed preference.

  // Cumulative token usage for the whole chat (server SUM over token_usage
  // events). This is secondary information, so a foreground-only one-minute
  // refresh is sufficient; React Query also fetches on mount and refocus.
  const { data: chatTokenUsage } = useQuery(chatTokenUsageQueryOptions(chatId));
  const chatProcessedTokens = chatTokenUsage ? processedTokenCount(chatTokenUsage) : 0;

  /** Org-wide agent list, consumed by `managedByMeMap` for picker
   *  grouping and by the identity-map hooks (`useAgentIdentityMap` etc.)
   *  that drive chip / avatar rendering. The `@` autocomplete is
   *  membership-scoped (`mentionCandidates` below) and does NOT read
   *  from this list — inviting a new agent goes through the `[+]`
   *  button, which owns its own server-search via `useOrgAgentsSearch`
   *  (issue 494) and is therefore not capped at the 100-row first page.
   *
   *  Shared single React Query cache, one HTTP fetch per refetch tick.
   *  See issue 495. */
  const { data: orgAgentsPage } = useOrgAgents();

  /**
   * Optimistic-update helpers for the messages cache. Wrap setQueryData so
   * the POST-then-refetch round trip doesn't gate the user's own message
   * from appearing above the composer — we render a `pending` row instantly
   * and reconcile with the server's row once the request resolves. Shared
   * between text-only (sendMut) and the image upload path (handleSend).
   *
   * The query key is memoized so the three useCallback wrappers below get a
   * stable reference (otherwise a new `[...]` literal every render would
   * invalidate the callbacks on every parent re-render).
   */
  const messagesQueryKey = useMemo(() => ["chat-messages", chatId] as const, [chatId]);
  const insertOptimisticMessage = useCallback(
    (msg: MessageWithDelivery) => {
      queryClient.setQueryData<PaginatedMessages>(messagesQueryKey, (prev) => ({
        items: [...(prev?.items ?? []), msg],
        nextCursor: prev?.nextCursor ?? null,
      }));
    },
    [queryClient, messagesQueryKey],
  );
  const replaceOptimisticMessage = useCallback(
    (tempId: string, saved: MessageWithDelivery) => {
      queryClient.setQueryData<PaginatedMessages>(messagesQueryKey, (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((m) => (m.id === tempId ? { ...saved, deliveryStatus: "sent" as const } : m)),
        };
      });
    },
    [queryClient, messagesQueryKey],
  );
  const removeOptimisticMessages = useCallback(
    (tempIds: ReadonlySet<string>) => {
      if (tempIds.size === 0) return;
      queryClient.setQueryData<PaginatedMessages>(messagesQueryKey, (prev) => {
        if (!prev) return prev;
        return { ...prev, items: prev.items.filter((m) => !tempIds.has(m.id)) };
      });
    },
    [queryClient, messagesQueryKey],
  );
  const buildOptimisticTextMessage = useCallback(
    (
      text: string,
      route?: { mentions?: string[]; inReplyTo?: string; resolves?: RequestResolution; attachments?: AttachmentRef[] },
    ): MessageWithDelivery | null => {
      if (!myAgentId) return null;
      return {
        id: `optimistic-${crypto.randomUUID()}`,
        chatId,
        senderId: myAgentId,
        senderKind: "member",
        senderProvider: null,
        format: "text",
        content: text,
        // Stamp the routing/lifecycle metadata on the optimistic row so
        // `deriveRequestState` flips a just-answered request immediately —
        // the dock unpins and the card resolves without waiting for the
        // POST + refetch round-trip (otherwise the still-"open" question
        // invites a second resolve send on a slow link). `attachments` lets a
        // document-only send render its file chips optimistically too.
        metadata: {
          ...(route?.mentions && route.mentions.length > 0 ? { mentions: route.mentions } : {}),
          ...(route?.resolves ? { resolves: route.resolves } : {}),
          ...(route?.attachments && route.attachments.length > 0 ? { attachments: route.attachments } : {}),
        },
        inReplyTo: route?.inReplyTo ?? null,
        source: "web",
        createdAt: new Date().toISOString(),
        deliveryStatus: "pending",
      };
    },
    [chatId, myAgentId],
  );

  // Pre-advance target for the session high water: the id of a
  // message the USER just sent (text-only or file path). The actual
  // `setSessionHighestId` call happens in an effect further down,
  // because `setSessionHighestId` is declared below this point with
  // the rest of the tracker/pill state — both paths surface a
  // pending advance here, the effect drains it.
  //
  // Why pre-advance is the right mechanism: without it, after the
  // server returns the new message and `mergedMessages` grows, the
  // tracker still reports the PREVIOUS last-visible message as the
  // bottom-visible until the smooth-scroll animation reaches the
  // new row. During that ~300ms window, `pillCount = 1` and the
  // pill flashes "↓ 1 new message" for the user's own send. By
  // bumping `sessionHighestId` to the new message's id immediately
  // on `onSuccess`, `pillCount` stays 0 from the very first render
  // that contains the new message — no flash possible.
  //
  // The `chatId` is tracked alongside the message id so a send
  // whose response arrives AFTER the user has switched chats
  // doesn't pollute the new chat's watermark. Per PR 286 manual
  // sign-off rev 10 (reviewer's option C).
  const [pendingHighWaterAdvance, setPendingHighWaterAdvance] = useState<{ chatId: string; messageId: string } | null>(
    null,
  );

  // True while the pair filter is hiding at least one loaded message. Every
  // watermark-advancing path — the read tracker's DOM tip, the own-send
  // durable read-state write, and the own-send session pre-advance — must
  // check it: an own send is chronologically newer than a hidden arrival, so
  // advancing any watermark to it would mark the hidden message as seen
  // (and the IDB write never self-heals). Held in a ref, assigned each
  // render right after the filtered projection is computed, so async send
  // callbacks read the CURRENT narrowing (a hidden message may arrive while
  // a send is in flight — a closure-captured boolean would be stale).
  // Own sends stay pill-invisible without any advance: the pill and divider
  // both skip viewer-authored messages outright.
  const readWatermarkFrozenRef = useRef(false);

  // Bundles the optimistic-insert + watermark pre-advance pair into
  // one call so every own-send entry point (text, image, text-after-
  // image, and any future variant like resend or forward) keeps the
  // invariant "the same render that adds an own optimistic row also
  // moves the watermark past it". Avoids the per-call-site copy that
  // a reviewer flagged as easy to skip when adding a new send path.
  const insertOwnOptimisticMessage = useCallback(
    (msg: MessageWithDelivery) => {
      insertOptimisticMessage(msg);
      if (!readWatermarkFrozenRef.current) setPendingHighWaterAdvance({ chatId, messageId: msg.id });
    },
    [insertOptimisticMessage, chatId],
  );

  const sendMut = useMutation({
    mutationFn: ({
      content,
      mentions,
      inReplyTo,
      resolves,
      skillPrecondition,
    }: {
      content: string;
      mentions: string[];
      inReplyTo?: string;
      resolves?: RequestResolution;
      preserveDraft?: boolean;
      skillPrecondition?: {
        recipientAgentId: string;
        expectedConfigVersion: number;
        resourceId: string;
        requestedSlug: string;
      };
      retryProvenance?: { agentId: string; resourceId: string; name: string; version: number } | null;
    }) =>
      // `resolves` rides the blocking question's answer send (option
      // selections + free text merged) — see the `dockRequest` branch in
      // handleSend. Plain sends keep the 3-arg shape (no opts on the wire).
      inReplyTo || resolves || skillPrecondition
        ? sendChatMessage(chatId, content, mentions, { inReplyTo, resolves, skillPrecondition })
        : sendChatMessage(chatId, content, mentions),
    // Optimistic insert: render the user's row above the composer immediately
    // and clear the draft so the input feels responsive even when the POST
    // round-trip + follow-up GET take 1–2s. The ctx returned here is threaded
    // to onError / onSuccess so we can reconcile with the server row.
    onMutate: async ({ content, mentions, inReplyTo, resolves, preserveDraft, retryProvenance }) => {
      await queryClient.cancelQueries({ queryKey: messagesQueryKey });
      const previousDraft = draft;
      if (!preserveDraft) setDraft("");
      const optimistic = buildOptimisticTextMessage(content, { mentions, inReplyTo, resolves });
      const ctx = {
        previousDraft,
        sendChatId: chatId,
        sendUserId: user?.id ?? null,
        retryProvenance: retryProvenance ?? null,
      };
      if (!optimistic) return { tempId: null, ...ctx };
      insertOwnOptimisticMessage(optimistic);
      return { tempId: optimistic.id, ...ctx };
    },
    onSuccess: (saved, _content, ctx) => {
      if (ctx?.tempId) replaceOptimisticMessage(ctx.tempId, saved);
      // Refresh the workspace sidebar the moment the message is durable —
      // server's predictive Step 1b (in services/chat/message.ts) just upserted an
      // `active` agent_chat_sessions row, so the new chat now satisfies the
      // listAgentSessions INNER JOIN. Without this invalidate the user would
      // wait up to 10s for the polling refetch. See M plan Step 3 in
      // first-tree-context:agent-hub/messaging.md.
      queryClient.invalidateQueries({ queryKey: agentSessionsQueryKey(agentId) });
      // Persist the own-send advance to chat-A's read-state row
      // both in the React Query cache and in IndexedDB, keyed by
      // the `chatId` captured in this closure at send time. The
      // direct write makes the snapshot durable even if the user
      // switches chats before the tracker's debounce window
      // settles. The just-sent message is also the chat tip — so
      // `latestKnownMessageId = saved.id` is both the visual anchor
      // and the freshness marker.
      // While the pair filter hides messages, the own send is NOT the
      // chat tip the user has seen — a hidden arrival may sit between the
      // watermark and this send, and advancing past it would swallow its
      // unread state durably. The pill/divider skip own messages, so no
      // advance is needed for the no-own-pill behavior.
      if (!readWatermarkFrozenRef.current) {
        const ownSendReadState: ReadState = {
          chatId,
          bottomVisibleMessageId: saved.id,
          latestKnownMessageId: saved.id,
          updatedAt: Date.now(),
        };
        queryClient.setQueryData<ReadState>(["chat-read-state", chatId], ownSendReadState);
        void setReadState(chatId, saved.id, saved.id);
        // Pre-advance the in-memory high water to the new message id
        // BEFORE initiating the smooth scroll. By the time the new
        // message commits to `mergedMessages`, `sessionHighestIdx`
        // already resolves to the new last index → `pillCount = 0` →
        // pill never flashes for the user's own send.
        setPendingHighWaterAdvance({ chatId, messageId: saved.id });
      }
      // When the user sends a message, scroll all the way to the
      // bottom so they see their own send. ResizeObserver-debounced
      // (non-immediate) variant so the scroll lands after the
      // newly-arrived message has been rendered. Without this,
      // M2's once-per-chat-visit gate would suppress any scroll
      // and the user's just-sent message would arrive off-screen.
      scrollToBottom("smooth");
    },
    // Server-side `enforceGroupMention` + unresolved-token guard 400s
    // (e.g. user typed `@<outsider>` who's not in the chat) surface here.
    // Client no longer pre-flights — unresolved `@<token>` is treated as
    // plain text locally; the round-trip is the user's notification.
    onError: (err, _content, ctx) => {
      setUploadError(err instanceof Error ? err.message : "Failed to send message");
      if (ctx?.tempId) removeOptimisticMessages(new Set([ctx.tempId]));
      // Put the rejected text back so the user can edit and retry without
      // re-typing — but only if the user hasn't already started typing
      // something new during the in-flight window. Setting `previousDraft`
      // unconditionally would overwrite the new keystrokes (PR review
      // observation #1). Functional setState reads the latest draft inside
      // React's commit so we don't race the textarea's controlled value.
      if (
        ctx?.previousDraft &&
        !parkFailedDraftIfSwitched(ctx.sendUserId, ctx.sendChatId, chatIdRef.current, ctx.previousDraft)
      ) {
        setDraft((current) => (current === "" ? ctx.previousDraft : current));
      }
      // Restore the transient Team provenance this send actually used —
      // the optimistic clear dropped it via the invalidation effect, and
      // without it the unchanged retry would degrade to a bare local slash.
      // Same guards as the draft rollback: only into the chat the send left
      // from, only while the composer is still empty (no replacement text),
      // and never over a newer menu selection made during the window.
      if (
        ctx?.retryProvenance &&
        chatIdRef.current === ctx.sendChatId &&
        draftRef.current === "" &&
        slashTeamSelectionRef.current === null
      ) {
        slashTeamSelectionRef.current = ctx.retryProvenance;
      }
    },
    // Resync against the server in the background so any fan-out side-effects
    // (e.g. server-rewritten content, mention resolution) eventually overwrite
    // our optimistic snapshot.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: messagesQueryKey });
    },
  });
  const sendChatMutation = sendMut.mutate;
  const orientationContinueInFlightRef = useRef({ chatId, pending: false });

  const continueOnboardingOrientation = useCallback(
    (bootstrap: MessageWithDelivery) => {
      if (orientationContinueInFlightRef.current.chatId !== chatId) {
        orientationContinueInFlightRef.current = { chatId, pending: false };
      }
      if (bootstrap.senderId !== myAgentId || orientationContinueInFlightRef.current.pending) return;
      const mentions = readMentions(bootstrap.metadata).filter((id) => id !== myAgentId);
      if (mentions.length === 0) {
        setUploadError("This introduction can no longer reach its agent. Send a message from the composer instead.");
        return;
      }
      orientationContinueInFlightRef.current = { chatId, pending: true };
      sendChatMutation(
        {
          content: ONBOARDING_ORIENTATION_CONTINUE_MESSAGE,
          mentions,
          preserveDraft: true,
        },
        {
          onError: () => {
            // A failed send did not consume the handoff, so let the member
            // retry either action after the shared mutation error is shown.
            if (orientationContinueInFlightRef.current.chatId === chatId) {
              orientationContinueInFlightRef.current.pending = false;
            }
          },
        },
      );
    },
    [chatId, myAgentId, sendChatMutation],
  );

  const handleSend = async () => {
    if (isLandingCampaignTrialChatLocked(chatDetail?.metadata)) return;
    // A request can arrive while the old composer still owns keyboard focus.
    // Fail closed at the mutation boundary as well as replacing that composer
    // in the render tree below, so a queued Enter/click cannot bypass takeover.
    if (askOverlayActive) return;
    // An unverified open-requests source fails closed on every route
    // (`openRequestsUnverified`): the chat's open-request state is unknown,
    // so no ordinary send may reach the mutation.
    if (openRequestsUnverified) return;
    // Self-only roster: ChatView stays mounted for history/Participants, but
    // there is no addressable peer — never POST a recipientless message (and
    // never treat the viewer's agentId mount anchor as the recipient).
    if (selfOnlyRoster) return;
    const text = draft.trim();
    // Images ride `content` as ImageRefContent (unchanged); documents/files ride
    // `metadata.attachments[]` as generic AttachmentRefs. A mixed send carries
    // both on one message.
    const images = pendingAttachments.filter((a) => a.kind === "image");
    const docs = pendingAttachments.filter((a) => a.kind !== "image");
    if (uploading) return;

    // Answering a blocking question is owned by the AskTakeover overlay (it
    // covers the composer while a question blocks me), so the composer's send
    // path no longer resolves requests — it is reached only when nothing blocks.

    if (!text && images.length === 0 && docs.length === 0) return;

    // No client-side unresolved-`@`-token pre-flight: a `@<token>` that
    // doesn't resolve to a chat member is treated as plain text, matching
    // Slack/Discord. This avoids false positives like npm scoped
    // package names (`@scope/pkg`) or quoted handles in the body. The
    // `enforceGroupMention` constraint (group chat must address at least
    // one member) is reflected via `requiresMention` + `draftMentions`
    // gating the send button below — `extractMentions` resolves only
    // against in-chat membership, so an `@<outsider>` simply contributes
    // nothing and the button stays disabled, prompting the user to use
    // the `[+]` button or the autocomplete picker.

    // Group-chat send guard: a multi-speaker chat has no no-recipient send path
    // — every message must @mention at least one member. This is the send path
    // for both Enter and clicking the dimmed-but-clickable send button (kept
    // clickable precisely so a click here isn't a silent no-op). Applies to
    // image-only sends too: the server's mention check runs per message
    // regardless of format, so an un-addressed image would 400 just like
    // un-addressed text. `flashMentionTip` pops the tip bubble above the send
    // button for both text and image attempts. A live dock lifts the gate —
    // `routedMentions` below defaults to the asker.
    if (sendBlockedByMentionGate) {
      flashMentionTip();
      return;
    }

    // Routing mentions for this send. While a dock is live, its asker is the
    // default recipient when no explicit @mention resolved — a typed/edited
    // reply is "for the asker to judge" (exactly what the dock's helper line
    // promises), and it then threads under the question via
    // `findThreadableRequestId` below. Explicit @mentions always win.
    const routedMentions =
      effectiveSendMentions.length === 0 && dockRequest ? [dockRequest.senderId] : effectiveSendMentions;

    // Team Skill slash precondition: a command picked from the Team menu is
    // only sent while the SAME effective Team row still exists at the SAME
    // version — otherwise the base literal would resolve to a same-named
    // LOCAL Skill on the recipient's machine. The server re-checks the
    // version inside the message transaction and persists a server-owned
    // `teamSkillInvocation` marker (this fresh check only gives the early,
    // draft-preserving UX). Hand-typed runtime/local commands are NOT
    // checked here: only a server-owned marker represents Team intent, so
    // an unmarked strict slash keeps its local/runtime semantics — and
    // never pays a full Resources download (an old/unknown client whose
    // menu gate is closed can still send local commands).
    let skillPrecondition: {
      recipientAgentId: string;
      expectedConfigVersion: number;
      resourceId: string;
      requestedSlug: string;
    } | null = null;
    // Failure custody for the retry: the transient Team provenance this
    // send actually used. The optimistic clear empties the draft, which the
    // invalidation effect reads as "user edited away" and drops the ref —
    // so the rollback must restore it (under the same guards as the draft)
    // or the unchanged retry would degrade to a bare local slash.
    let retryProvenance: { agentId: string; resourceId: string; name: string; version: number } | null = null;
    const strictCommand = strictCommandName(text);
    if (strictCommand) {
      const provenance = slashTeamSelectionRef.current;
      const provenanceMatches =
        provenance !== null &&
        strictCommand.toLowerCase() === provenance.name.toLowerCase() &&
        routedMentions.length === 1 &&
        routedMentions[0] === provenance.agentId;
      if (provenance !== null && !provenanceMatches) slashTeamSelectionRef.current = null;

      // A strict-slash draft RESTORED from browser storage has no
      // provenance: it may have been a Team menu pick whose Team row is
      // long gone. Never send it as-is — require a fresh menu pick so the
      // command is re-proven (Team picks re-record provenance; runtime
      // picks send as ordinary local commands). Hand-typed text clears the
      // restored marker on the first edit, so only untouched restored
      // drafts hit this guard.
      if (!provenanceMatches && restoredSlashDraftRef.current !== null && restoredSlashDraftRef.current === draft) {
        setUploadError(
          "That slash command was restored from a saved draft — re-open the / menu and pick it again before sending.",
        );
        return;
      }

      if (provenanceMatches && provenance) {
        retryProvenance = { ...provenance };
        let freshResources: Awaited<ReturnType<typeof getAgentResources>>;
        try {
          freshResources = await getAgentResources(provenance.agentId);
        } catch {
          setUploadError("Could not verify the Team Skill command before sending — try again.");
          return;
        }
        const rowStillLive = freshResources.effective.skills.some(
          (row) => row.mode === "enabled" && row.resourceId === provenance.resourceId,
        );
        if (!rowStillLive || freshResources.version !== provenance.version) {
          setUploadError("That Team Skill changed after it was chosen — re-open the / menu and pick it again.");
          return;
        }
        skillPrecondition = {
          recipientAgentId: provenance.agentId,
          expectedConfigVersion: provenance.version,
          resourceId: provenance.resourceId,
          requestedSlug: provenance.name,
        };
      }
    }

    // "Chat about this": a plain reply that addresses the agent which asked an
    // open question directed at me (explicit @mention, or the dock-asker
    // fallback above) threads under that question (`inReplyTo`) so the
    // back-and-forth stays scoped to it. Computed BEFORE the image branch —
    // a captioned image answering a docked question must thread exactly like
    // a text reply. This does NOT resolve the question — `inReplyTo` is pure
    // threading; resolution needs an explicit `metadata.resolves`, written only
    // by the target human's answer in the AskTakeover (an agent cannot resolve).
    const threadedRequestId = findThreadableRequestId(mergedMessages, myAgentId, routedMentions) ?? undefined;

    if (images.length > 0 || docs.length > 0) {
      setUploading(true);
      setUploadError(null);
      // Carry the routing mentions onto the file message so the server's
      // explicit-recipient enforcement check accepts file-format sends.
      // `routedMentions` already includes the 1:1 peer (per the explicit-only
      // contract) or the dock-asker fallback, so the file path works in DM,
      // group, and docked-question chats — without this every file POST would
      // 400.
      const mentionMeta = routedMentions.length > 0 ? { mentions: routedMentions } : undefined;
      // Snapshot draft + clear inputs up front so the composer feels instant.
      // Optimistic rows render into the cache below; rollback restores both
      // the textarea draft and any not-yet-acked optimistic tempIds on error.
      const previousDraft = draft;
      // Snapshot the staged files BEFORE clearing: clearAttachments revokes
      // the image previews, so a failure rollback must re-stage from these
      // seeds (fresh ids + fresh preview URLs), never reuse the old objects.
      const previousAttachments = pendingAttachments.map(({ file, kind }) => ({ file, kind }));
      const sendChatId = chatId;
      const sendUserId = user?.id ?? null;
      setDraft("");
      clearAttachments();
      await queryClient.cancelQueries({ queryKey: messagesQueryKey });
      const pendingTempIds = new Set<string>();
      try {
        // Track the latest server-returned message id so we can pre-advance
        // the high water in one shot after the send lands. See
        // `pendingHighWaterAdvance` for rationale.
        let lastSentMessageId: string | null = null;

        // Upload every image's bytes to the org attachment store first, then
        // build the ref-only batch body. The batched POST below sends caption
        // + all refs as a single `format: "file"` message, collapsing what
        // used to be N image messages + 1 trailing text message into one
        // bubble. Bytes never ride the message body any more.
        const optimisticRefs: ImageRefContent[] = [];
        for (const img of images) {
          const uploaded = await uploadAttachment(img.file);
          // Warm the per-browser cache so the sending tab renders its own
          // message instantly without re-downloading the bytes it just
          // uploaded. A failed cache write is non-fatal — the render path
          // falls back to fetching from the server.
          try {
            const data = await readFileAsBase64(img.file);
            await putImage({ imageId: uploaded.id, base64: data, mimeType: img.file.type });
          } catch {
            // Cache warm is best-effort; ignore IndexedDB quota / availability
            // failures and let the render path fetch from the server.
          }
          optimisticRefs.push({
            imageId: uploaded.id,
            mimeType: img.file.type,
            filename: img.file.name,
            size: img.file.size,
          });
        }

        // Upload documents/files → generic AttachmentRefs carried in
        // metadata.attachments. MIME is derived once (uploadMimeFor) so the
        // declared ref matches what the server stored, even when the browser
        // left File.type empty (.md / .csv / source files).
        const docRefs: AttachmentRef[] = [];
        for (const doc of docs) {
          const uploaded = await uploadAttachment(doc.file);
          docRefs.push({
            attachmentId: uploaded.id,
            kind: doc.kind,
            mimeType: uploadMimeFor(doc.file),
            filename: doc.file.name,
            size: doc.file.size,
          });
        }
        const fileMetadata =
          mentionMeta || docRefs.length > 0
            ? { ...(mentionMeta ?? {}), ...(docRefs.length > 0 ? { attachments: docRefs } : {}) }
            : undefined;

        let tempId: string | null = null;
        let saved: Awaited<ReturnType<typeof sendChatMessage>>;
        if (images.length > 0) {
          // Image (or mixed image + document) message: images ride `content`,
          // any documents fold into `metadata.attachments`.
          if (myAgentId) {
            const optimisticContent: ImageBatchRefContent = {
              ...(text ? { caption: text } : {}),
              attachments: optimisticRefs,
            };
            const optimistic: MessageWithDelivery = {
              id: `optimistic-${crypto.randomUUID()}`,
              chatId,
              senderId: myAgentId,
              senderKind: "member",
              senderProvider: null,
              format: "file",
              content: optimisticContent,
              metadata: fileMetadata ?? {},
              // Mirror the POST below: a captioned file answering a docked
              // question threads under it, optimistically too.
              inReplyTo: threadedRequestId ?? null,
              source: "web",
              createdAt: new Date().toISOString(),
              deliveryStatus: "pending",
            };
            tempId = optimistic.id;
            pendingTempIds.add(tempId);
            // Pre-advance the watermark before the batched POST resolves so
            // the pill never counts the optimistic file batch as new
            // (parallel to sendMut.onMutate's pre-advance for text).
            insertOwnOptimisticMessage(optimistic);
          }
          saved = await sendFileMessageBatch(
            chatId,
            { ...(text ? { caption: text } : {}), attachments: optimisticRefs },
            fileMetadata,
            {
              ...(threadedRequestId ? { inReplyTo: threadedRequestId } : {}),
              ...(skillPrecondition ? { skillPrecondition } : {}),
            },
          );
        } else {
          // Document-only message: a plain text send carrying the document
          // refs in metadata.attachments.
          const optimistic = buildOptimisticTextMessage(text, {
            mentions: routedMentions,
            inReplyTo: threadedRequestId,
            attachments: docRefs,
          });
          if (optimistic) {
            tempId = optimistic.id;
            pendingTempIds.add(tempId);
            insertOwnOptimisticMessage(optimistic);
          }
          saved = await sendChatMessage(chatId, text, routedMentions, {
            ...(threadedRequestId ? { inReplyTo: threadedRequestId } : {}),
            attachments: docRefs,
            skillPrecondition: skillPrecondition ?? undefined,
          });
        }
        if (tempId) {
          replaceOptimisticMessage(tempId, saved);
          pendingTempIds.delete(tempId);
        }
        lastSentMessageId = saved.id;
        for (const img of images) {
          if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
        }
        // Mirror sendMut.onSettled: predictive session-activation only shows
        // up in the sidebar after we invalidate, otherwise the file-send path
        // for the first message in a new chat waits for 10s polling.
        queryClient.invalidateQueries({ queryKey: messagesQueryKey });
        queryClient.invalidateQueries({ queryKey: agentSessionsQueryKey(agentId) });
        // Pre-advance the high water before the smooth scroll for
        // the same reason as in sendMut.onSuccess — pill never
        // flashes for the user's own send. Also persist directly to
        // queryClient cache + IDB so the chat-switch-mid-send case
        // is durable (see sendMut.onSuccess for rationale; the
        // narrowed-projection freeze applies identically here).
        if (lastSentMessageId && !readWatermarkFrozenRef.current) {
          const ownSendReadState: ReadState = {
            chatId,
            bottomVisibleMessageId: lastSentMessageId,
            latestKnownMessageId: lastSentMessageId,
            updatedAt: Date.now(),
          };
          queryClient.setQueryData<ReadState>(["chat-read-state", chatId], ownSendReadState);
          void setReadState(chatId, lastSentMessageId, lastSentMessageId);
          setPendingHighWaterAdvance({ chatId, messageId: lastSentMessageId });
        }
        // Same scroll-on-send as sendMut.onSuccess — the file-send
        // path goes through a different code branch so we have to
        // repeat the call here.
        scrollToBottom("smooth");
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : "Failed to send image");
        // Roll back unacknowledged optimistic rows + restore the draft so the
        // user can retry. Already-acked rows have been swapped to real ids by
        // replaceOptimisticMessage and are no longer in pendingTempIds.
        removeOptimisticMessages(pendingTempIds);
        // Only restore the pre-send draft if the user hasn't already started
        // typing something new during the upload window (PR review
        // observation #1).
        if (previousDraft && !parkFailedDraftIfSwitched(sendUserId, sendChatId, chatIdRef.current, previousDraft)) {
          setDraft((current) => (current === "" ? previousDraft : current));
        }
        // Restore the staged files too — but only into the SAME chat the
        // send left from. restoreAttachments is itself a no-op when the
        // user already staged replacements during the in-flight window.
        if (previousAttachments.length > 0 && chatIdRef.current === sendChatId) {
          restoreAttachments(previousAttachments);
        }
        // Restore the transient Team provenance alongside the caption —
        // without it the unchanged retry would degrade to a bare local
        // slash. Same guards as the draft/attachment rollback: same chat,
        // empty composer (no replacement text), and never over a newer
        // menu selection made during the window.
        if (
          retryProvenance &&
          chatIdRef.current === sendChatId &&
          draftRef.current === "" &&
          slashTeamSelectionRef.current === null
        ) {
          slashTeamSelectionRef.current = retryProvenance;
        }
      } finally {
        setUploading(false);
      }
      return;
    }

    sendMut.mutate({
      content: text,
      mentions: routedMentions,
      inReplyTo: threadedRequestId,
      skillPrecondition: skillPrecondition ?? undefined,
      retryProvenance,
    });
  };

  // Resolve the blocking ask with the answer composed in the AskTakeover card.
  // Routed here (not through the composer's `sendMut`) because the card owns its
  // own text + @mentions + staged attachments, and an image answer must go out
  // as a `format="file"` message carrying `metadata.resolves` (the server's
  // resolve gate is format-agnostic — it authorizes off sender == target).
  //
  // Deliberately NON-optimistic: the card stays mounted until the server's
  // resolving reply lands (via the messages invalidate -> refetch -> request
  // reads as resolved -> overlay unmounts). So a send failure neither unmounts
  // the card nor drops the typed answer / staged images — the user just sees
  // the error and retries. On success `askBusy` stays true so the card is inert
  // during the refetch window (no double-submit) and clears when it unmounts.
  const submitAskAnswer = async (
    request: { id: string; senderId: string },
    answer: AskAnswer,
    resolutionKind: RequestResolution["kind"] = "answered",
  ) => {
    if (askBusy) return;
    setAskError(null);
    setAskBusy(true);
    try {
      await sendAskAnswer({ chatId, request, answer, resolutionKind });
      clearAskTakeoverDraft(request.id);
      queryClient.invalidateQueries({ queryKey: messagesQueryKey });
      queryClient.invalidateQueries({ queryKey: ["chat-open-requests", chatId] });
      queryClient.invalidateQueries({ queryKey: ["request-thread", chatId, request.id] });
      queryClient.invalidateQueries({ queryKey: ["need-you"] });
      queryClient.invalidateQueries({ queryKey: ["me", "chats"] });
      queryClient.invalidateQueries({ queryKey: agentSessionsQueryKey(agentId) });
      // Answering ends the transient "show earlier chat" view: the original
      // complaint behind this feature was a chat that still looked filtered
      // after the question was resolved, so the resolution itself restores
      // the full timeline. The stored (explicitly chosen) filter is not
      // touched — only the navigation-applied params clear.
      //
      // Every read below is LIVE, never the snapshot captured when the send
      // started: the rail stays usable while a resolve is in flight, and a
      // manual chat switch both changes the chat and deletes `nq` — a stale
      // continuation must neither hijack that navigation nor resurrect the
      // session. Three layers: bail when the committed chat moved on, decide
      // from the committed params, and re-validate inside the functional
      // updater (the final word at write time).
      if (chatIdRef.current !== chatId) return;
      // Need-you queue session (`?nq=1`, set by the Need you entry): each
      // resolution advances to the NEXT chat holding an open question. A
      // next question in THIS chat needs no navigation — the FIFO takeover
      // advances in place, and the session flag survives for the question
      // after it. An empty queue (or an unavailable one — never strand a
      // stale flag) ends the session.
      let queueDecision: { kind: "advance"; chatId: string } | { kind: "end" } | null = null;
      if (latestSearchParamsRef.current.get("nq") === "1") {
        if (organizationId === null) {
          queueDecision = { kind: "end" };
        } else {
          removeResolvedNeedYouRequest(queryClient, organizationId, request.id);
          try {
            const queue = await queryClient.fetchQuery(needYouQueryOptions(organizationId));
            const nextItem = queue.items.find((item) => item.request.id !== request.id) ?? null;
            if (!nextItem) queueDecision = { kind: "end" };
            else if (nextItem.chat.id !== chatId) queueDecision = { kind: "advance", chatId: nextItem.chat.id };
          } catch {
            queueDecision = { kind: "end" };
          }
        }
      }
      if (chatIdRef.current !== chatId) return;
      // Build the write from the LIVE committed params, re-read AFTER the
      // queue await. The functional setSearchParams form is deliberately not
      // used here: in the pinned react-router, that setter closes over the
      // params of the render that created it and hands the updater a copy of
      // that snapshot — so it cannot see a same-chat exit that only deleted
      // `nq` while the queue fetch was pending. `latestSearchParamsRef` is
      // commit-synced (layout effect), which makes it the live authority.
      const live = latestSearchParamsRef.current;
      if ((live.get("c") ?? chatId) !== chatId) return;
      const sessionStillLive = live.get("nq") === "1";
      const advancing = sessionStillLive && queueDecision?.kind === "advance";
      const next = new URLSearchParams(live);
      next.delete("focus");
      next.delete("focusMsg");
      if (queueDecision && sessionStillLive) {
        if (queueDecision.kind === "end") {
          next.delete("nq");
        } else {
          next.set("c", queueDecision.chatId);
          next.delete("showAsk");
        }
      }
      if (next.toString() !== live.toString()) {
        // Advancing is a navigation (push — Back walks the queue hops);
        // param cleanup in place is not (replace).
        setSearchParams(next, { replace: !advancing });
      }
      if (!advancing) scrollToBottom("smooth");
      // Leave `askBusy` true: the overlay disables itself until the resolved
      // request unmounts it, so a slow refetch can't invite a second submit.
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "Failed to send your answer");
      setAskBusy(false);
    }
  };

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renaming) renameInputRef.current?.focus();
  }, [renaming]);
  const renameMut = useMutation({
    mutationFn: (topic: string | null) => renameChat(chatId, topic),
    onSuccess: (updatedChat) => {
      // The write has succeeded, so project the persisted title into the hot
      // detail + list caches synchronously. The trailing invalidations reconcile
      // the full server projection without leaving the rail on the old title.
      applyPersistedChatRename(queryClient, updatedChat);
      setRenaming(false);
      queryClient.invalidateQueries({ queryKey: ["me", "chats"] });
      queryClient.invalidateQueries({ queryKey: ["chat-detail", chatId] });
      queryClient.invalidateQueries({ queryKey: ["agent-sessions", agentId] });
      queryClient.invalidateQueries({ queryKey: ["session", agentId, chatId] });
    },
    onError: (error) => {
      addToast({
        title: "Couldn't rename chat",
        description: error instanceof Error ? error.message : "The title wasn't saved. Try again.",
      });
    },
  });
  const commitRename = () => {
    const trimmed = renameDraft.trim();
    renameMut.mutate(trimmed.length > 0 ? trimmed : null);
  };

  // Deleted chats have no row in the conversation list — this banner is the
  // sole recovery entry point.
  const restoreMut = useMutation({
    mutationFn: () => patchChatEngagement(chatId, CHAT_ENGAGEMENT_STATUSES.ACTIVE),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["need-you"] });
      queryClient.invalidateQueries({ queryKey: ["me", "chats"] });
      queryClient.invalidateQueries({ queryKey: ["chat-detail", chatId] });
    },
  });

  /**
   * Timeline composition: messages (real chat rows, including the forwarded
   * final result) are always visible; transient events go through the
   * turn-grouping filter so completed turns collapse to just their result
   * message. See `filterEventsForTimeline` for the full rules.
   *
   * Second pass collapses an agent's adjacent `assistant_text` + `tool_call` +
   * `thinking` rows into a single `workgroup` entry — these become the inline
   * WorkingTurn (latest narration as the body, tool/thinking as a
   * de-emphasized process lane). A real message, an error, or an agent switch
   * flushes the current bucket, so each card stays single-agent and a turn's
   * result message lands as its own row.
   */
  // Merge cached + server messages, dedup by id (server wins so updated
  // delivery status / metadata overrides any older cached copy), and
  // sort by createdAt. This is the union the timeline renders from.
  // `?focus=<agentId>` — a TRANSIENT pair-filter view applied by navigation
  // (the ask review's "Show earlier chat"). URL-only, never persisted;
  // re-opening the chat through any ordinary route drops the param, so the
  // next visit shows all messages again. Declared before the merge below
  // because the handoff also DEEPENS the loaded window.
  const focusParam = searchParams.get("focus");
  const focusAgentId = focusParam && focusParam !== myAgentId ? focusParam : null;
  // The request the focus handoff was opened for (`?focusMsg=`). Used only to
  // report honestly when that request is older than the loaded history —
  // the retired inline preview had the same bounded window and said so.
  const focusMessageId = searchParams.get("focusMsg");
  // Supplemental window for the focus handoff: the ordinary timeline loads
  // only the latest 50 messages, but Need you reviews the OLDEST open
  // request, whose surrounding conversation may have scrolled past that
  // window. Match the retired inline preview's reach (the API's 100-row cap)
  // so the handoff never shows LESS context than the preview it replaced.
  const focusWindowQuery = useQuery({
    queryKey: ["chat-messages-focus", chatId],
    queryFn: () => listChatMessages(chatId, { limit: 100 }),
    enabled: focusAgentId !== null,
    staleTime: 30_000,
  });
  const { data: focusWindowData } = focusWindowQuery;

  const mergedMessages = useMemo<MessageWithDelivery[]>(() => {
    const fromCache = cachedMessages ?? [];
    const fromFocusWindow = focusWindowData?.items ?? [];
    const fromServer = messagesData?.items ?? [];
    const byId = new Map<string, MessageWithDelivery>();
    for (const m of fromCache) byId.set(m.id, m);
    for (const m of fromFocusWindow) byId.set(m.id, m);
    for (const m of fromServer) byId.set(m.id, m);
    const sorted = Array.from(byId.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return sorted;
  }, [cachedMessages, focusWindowData, messagesData]);

  const gapAfterMessageId = useMemo<string | null>(
    () => findGapAfterMessageId(cachedMessages ?? [], messagesData?.items ?? []),
    [cachedMessages, messagesData],
  );

  // ── Timeline message filter: "show only my conversation with agent X".
  // Two sources, one effect: the transient `?focus=` view above, and the
  // stored per-user/per-chat choice from the header filter control — an
  // explicit user preference that survives reloads (localStorage). The
  // transient view wins while present; an explicit selection clears it.
  // Filtering affects DISPLAY only: blocking-request derivation, open-request
  // gating, and the ask takeover all keep reading the unfiltered sets, so a
  // question from a filtered-out agent still blocks and stays answerable.
  // Offering only agents the viewer actually exchanged messages with keeps the
  // option list meaningful; humans are excluded — the filter is about "the
  // agent I am talking to", and the viewer is the human side of the pair.
  const humanParticipantIds = useMemo(
    () => new Set((chatDetail?.participants ?? []).filter((p) => p.type === "human").map((p) => p.agentId)),
    [chatDetail?.participants],
  );
  // The exact condition under which filtering on `agentId` keeps EVERY
  // loaded message (the "no third party" shortcut): the chat's current
  // speakers are exactly {viewer, agentId} AND the loaded window carries no
  // third-party trace. One predicate, two consumers — the projection uses it
  // to decide the direct-vs-group rule, and the control suppression below
  // uses it to decide whether the filter would be a no-op. Sharing it is
  // what keeps them consistent: membership alone says nothing about a
  // departed speaker's history (see `historyContainsThirdParty`).
  const pairFilterKeepsEverything = useCallback(
    (agentId: string, windowMessages: readonly MessageWithDelivery[]) => {
      if (!myAgentId) return false;
      const speakerIds = (chatDetail?.participants ?? []).map((p) => p.agentId);
      return (
        speakerIds.length === 2 &&
        speakerIds.includes(myAgentId) &&
        speakerIds.includes(agentId) &&
        !historyContainsThirdParty({ messages: windowMessages, humanAgentId: myAgentId, otherAgentId: agentId })
      );
    },
    [chatDetail?.participants, myAgentId],
  );
  const filterCandidateIds = useMemo(() => {
    if (!myAgentId) return [];
    const candidates = listConversedAgentIds({ messages: mergedMessages, humanAgentId: myAgentId }).filter(
      (id) => !humanParticipantIds.has(id),
    );
    // Offering a filter that would keep everything is a dead control, so the
    // sole-peer candidate is suppressed ONLY when the projection would be a
    // genuine no-op under the shared predicate. A departed third party in
    // history (even one who never addressed the viewer) keeps the control:
    // filtering on the current peer then meaningfully hides that side
    // conversation.
    const sole = candidates.length === 1 ? candidates[0] : undefined;
    if (sole !== undefined && pairFilterKeepsEverything(sole, mergedMessages)) {
      return [];
    }
    return candidates;
  }, [mergedMessages, myAgentId, humanParticipantIds, pairFilterKeepsEverything]);
  // A stored choice only applies while it still names someone the viewer has
  // conversed with in the loaded window — a stale entry (agent left, history
  // rotated out) silently falls back to the full view instead of blanking the
  // timeline.
  const chosenFilterAgentId =
    storedFilterAgentId && filterCandidateIds.includes(storedFilterAgentId) ? storedFilterAgentId : null;
  const filterAgentId = focusAgentId ?? chosenFilterAgentId;
  const setMessageFilter = useCallback(
    (agentId: string | null) => {
      setStoredFilterAgentId(agentId);
      if (searchParams.has("focus") || searchParams.has("focusMsg")) {
        const next = new URLSearchParams(searchParams);
        next.delete("focus");
        next.delete("focusMsg");
        setSearchParams(next, { replace: true });
      }
    },
    [setStoredFilterAgentId, searchParams, setSearchParams],
  );

  // ── Blocking request: the OLDEST (FIFO) live open question directed at me.
  // It pins its questions + options directly above the composer, the timeline
  // hides every item after it, and the block lifts only once it resolves —
  // then the next-oldest unanswered question takes over. The timeline card for
  // this request suppresses its inline answer block so the answering surface
  // (dock options + composer) exists exactly once.
  //
  // Two decoupled answer channels, unified on send: option clicks set
  // `answerSelections` (kept here as state, NEVER written into the composer, so
  // a click only highlights the option and leaves typed text untouched), and
  // the composer holds free text only. Sending merges both into one canonical
  // reply that ALWAYS carries `metadata.resolves`: Submit uses `kind="answered"`
  // and Skip uses `kind="closed"`. There is no separate "leave it open for the
  // asker to judge" path on this surface.
  // Watchers never block — the read-only branch renders no composer.
  // `readRequestPayload` always yields an answer affordance (a well-formed
  // payload, or a free-text fallback for an absent / legacy / malformed one), so
  // `dockPayload` is non-null whenever `dockRequest` is set: every open request —
  // including ones written under the retired schema — stays answerable and its
  // red dot can be cleared.
  // Union the server's window-independent open requests with the loaded
  // timeline before deriving the block, so an open ask that scrolled past the
  // latest 50 messages still blocks. Dedup by id; the loaded message WINS over
  // the open-requests row (it may carry an optimistic resolving reply, or the
  // resolving reply itself, that lifts the block the instant the viewer answers).
  const blockingMessages = useMemo<MessageWithDelivery[]>(() => {
    const open = openRequestsData?.items ?? [];
    if (open.length === 0) return mergedMessages;
    const byId = new Map<string, MessageWithDelivery>();
    for (const r of open) byId.set(r.id, r);
    for (const m of mergedMessages) byId.set(m.id, m);
    return Array.from(byId.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [openRequestsData, mergedMessages]);
  const dockRequest = useMemo(
    () => (readOnly ? null : findBlockingRequest(blockingMessages, myAgentId)),
    [readOnly, blockingMessages, myAgentId],
  );
  const dockPayload = useMemo(() => (dockRequest ? readRequestPayload(dockRequest.metadata) : null), [dockRequest]);
  // `showAsk=false` is a viewer-local inspect mode: all currently loaded
  // messages (plus every open ask) remain readable and the composer becomes a
  // reopen affordance. It never changes request lifecycle or permits an
  // ordinary send while questions remain open.
  const askOverlayActive = dockRequest != null && dockPayload != null && !inspectAskMode;
  const dockRequestId = askOverlayActive ? dockRequest.id : undefined;
  const openRequestCount = Math.max(openRequestsData?.items.length ?? 0, dockRequest ? 1 : 0);
  // Mount-scoped confirmation for the open-requests source, keyed on TanStack
  // Query's own observer state — no wall-clock comparisons. In v5
  // `isFetchedAfterMount` stays false while the FIRST fetch of this observer
  // is in flight (including a background refetch riding a stale cached
  // success, and after the queryKey switches chats), and flips true once any
  // fetch completes; `status` lands on "error" for ANY failed fetch — even a
  // background refetch that keeps serving stale data. So a cached empty
  // success from an earlier visit can never pass as this mount's
  // confirmation. Deliberately not `isFetching`: the 5s poll must not
  // flicker an already-confirmed composer.
  //
  // The single-slot latch below preserves that confirmation for the REST of
  // this viewing: once this chat's snapshot has been confirmed, a later
  // transient 5s poll failure must not re-block the composer. Every viewing
  // confirms its own snapshot, so the latch resets on chat switch — in a
  // layout effect, so a stale latch from an earlier visit to this chat can
  // never paint the composer before the reset lands.
  const [openRequestsConfirmedChatId, setOpenRequestsConfirmedChatId] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed intentionally on chatId — the latch resets on every chat switch, not when the effect body changes.
  useLayoutEffect(() => {
    setOpenRequestsConfirmedChatId(null);
  }, [chatId]);
  useEffect(() => {
    if (openRequestsQuery.isFetchedAfterMount && openRequestsQuery.status === "success") {
      setOpenRequestsConfirmedChatId(chatId);
    }
  }, [chatId, openRequestsQuery.isFetchedAfterMount, openRequestsQuery.status]);
  const openRequestsMountConfirmed =
    openRequestsConfirmedChatId === chatId ||
    (openRequestsQuery.isFetchedAfterMount && openRequestsQuery.status === "success");
  const openRequestsMountFailed = !openRequestsMountConfirmed && openRequestsQuery.isError;
  // The ordinary composer must fail closed on BOTH the normal route and
  // `showAsk=false` inspect mode while the window-independent open-requests
  // source has not CONFIRMED this chat's open-request state in this mount.
  // Pending, background-refetching from a stale cache, and mount-scope
  // failure all derive the same empty count as "no open requests" — and a
  // request that scrolled past the latest-50 timeline is invisible to
  // `blockingMessages` until this query lands, so treating the empty
  // derivation as confirmed lets a fast send bypass a still-open request:
  // precisely the contract the blocking takeover exists to preserve. Only a
  // mount-scope successful fetch, or a blocking request found in the
  // already-loaded timeline (count > 0 above), lifts this gate. Watchers
  // (`readOnly`) never send, so they never gate.
  const openRequestsUnverified = !readOnly && openRequestCount === 0 && !openRequestsMountConfirmed;
  const askAgent = useAskAgent({
    chatId,
    requestId: dockRequest?.id ?? null,
    humanAgentId: myAgentId,
    askerAgentId: dockRequest?.senderId ?? null,
  });
  // "Show earlier chat" from the blocking ask: inspect mode + the transient
  // pair filter on the asker, so the takeover gives way to exactly the
  // conversation the question grew out of. URL-only — leaving the chat drops
  // both params (see the timeline-filter block above).
  const showEarlierChatFromAsk = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.set("showAsk", "false");
    if (dockRequest) {
      next.set("focus", dockRequest.senderId);
      next.set("focusMsg", dockRequest.id);
    }
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, dockRequest]);
  const reopenAskTakeover = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete("showAsk");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  // Reset the ask card's send state whenever the blocking question changes (a
  // resolved one unmounts the card; a different FIFO ask takes over): a stale
  // error or a stuck "Replying…" from the previous question must not bleed into
  // the next card.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed intentionally on the request id — the reset fires when the blocking ask changes, not on every render.
  useEffect(() => {
    setAskError(null);
    setAskBusy(false);
  }, [dockRequestId]);
  useEffect(() => {
    if (!dockRequestId || draft !== "@" || !autoPrimedDraftRef.current) return;
    // Real message data can arrive after an empty group composer already
    // focus-primed `@`; once the block appears, the asker is the default route.
    autoPrimedDraftRef.current = false;
    focusPrimedRef.current = false;
    setDraft("");
    setCursor(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || el.value !== "") return;
      el.setSelectionRange(0, 0);
    });
  }, [dockRequestId, draft, setDraft]);
  // Reset the per-question answer state when the block moves to a DIFFERENT
  // request (the current one resolved, or a newer one became the oldest live
  // question). Selections always reset; the free-text draft is dropped only on
  // a question→question handoff so an answer typed for one question doesn't
  // bleed into the next — never when the block first appears (prev=null) or
  // fully clears (next=null), where the send mutation's onMutate already owns
  // the draft.
  // Answer state lives in the AskTakeover overlay (remounted per request via
  // `key`), so chat-view no longer resets per-question selections here.

  const timelineSource = inspectAskMode ? blockingMessages : mergedMessages;
  // Display-only pair filter over the timeline source. Group-shaped chats use
  // the same pair-conversation membership rule as the retired earlier-chat
  // preview (sender in the pair AND addressing/replying to the other member),
  // so "my conversation with X" never leaks X's side conversations.
  //
  // The "no third party" shortcut (keep every pair-authored message, even
  // mention-less ones — a DM's plain exchange must not vanish under the
  // group addressing rule) requires BOTH:
  //   1. the chat's CURRENT speakers are exactly the selected pair — neither
  //      speaker count nor the retired `type="direct"` flag is sufficient
  //      (a departed agent can still be a filter target through loaded
  //      history or an old open request); and
  //   2. the loaded history itself shows no third-party trace — participant
  //      removal deletes the speaker row, so a chat that evolved
  //      {viewer, A, B} → {viewer, A} looks pair-only by membership while
  //      its history still holds messages to/from the departed B.
  // Either failing keeps the group addressing rule, at the accepted cost of
  // hiding mention-less pair messages in such chats. Legacy `direct` rows
  // pass both checks whenever the shortcut is actually safe, so they need
  // no separate branch.
  const timelineMessages = useMemo<MessageWithDelivery[]>(() => {
    if (!filterAgentId || !myAgentId) return timelineSource;
    const senderById = new Map(timelineSource.map((m) => [m.id, m.senderId]));
    const directChat = pairFilterKeepsEverything(filterAgentId, timelineSource);
    return timelineSource.filter((message) =>
      isPairConversationMessage({
        message,
        humanAgentId: myAgentId,
        otherAgentId: filterAgentId,
        directChat,
        senderById,
      }),
    );
  }, [timelineSource, filterAgentId, myAgentId, pairFilterKeepsEverything]);
  const hiddenByFilter = timelineSource.length - timelineMessages.length;
  // Own-send watermark gate (see the ref's declaration): assigned every
  // render, immediately after the narrowed projection is known.
  readWatermarkFrozenRef.current = filterAgentId !== null && hiddenByFilter > 0;
  // Honest reporting for the focus handoff: when the reviewed request is
  // older than even the deepened window (`focusMsg` absent from the loaded
  // HISTORY — `blockingMessages` would mask this by unioning the synthetic
  // open-request row), the conversation that led to the question is not
  // shown, and the banner must say so instead of presenting the recent
  // window as if it were complete. The retired inline preview reported the
  // same condition as "unavailable".
  //
  // The age inference is gated on the supplemental window having loaded
  // SUCCESSFULLY (`isSuccess`, never `isFetched` — that flips true on a
  // terminal error too, which would misreport a fetch failure as "the
  // question is old"). A failed window gets its own retryable error line
  // below instead, mirroring the retired preview's "could not be loaded"
  // state; without it the failure would be invisible whenever the request
  // happens to sit inside the ordinary latest-50 window.
  const focusContextMissing =
    focusAgentId !== null &&
    focusMessageId !== null &&
    focusWindowQuery.isSuccess &&
    !mergedMessages.some((m) => m.id === focusMessageId);
  const focusWindowFailed = focusAgentId !== null && focusWindowQuery.isError;
  const items: TimelineItem[] = useMemo(() => {
    // mergedMessages (IDB cache ∪ server) feeds the timeline, not the raw server
    // window — otherwise cached messages outside the "last 50" window would
    // vanish on chat re-open until the server fetch lands. When the staging
    // hide toggle is active, mergedMessages is already the filtered visible set
    // (see its useMemo), so the timeline, pill, divider, and read-tracker all
    // share one source.
    const out: TimelineItem[] = timelineMessages.map((m) => ({
      kind: "message" as const,
      at: m.createdAt,
      key: `m-${m.id}`,
      data: m,
    }));

    // A seq is monotonic only within one (agent, chat) session, so combine the
    // independently fetched feeds by agent before finding turn boundaries.
    // Dedup by event id protects a temporarily duplicated participant/query.
    const rawEventsByAgent = new Map<string, Map<string, SessionEventRow>>();
    const turnStartedAtByAgent = new Map<string, string>();
    for (const feed of eventFeedsData?.feeds ?? []) {
      if (feed.turnStartedAt) turnStartedAtByAgent.set(feed.agentId, feed.turnStartedAt);
      for (const event of feed.items) {
        const existing = rawEventsByAgent.get(event.agentId);
        if (existing) existing.set(event.id, event);
        else rawEventsByAgent.set(event.agentId, new Map([[event.id, event]]));
      }
    }

    for (const [eventAgentId, eventsById] of rawEventsByAgent) {
      // The pair view is messages-only. A `SessionEventRow` carries no
      // counterpart or triggering-message relationship, so even the selected
      // agent's workgroups/errors may belong to work another participant
      // asked for — un-attributable rows would silently break the
      // no-side-conversation guarantee, so they are all hidden while the
      // pair filter is active.
      if (filterAgentId) continue;
      const rawEvents = [...eventsById.values()];
      const visibleEvents = filterEventsForTimeline(rawEvents);
      let lastTurnEndSeq = -1;
      for (const event of rawEvents) {
        if (event.kind === "turn_end" && event.seq > lastTurnEndSeq) lastTurnEndSeq = event.seq;
      }

      const turnEvents: SessionEventRow[] = [];
      for (const event of visibleEvents) {
        if (event.kind === "tool_call" || event.kind === "thinking" || event.kind === "assistant_text") {
          turnEvents.push(event);
        } else {
          // Error rows stay standalone and visible across turns.
          out.push({ kind: "event", at: event.createdAt, key: `e-${event.id}`, data: event });
        }
      }
      turnEvents.sort((a, b) => a.seq - b.seq);
      const first = turnEvents[0];
      if (first) {
        out.push({
          kind: "workgroup",
          at: first.createdAt,
          key: `wg-${lastTurnEndSeq}-${eventAgentId}`,
          events: turnEvents,
          // Older servers omit the stable anchor; preserve compatibility by
          // falling back to the first event in the current response window.
          startedAt: turnStartedAtByAgent.get(eventAgentId) ?? first.createdAt,
        });
      }
    }

    out.sort((a, b) => a.at.localeCompare(b.at));
    return out;
  }, [timelineMessages, eventFeedsData, filterAgentId]);

  const itemCount = items.length;

  // Blocking truncation: while a question blocks me (the FIFO-oldest live
  // request directed at me), hide every timeline item AFTER that request's
  // card — the conversation does not continue until I answer. The block is
  // viewer-local (`dockRequestId` is undefined for watchers / non-targets and
  // in the read-only view), so everyone else keeps the full timeline. If the
  // blocking request isn't in the loaded window (cutoff === -1) we don't
  // truncate — there's nothing to anchor on, and the dock still pins the
  // answer surface.
  const visibleItems = useMemo<TimelineItem[]>(() => {
    if (!dockRequestId) return items;
    const cutoff = items.findIndex((it) => it.kind === "message" && it.data.id === dockRequestId);
    return cutoff === -1 ? items : items.slice(0, cutoff + 1);
  }, [items, dockRequestId]);
  const hiddenByBlock = itemCount - visibleItems.length;

  // M2: scroll-position snapshot — synchronous IndexedDB lookup of
  // where the user's viewport bottom was the last time they left
  // this chat. React Query's cache holds it after first read so a
  // chat re-open does not block on IDB.
  const { data: readState, isLoading: readStateLoading } = useQuery({
    queryKey: ["chat-read-state", chatId],
    queryFn: () => getReadState(chatId),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const storedBottomVisibleId = readState?.bottomVisibleMessageId ?? null;

  // The highest read anchor that is SAFE while the pair filter is active:
  // the message just before the OLDEST hidden one in the loaded order.
  // Everything older than every hidden message can be marked known without
  // swallowing anything, so a persistently-filtered chat still digests its
  // read pair messages instead of re-flagging them as new on every visit (a
  // plain freeze had exactly that noise). When the filter hides nothing, the
  // ceiling IS the true tip — full normal persistence, including a transient
  // exact-pair focus visit. `null` when even the first loaded message is
  // hidden (nothing is safe); `undefined` when no filter is active. The
  // persisted watermark never regresses: a ceiling below what the stored row
  // already carries yields the stored value (that message was in the DOM,
  // unfiltered, when it was persisted — so it is genuinely known).
  //
  // The bound applies to EVERY read/attention anchor, not just the durable
  // `latestKnownMessageId`: the tracker clamps the persisted scroll anchor
  // to it, and the live session-watermark advance below clamps to it too.
  // A filtered DOM bottom can sit chronologically AFTER an interleaved
  // hidden message (visible-A1, hidden-B2, visible-A3), and any anchor that
  // crosses B2 — restored scroll, session high-water, or durable watermark —
  // would eventually swallow B2's unread state.
  //
  // "Hidden" means NOT ACTUALLY RENDERED, so the visible set is taken from
  // `visibleItems` — the post-truncation render list — not from the filter
  // projection alone. Rendering stacks further cuts on top of the pair
  // filter (the blocking-question truncation hides everything after an
  // unanswered ask), and a message the user never saw must stay unknown no
  // matter WHICH layer hid it. The unfiltered DOM path gets this for free
  // (it reads rendered rows); the override must uphold the same invariant,
  // including for any truncation layer added later.
  const latestKnownCeiling = useMemo<string | null | undefined>(() => {
    if (!filterAgentId) return undefined;
    const renderedIds = new Set<string>();
    for (const item of visibleItems) {
      if (item.kind === "message") renderedIds.add(item.data.id);
    }
    let beforeOldestHidden: string | null = null;
    for (const m of mergedMessages) {
      if (!renderedIds.has(m.id)) break;
      beforeOldestHidden = m.id;
    }
    const stored = readState?.latestKnownMessageId ?? null;
    if (stored && stored !== beforeOldestHidden) {
      const storedIdx = mergedMessages.findIndex((m) => m.id === stored);
      const ceilingIdx = beforeOldestHidden ? mergedMessages.findIndex((m) => m.id === beforeOldestHidden) : -1;
      if (storedIdx > ceilingIdx) return stored;
    }
    return beforeOldestHidden;
  }, [filterAgentId, visibleItems, mergedMessages, readState?.latestKnownMessageId]);
  // ONE clamp for every session-scoped attention anchor — the live session
  // high-water advance and the divider-anchor advance both go through here
  // (the tracker's persisted pair applies the same bound internally via
  // `latestKnownOverride`). Centralizing it makes "is there a fourth
  // unclamped anchor?" a one-glance question in review: every consumer that
  // moves an anchor forward must call this first. Returns the id unchanged
  // when no filter is active, the ceiling when the id sits past it, and
  // `null` when no anchor is safe (callers must then not advance at all).
  const clampToCeiling = useCallback(
    (id: string): string | null => {
      if (latestKnownCeiling === undefined) return id;
      if (latestKnownCeiling === null) return null;
      if (id === latestKnownCeiling) return id;
      const idIdx = mergedMessages.findIndex((m) => m.id === id);
      const ceilingIdx = mergedMessages.findIndex((m) => m.id === latestKnownCeiling);
      if (idIdx < 0 || ceilingIdx < 0) return null;
      return idIdx > ceilingIdx ? latestKnownCeiling : id;
    },
    [latestKnownCeiling, mergedMessages],
  );
  // Ref mirror for long-lived observer callbacks (the divider's
  // IntersectionObserver deliberately avoids rebuilding per render).
  const clampToCeilingRef = useRef(clampToCeiling);
  clampToCeilingRef.current = clampToCeiling;

  // Resolve the stored bottom-visible id against the rendered set
  // so we can decide where to scroll on chat open. If the stored
  // id is gone (deleted message, or not in the current window),
  // we fall back to first-time-open semantics.
  const bottomVisibleResolution = useMemo<{ anchorId: string; index: number } | null>(() => {
    if (!storedBottomVisibleId || mergedMessages.length === 0) return null;
    const exact = mergedMessages.findIndex((m) => m.id === storedBottomVisibleId);
    if (exact >= 0) {
      const exactMsg = mergedMessages[exact];
      if (exactMsg) return { anchorId: exactMsg.id, index: exact };
    }
    return null;
  }, [storedBottomVisibleId, mergedMessages]);

  // Frozen-at-open snapshot of `readState.latestKnownMessageId` —
  // the chat tip the user left this chat at on the previous visit.
  // Drives BOTH the "New Messages" divider and the "↓ N new messages"
  // pill: the boundary between already-seen-before-leaving and
  // arrived-since-then.
  //
  // Why frozen: as the user scrolls, the in-session read tracker
  // writes fresh `latestKnownMessageId` values back into the IDB
  // row (and the React Query cache), advancing the LIVE
  // `readState.latestKnownMessageId` to the current DOM tip. If
  // either the divider or the pill read from that live value, the
  // anchor would slide forward during the visit — the divider
  // would not render and the pill would never reach a non-zero
  // count. Both must use this snapshot instead.
  //
  // History: PR 286 manual sign-off rev 8 — code-reviewer reproduced
  // "pill never shows on return-to-chat-with-injected-messages" and
  // root-caused it to the live readState read in the pill baseline.
  const [dividerAnchorMessageId, setDividerAnchorMessageId] = useState<string | null>(null);
  // Tracks which chatId we have already snapshotted the divider
  // anchor for. Without this guard, the snapshot would re-fire on
  // every tracker IDB write (each one updates the React Query
  // cache for the chat-read-state key) and the anchor would slide
  // forward — defeating the "frozen at open" intent.
  const dividerSnapshotChatIdRef = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: chatId is the trigger; setters are stable.
  useLayoutEffect(() => {
    setDividerAnchorMessageId(null);
    dividerSnapshotChatIdRef.current = null;
  }, [chatId]);
  // Snapshot once the read-state query for this chatId has resolved
  // (data is `undefined` while loading, `null` for no row, and a
  // `ReadState` otherwise). Skips when there is no prior IDB row —
  // first-time visits intentionally show no divider.
  useEffect(() => {
    if (dividerSnapshotChatIdRef.current === chatId) return;
    if (readState === undefined) return;
    dividerSnapshotChatIdRef.current = chatId;
    setDividerAnchorMessageId(readState?.latestKnownMessageId ?? null);
  }, [chatId, readState]);

  // Index of the snapshotted anchor in the current `mergedMessages`.
  // -1 when there is no anchor (first-time visit or while readState
  // is still loading) or when the anchor has aged out of the
  // server window. Used as the boundary for BOTH the divider
  // position and the pill's "new since last visit" baseline — the
  // canonical "everything up to here was already on screen when the
  // user last left" pointer.
  //
  // Index-based (not lex on message id) because `crypto.randomUUID()`
  // in `server/src/services/chat/message.ts:188` produces UUID v4, which
  // is NOT time-sortable. A v4 id for a brand-new message can lex
  // compare LESS than an older anchor's id and silently get
  // classified as "already seen". `mergedMessages` is already sorted
  // by `createdAt` ascending, so the index is the right ordering.
  const unreadAnchorIdx = useMemo<number>(() => {
    if (!dividerAnchorMessageId) return -1;
    return mergedMessages.findIndex((m) => m.id === dividerAnchorMessageId);
  }, [dividerAnchorMessageId, mergedMessages]);

  // Live bottom-visible observation during the current session. Driven by
  // useReadTracker's `onBottomVisibleChange` callback. Used as the signal
  // that advances the session high watermark below.
  //
  // Each observation carries the PROJECTION it was measured under (the
  // active `filterAgentId`, `null` for the full view). A bottom id from one
  // projection must never advance the watermark once the projection has
  // changed: clearing the filter releases the ceiling on the same render,
  // and the stale filtered bottom — chronologically after an interleaved
  // hidden message — would otherwise promote the high-water past it before
  // any real unfiltered viewport observation exists. The tracker only
  // re-publishes when the new DOM's bottom actually DIFFERS from the last
  // observed id, so an identical post-transition bottom stays un-trusted
  // until the user scrolls or the layout genuinely moves.
  const [liveBottomVisible, setLiveBottomVisible] = useState<{
    id: string | null;
    projection: string | null;
  }>({ id: null, projection: null });
  const liveBottomVisibleId = liveBottomVisible.id;
  // Render-assigned mirror so the tracker's publication callback (fired
  // from scroll/mutation listeners) tags observations with the projection
  // of the COMMITTED render they were measured against.
  const filterAgentIdRef = useRef<string | null>(null);
  filterAgentIdRef.current = filterAgentId;
  const publishBottomVisible = useCallback((id: string | null) => {
    setLiveBottomVisible({ id, projection: filterAgentIdRef.current });
  }, []);

  // Session high watermark — id of the latest message the user has
  // reached (had at viewport bottom) at any point during the
  // current chat session. Stored as a MESSAGE ID, not an index,
  // because indices into `mergedMessages` are not stable across
  // (a) polled window shifts (server may slide the visible window
  // forward as new messages arrive — old indices then point to
  // different messages) and (b) `scrollIntoView` boundary quirks.
  // An id is content-addressed and resolves to the correct row
  // regardless of how the underlying list moves.
  //
  // Monotonic forward semantics: we only set this to a new id if
  // that id is chronologically later than the current one (resolved
  // via `findIndex` at advance time). Scrolling back UP after
  // reaching a high water leaves the id unchanged.
  //
  // Combined with the frozen-at-open anchor index (`unreadAnchorIdx`,
  // derived from the snapshotted `dividerAnchorMessageId`), this is
  // the "everything up to here is known to the user" pointer that
  // drives the pill count.
  //
  // History: the previous implementation stored an integer
  // `sessionHighestRaw` and caused the pill-never-shows bug
  // liuchao-001 reported — when poll-driven window shift moved old
  // messages off the top, `sessionHighestRaw=49` ended up pointing
  // at a brand-new message the user had never seen, suppressing
  // the pill. PR 286 manual sign-off rev 7 (code-reviewer's repro).
  const [sessionHighestId, setSessionHighestId] = useState<string | null>(null);
  // Reset the in-session watermark (and the live bottom-visible
  // mirror) on every chat switch.
  //
  // useLayoutEffect (not useEffect): runs synchronously after DOM
  // commit but before paint, and the `setState`s here trigger a
  // synchronous re-render before paint as well. Without this, on
  // A → B with B warm-cached the first paint of B would briefly
  // render with A's stale `sessionHighestId`. If A's high water id
  // resolved to an in-range index in B's list, that paint would
  // show a false "↓ N new messages" pill for a fraction of a
  // second before useEffect cleared it. useLayoutEffect closes
  // the window — the user never sees the stale state.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chatId is the trigger; setters are stable.
  useLayoutEffect(() => {
    setSessionHighestId(null);
    setLiveBottomVisible({ id: null, projection: null });
    // Drop any pending own-send pre-advance from the previous
    // chat — the new chat's watermark should not inherit the
    // outgoing chat's last sent message.
    setPendingHighWaterAdvance(null);
  }, [chatId]);
  // Drain `pendingHighWaterAdvance` into `sessionHighestId`. Lives
  // here (not directly inside `sendMut.onSuccess` / the file-send
  // path) because `setSessionHighestId` is declared in this block —
  // a useEffect lets the setter signal flow forward without a
  // forward reference. The `chatId` check protects against the
  // race where a send's response arrives AFTER the user has
  // switched to a different chat.
  useEffect(() => {
    if (!pendingHighWaterAdvance) return;
    if (pendingHighWaterAdvance.chatId !== chatId) {
      setPendingHighWaterAdvance(null);
      return;
    }
    setSessionHighestId(pendingHighWaterAdvance.messageId);
    setPendingHighWaterAdvance(null);
  }, [pendingHighWaterAdvance, chatId]);
  // Advance the watermark id whenever the user's viewport bottom
  // reaches a message later than the previous high water.
  // Comparison goes through current `mergedMessages` so both ids
  // are resolved against the live ordering — invariant to window
  // shifts.
  //
  // Regression guard: if `sessionHighestId` is set but currently
  // unresolvable in `mergedMessages` (i.e., the id doesn't appear
  // in the rendered list yet), bail without advancing. This covers
  // two cases:
  //   1. Pre-advance: `sendMut.onSuccess` just set `sessionHighestId`
  //      to the brand-new server-returned id, but the cache
  //      invalidation+refetch hasn't landed yet, so the new msg
  //      isn't in `mergedMessages`. Without this guard the advance
  //      effect would observe the OLD last-visible id and overwrite
  //      the pre-advance, re-opening the own-send flash window.
  //   2. Window-shift drop-off: a previously valid high-water id
  //      that has fallen out of the polling window. In that case
  //      "the user has already seen everything older than the
  //      current window" is the conservative interpretation, but
  //      regressing to the new bottom-visible would be wrong — wait
  //      until the next forward advance instead.
  useEffect(() => {
    if (!liveBottomVisibleId) return;
    // Provenance gate: only an observation measured under the CURRENT
    // projection may advance the watermark. A projection transition (filter
    // applied, cleared, or retargeted) releases/changes the ceiling on the
    // same render while the last observation still describes the OLD DOM —
    // trusting it would promote the high-water past messages the old
    // projection hid. A successor observation arrives only when the new
    // DOM's bottom genuinely differs (scroll or layout movement).
    if (liveBottomVisible.projection !== filterAgentId) return;
    // While the pair filter hides messages, the DOM bottom is a FILTERED
    // anchor that can sit chronologically after a hidden arrival (an own
    // send, or the pair's next visible message). Advancing the session
    // high-water past the safe bound would leave the hidden message
    // pill-invisible even after the filter lifts, so the advance goes
    // through the shared ceiling clamp.
    const nextId = clampToCeiling(liveBottomVisibleId);
    if (!nextId) return;
    const newIdx = mergedMessages.findIndex((m) => m.id === nextId);
    if (newIdx < 0) return;
    if (sessionHighestId !== null) {
      const curIdx = mergedMessages.findIndex((m) => m.id === sessionHighestId);
      if (curIdx < 0) return;
      if (newIdx <= curIdx) return;
    }
    setSessionHighestId(nextId);
  }, [liveBottomVisible, liveBottomVisibleId, filterAgentId, mergedMessages, sessionHighestId, clampToCeiling]);
  // Effective high water index, resolved from `sessionHighestId`
  // against the live `mergedMessages`. Max with the frozen-at-open
  // anchor index covers the re-visit-without-scroll path (no
  // in-session advance, but the prior-visit high water still
  // applies). The baseline MUST come from the frozen anchor —
  // reading the live `readState.latestKnownMessageId` here is the
  // bug code-reviewer caught in rev 8: the tracker's debounced
  // write at ~600ms after chat-open advances the live value to the
  // current DOM tip, which would lift this baseline above every
  // newly-injected message and suppress the pill.
  const sessionHighestIdx = useMemo<number>(() => {
    const sessionIdx = sessionHighestId ? mergedMessages.findIndex((m) => m.id === sessionHighestId) : -1;
    return Math.max(sessionIdx, unreadAnchorIdx);
  }, [sessionHighestId, mergedMessages, unreadAnchorIdx]);

  // Pill count = NON-SELF messages strictly newer than the effective
  // high watermark. Own sends never contribute even if the pre-advance
  // hasn't drained yet (e.g. the optimistic→saved replace step
  // briefly invalidates `sessionHighestId` between renders) — the
  // pill is semantically "remote arrivals you haven't seen", not
  // "anything past the watermark".
  //
  // Counted over the VISIBLE projection (`timelineMessages`), not
  // `mergedMessages`: while the pair filter is active, an arrival
  // from a filtered-out agent has no row in the DOM, so scrolling
  // to the bottom could never advance the watermark past it and the
  // pill would be uncleareable. A hidden arrival surfaces (and then
  // counts, if still unseen) the moment the filter lifts. Watermark
  // ordering stays indexed against `mergedMessages` — the watermark
  // id itself may be a filtered-out row.
  const pillCount = useMemo<number>(() => {
    if (timelineMessages.length === 0) return 0;
    if (sessionHighestIdx < 0) return 0;
    const idxById = new Map<string, number>();
    for (let i = 0; i < mergedMessages.length; i++) {
      const msg = mergedMessages[i];
      if (msg) idxById.set(msg.id, i);
    }
    let count = 0;
    for (const msg of timelineMessages) {
      const idx = idxById.get(msg.id);
      if (idx === undefined || idx <= sessionHighestIdx) continue;
      if (myAgentId && msg.senderId === myAgentId) continue;
      count++;
    }
    return count;
  }, [timelineMessages, mergedMessages, sessionHighestIdx, myAgentId]);

  // Index of the first NON-SELF message strictly newer than the
  // snapshotted anchor — i.e., where the "New Messages" line slots
  // in. Own sends are skipped so the divider only marks the boundary
  // between "what I had seen" and "what arrived from someone else".
  // Without this skip, the user's own optimistic row (which is also
  // an `idx > unreadAnchorIdx` message) would re-trigger the divider
  // immediately after the user sends, which is not the intent.
  //
  // Comparison is by index in `mergedMessages` (which is sorted by
  // `createdAt` ascending). DO NOT compare by lex order on the
  // message id: `server/src/services/chat/message.ts:188` generates ids
  // with `crypto.randomUUID()` (UUID v4, random), so id ordering
  // does not match time ordering. An earlier version used `id > anchor`
  // and silently dropped the divider whenever the freshly-injected
  // message's id happened to sort lexicographically below the
  // anchor's — the bug code-reviewer reproduced in rev 8.
  //
  // Returns -1 when the divider should not render (no anchor, anchor
  // has aged out of the window, or no newer non-self messages).
  const firstNewItemIdx = useMemo<number>(() => {
    if (unreadAnchorIdx < 0) return -1;
    const idxById = new Map<string, number>();
    for (let i = 0; i < mergedMessages.length; i++) {
      const msg = mergedMessages[i];
      if (msg) idxById.set(msg.id, i);
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== "message") continue;
      const idx = idxById.get(item.data.id);
      if (idx === undefined || idx <= unreadAnchorIdx) continue;
      if (myAgentId && item.data.senderId === myAgentId) continue;
      return i;
    }
    return -1;
  }, [items, mergedMessages, unreadAnchorIdx, myAgentId]);

  // Re-arm semantics: when the divider scrolls past the viewport
  // top, advance `dividerAnchorMessageId` to what the user has
  // actually reached. The next render then has `firstNewItemIdx`
  // fall back to -1 for messages they've already passed — the
  // divider unmounts naturally (no jitter / reflow mid-list, since
  // it was already off-screen). Any subsequent NON-SELF arrival
  // strictly newer than the new anchor re-renders the divider at
  // the right slot. The divider is a recurring marker, not a
  // one-shot ribbon — dismissal is encoded entirely in the anchor.
  //
  // Latest `mergedMessages` / `liveBottomVisibleId` are read through
  // refs so the observer only rebuilds when the divider's mount
  // state flips (`firstNewItemIdx` crossing -1). Otherwise every
  // poll-driven message append and every sub-frame scroll tick
  // would disconnect + recreate the IntersectionObserver. Reviewer
  // R3 on PR 652.
  const dividerRef = useRef<HTMLDivElement | null>(null);
  const liveBottomVisibleRef = useRef<{ id: string | null; projection: string | null }>(liveBottomVisible);
  const mergedMessagesRef = useRef<readonly MessageWithDelivery[]>(mergedMessages);
  useEffect(() => {
    liveBottomVisibleRef.current = liveBottomVisible;
  }, [liveBottomVisible]);
  useEffect(() => {
    mergedMessagesRef.current = mergedMessages;
  }, [mergedMessages]);
  useEffect(() => {
    if (firstNewItemIdx < 0) return;
    const node = dividerRef.current;
    const container = scrollContainerRef.current;
    if (!node || !container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rootBounds = entry.rootBounds;
          if (!rootBounds) continue;
          if (entry.boundingClientRect.bottom < rootBounds.top) {
            // Advance the anchor to what the user has ACTUALLY
            // reached (live bottom-visible), NOT the chat tip. When
            // a batch of remote messages is taller than the
            // viewport, the divider can scroll past the top while
            // the user has only reached part-way down the batch —
            // anchoring at the tip would mark the still-below-the-
            // fold messages as already seen, suppressing both the
            // divider and `pillCount` for them. The live bottom-
            // visible message id is the boundary between "I have
            // seen this" and "still below the fold" at the moment
            // of dismissal. Codex P2 review on PR 652.
            //
            // Race guard: if the live bottom-visible is currently
            // an `optimistic-*` row (user scrolled to it during a
            // mid-flight own send) we skip it and walk back to the
            // last server-acked id. Without this guard, the
            // optimistic id gets replaced by the saved id moments
            // later → `unreadAnchorIdx = findIndex(...) = -1` →
            // `firstNewItemIdx` permanently falls through to -1 for
            // the rest of the visit, silently killing the divider
            // until the user switches chats. Reviewer R4 on PR 652.
            //
            // Fallback to the chat tip only when nothing usable is
            // available (very first paint, before the tracker has
            // emitted a bottom-visible). `firstNewItemIdx`
            // transiently stays -1 until the tracker catches up; no
            // harmful flash.
            const live = liveBottomVisibleRef.current;
            const msgs = mergedMessagesRef.current;
            // Provenance gate, same rule as the session high-water: only an
            // observation measured under the CURRENT projection may drive
            // the advance. A callback firing around a projection transition
            // ("Show all messages" re-rendering the timeline can trigger
            // the observer) would otherwise pair a STALE filtered bottom
            // with the NEW projection's clamp — no ceiling — and promote
            // the anchor past a message the old projection hid. While no
            // current-projection observation exists, do not advance at all:
            // the chat-tip fallback must not cross a transition boundary
            // either (it exists only for the pre-tracker first paint, where
            // the observation is still {null, null} and matches an
            // unfiltered mount).
            if (live.projection !== filterAgentIdRef.current) return;
            let reached: string | null = live.id && !live.id.startsWith("optimistic-") ? live.id : null;
            if (!reached) {
              for (let i = msgs.length - 1; i >= 0; i--) {
                const m = msgs[i];
                if (m && !m.id.startsWith("optimistic-")) {
                  reached = m.id;
                  break;
                }
              }
            }
            // The divider anchor is a session attention anchor like the
            // high-water: while the pair filter is active, both the live
            // bottom and the tip fallback can sit past a hidden message, so
            // the advance goes through the same ceiling clamp. When no
            // anchor is safe, keep the current one — never advance blind.
            if (reached) {
              const safeReached = clampToCeilingRef.current(reached);
              if (safeReached) setDividerAnchorMessageId(safeReached);
              return;
            }
            setDividerAnchorMessageId(reached);
            return;
          }
        }
      },
      { root: container, threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [firstNewItemIdx]);

  // Decide where to land on chat open. Fires exactly once per chat-
  // id visit, the first moment the timeline has items to scroll
  // within — so a hard-reload that loads chatId before queries
  // hydrate still lands correctly when items arrive.
  //
  // Gated by `landedForChatRef`. Subsequent itemCount changes
  // (poll-driven append) are bailed; new-message handling falls to
  // the pill instead.
  //
  // useLayoutEffect (not useEffect): fires synchronously after DOM
  // commit but before paint, so the first frame the user sees is
  // already at the right scroll position.
  //
  // Each branch fires two scrolls:
  //   1. *Immediate — synchronous, lands the first paint at the
  //      current scrollHeight floor (no top-then-bottom flash).
  //   2. Non-immediate (ResizeObserver-debounced) — re-lands once
  //      the container's height has been stable for `stabilityDelay`
  //      (200 ms). `messagesData` and `eventsData` arrive in two
  //      independent React Query fetches, and messages typically
  //      land first; without this follow-up the immediate scroll
  //      lands at "messages end" and any in-progress `tool_call`
  //      workgroups arriving moments later end up below the fold
  //      (and `isAtBottom` flips to `false` as `scrollHeight` grows,
  //      so the streaming auto-follow effect below ALSO bails).
  //      The follow-up call is also why this useLayoutEffect doesn't
  //      need to wait for both queries — first paint stays correct,
  //      and the stable callback handles the late-arriving events.
  //
  // Earlier rounds:
  //  - PR 286 review M1 round → answersByCorrelationId source fix.
  //  - PR 286 review M2 round → Bug 1 (hard reload landed at top
  //    because deps were `[chatId]` only and bailed on itemCount=0).
  //  - liuchao-001 manual sign-off → top-then-bottom flash (fixed
  //    by switching to useLayoutEffect + *Immediate variants).
  //  - liuchao-001 manual sign-off → model swap from monotonic
  //    "last-read marker" to "bottom-visible-on-leave snapshot",
  //    so coming back to a chat lands you where you were visually,
  //    not at "the bottom of all content I've ever seen here".
  //  - baixiaohang manual report → on chat open the viewport landed
  //    at the last message's bottom, leaving in-progress tool_call
  //    workgroups (events that arrived after messages) below the
  //    fold. Added the stable follow-up scroll.
  //  - yuezengwu manual report → PR 1997's mobile Work surface landed
  //    summarized chats at the timeline top (scrollTop = 0) so the
  //    in-flow Current state card was visible on entry. Agent-owned
  //    chats almost always carry a summary, so mobile opens were
  //    stuck at the top of every chat. Reverted to the anchor/bottom
  //    model on all presentations; the card stays reachable by
  //    scrolling up, and its "Updated" badge flags fresh summaries.
  //  - baixiaohang PR 2017 review → the one-shot guard could commit
  //    the bottom fallback while the IDB read-state lookup was still
  //    in flight (cached messages render first, `readState` still
  //    `undefined`), permanently missing the stored anchor on a cold
  //    open. Landing now also waits for the read-state query to
  //    resolve; a resolved-but-empty row still falls through to the
  //    bottom branch.
  const landedForChatRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (itemCount === 0) return;
    if (landedForChatRef.current === chatId) return;
    // The persisted anchor arrives asynchronously (IndexedDB); do not
    // commit the one-shot landing until the query has resolved, or the
    // bottom fallback would win the race on cold opens.
    if (readStateLoading) return;
    landedForChatRef.current = chatId;
    if (bottomVisibleResolution) {
      // Land the stored anchor at the viewport bottom. Any messages
      // newer than the anchor sit below the fold; the pill will
      // surface them.
      scrollToMessageImmediate(bottomVisibleResolution.anchorId, "end", "auto");
      scrollToMessage(bottomVisibleResolution.anchorId, "end", "auto");
    } else {
      // No prior snapshot (first-time visit, or the stored anchor
      // is gone): preserve the M1-era "open scrolls to bottom"
      // behavior.
      scrollToBottomImmediate("auto");
      scrollToBottom("auto");
    }
  }, [
    chatId,
    itemCount,
    readStateLoading,
    bottomVisibleResolution,
    scrollToMessageImmediate,
    scrollToBottomImmediate,
    scrollToMessage,
    scrollToBottom,
  ]);

  // Watches the scroll position and persists the bottom-visible
  // message id per chat. Distinct from the prior monotonic-marker
  // model — the snapshot reflects where the viewport bottom WAS,
  // not what the user has read.
  //
  // `onWrite` mirrors every IDB write into React Query's cache for
  // the `["chat-read-state", chatId]` key, so a same-session re-visit
  // (A → B → A) picks up the latest snapshot even though the query
  // has `staleTime: Infinity`.
  //
  // `onBottomVisibleChange` publishes the live value so the pill
  // can recompute its count on every scroll event without an IDB
  // round-trip.
  useReadTracker({
    containerRef: scrollContainerRef,
    messages: mergedMessages,
    chatId,
    // While the pair filter is active, the tracker's DOM tip is only the
    // FILTERED tip; persisting it would permanently mark hidden-but-older
    // messages as known (the IDB row never self-heals). Supply the highest
    // SAFE watermark instead — see `latestKnownCeiling`.
    latestKnownOverride: latestKnownCeiling,
    onWrite: (cid, bottomVisibleMessageId, latestKnownMessageId) => {
      queryClient.setQueryData<ReadState>(["chat-read-state", cid], {
        chatId: cid,
        bottomVisibleMessageId,
        latestKnownMessageId,
        updatedAt: Date.now(),
      });
    },
    onBottomVisibleChange: publishBottomVisible,
  });

  // Pill click: jump to the bottom. As the scroll lands, the
  // tracker's scroll listener picks up the new bottom-visible id
  // (the latest message), pillCount zeroes out, and the pill
  // unmounts. No need to manually clear state.
  const onPillClick = useCallback(() => {
    scrollToBottom("smooth");
  }, [scrollToBottom]);

  // Thought-stream auto-follow. When the agent is actively
  // working, its session_events (assistant_text / tool_call /
  // thinking) arrive incrementally via 5s polling and render as
  // "streaming" rows in the timeline. M1 followed every itemCount
  // change to the bottom, which kept the viewport tracking the
  // stream. M2's once-per-visit gate eliminated that, leaving the
  // stream piling up off-screen for at-bottom users.
  //
  // Restore the behavior, narrowly: when items grow due to
  // *events only* (not new messages) AND the user is at the
  // bottom, smooth-scroll to follow. Final-message arrivals are
  // still NOT followed — they surface via the pill, per the user
  // spec ("agent's chunky reply shouldn't yank scroll, but the
  // streaming thought process should").
  //
  // Once issue 130 lands WebSocket push for session_events, this
  // path will fire at sub-second granularity instead of every 5s,
  // and the same follow logic stays correct.
  //
  // Caught in PR 286 manual sign-off rev 3 — the prior M2 silently
  // broke this behavior, the user flagged it.
  const prevCountsRef = useRef<{ chatId: string; itemCount: number; messagesCount: number }>({
    chatId: "",
    itemCount: 0,
    messagesCount: 0,
  });
  useEffect(() => {
    const prev = prevCountsRef.current;
    if (prev.chatId !== chatId) {
      // Chat switched — establish a fresh baseline, no follow.
      prevCountsRef.current = { chatId, itemCount, messagesCount: mergedMessages.length };
      return;
    }
    const itemsGrew = itemCount > prev.itemCount;
    const messagesGrew = mergedMessages.length > prev.messagesCount;
    if (itemsGrew && !messagesGrew && isAtBottom) {
      // Growth is event-only (a streaming thought / tool call /
      // assistant_text row appeared); the user is currently at
      // the bottom, so pull them along with the stream.
      scrollToBottom("smooth");
    }
    prevCountsRef.current = { chatId, itemCount, messagesCount: mergedMessages.length };
  }, [chatId, itemCount, mergedMessages.length, isAtBottom, scrollToBottom]);

  /**
   * Chat-scoped identity index. The chat detail endpoint resolves each
   * participant's `name / displayName / type` via JOIN `agents` without
   * applying `agentVisibilityCondition`, so private agents that are
   * members of this chat carry their real labels here — the identity
   * map (`useAgentNameMap` / `useAgentIdentityMap`) goes through the
   * org-scoped `/agents` endpoint and would drop them. The chat
   * membership is the authoritative trust boundary for in-chat identity
   * rendering; see
   * `docs/agent-space-and-mention-visibility-design.zh-CN.md` §4.3.3.
   */
  const chatParticipantById = useMemo(() => {
    const map = new Map<
      string,
      {
        name: string | null;
        displayName: string;
        avatarImageUrl: string | null;
        avatarColorToken: string | null;
      }
    >();
    for (const p of chatDetail?.participants ?? []) {
      map.set(p.agentId, {
        name: p.name,
        displayName: p.displayName,
        avatarImageUrl: p.avatarImageUrl ?? null,
        avatarColorToken: p.avatarColorToken ?? null,
      });
    }
    return map;
  }, [chatDetail?.participants]);

  /**
   * Resolve an agentId to a display label, preferring the chat-scoped
   * participant index over the org-visibility-filtered identity map.
   * Falls back to the identity map for senders that are no longer in
   * the chat (e.g. historical messages after a future remove flow lands)
   * and to the raw UUID prefix as a last resort.
   */
  const chatScopedAgentName = useCallback(
    (id: string | null | undefined): string => {
      if (!id) return "—";
      const p = chatParticipantById.get(id);
      if (p) return p.displayName;
      return agentName(id);
    },
    [chatParticipantById, agentName],
  );

  /**
   * Resolve an agentId to the client it is pinned to, for the in-chat "needs
   * login" entry point. Sourced from the org agent roster (`useOrgAgents`),
   * which carries each agent's `clientId`. Null when the agent isn't on a
   * client (e.g. a human, or an unbound agent) — the error row then renders
   * without a login button.
   */
  const clientIdByAgent = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const a of orgAgentsPage?.items ?? []) map.set(a.uuid, a.clientId);
    return map;
  }, [orgAgentsPage?.items]);
  const clientIdForAgent = useCallback(
    (id: string): string | null => clientIdByAgent.get(id) ?? null,
    [clientIdByAgent],
  );

  /**
   * Client-ownership predicate for the in-chat login button. The authoritative
   * "clients I own" set is `GET /me/clients` (the caller's own computers only),
   * already cached + polled by `useClientMap`. Gating the Connect button on this
   * mirrors the server's `assertClientOwner`: a credential failure on a
   * teammate's agent (running on a computer the caller does not own) renders the
   * error without a button instead of a Connect click that only 4xx's.
   */
  const { resolve: resolveClient } = useClientMap();
  const ownsClient = useCallback((clientId: string): boolean => resolveClient(clientId) !== null, [resolveClient]);

  /**
   * Identity-pair variant used by the participant chip row and the
   * mention picker. Same precedence rule as `chatScopedAgentName`.
   */
  const chatScopedAgentIdentity = useCallback(
    (
      id: string | null | undefined,
    ): {
      name: string | null;
      displayName: string;
      avatarImageUrl: string | null;
      avatarColorToken: string | null;
    } | null => {
      if (!id) return null;
      const p = chatParticipantById.get(id);
      if (p) {
        // Labels come from the chat-membership-authoritative source. The
        // avatar fields are now projected onto `ChatParticipantDetail`
        // too (server JOIN on agents), so prefer the chat-scoped value
        // and only fall back to the org-scoped identity map when the
        // chat row is missing them (older server build, version skew).
        const ident = agentIdentity(id);
        return {
          name: p.name,
          displayName: p.displayName,
          avatarImageUrl: p.avatarImageUrl ?? ident?.avatarImageUrl ?? null,
          avatarColorToken: p.avatarColorToken ?? ident?.avatarColorToken ?? null,
        };
      }
      return agentIdentity(id);
    },
    [chatParticipantById, agentIdentity],
  );

  const displayName = chatScopedAgentName(agentId);
  const orientationChatState = readFirstChatOrientationChatState(chatDetail?.metadata);
  const orientationLifecycleCompleted = orientationChatState === FIRST_CHAT_ORIENTATION_CHAT_STATES.CONTINUED;
  const orientationHidden = orientationChatState === FIRST_CHAT_ORIENTATION_CHAT_STATES.LEGACY_STARTED;
  const pendingOrientationTargetAgentId = useMemo(() => {
    if (orientationHidden) return null;
    const completedIds = completedFirstChatOrientationMessageIds(mergedMessages, orientationLifecycleCompleted);
    for (const message of mergedMessages) {
      if (!isOwnedFirstChatOrientationMessage(message, myAgentId) || completedIds.has(message.id)) continue;
      return firstChatOrientationTargetAgentId(message);
    }
    return null;
  }, [mergedMessages, myAgentId, orientationHidden, orientationLifecycleCompleted]);

  // `managedByMe` is `managerId === myMemberId`, derived client-side
  // from the `listAgents` response (the row carries `managerId`). Drives
  // the picker's "mine / others" grouping. Agents that appear only via
  // `chatDetail.participants` and not in the org-agents page default to
  // false, so a caller's own private agent in another org could land in
  // the "teammates" group — grouping is a visual hint, not a security
  // boundary, so we accept that fidelity loss.
  const managedByMeMap = useMemo(() => {
    const m = new Map<string, boolean>();
    if (!myMemberId) return m;
    for (const a of orgAgentsPage?.items ?? []) m.set(a.uuid, a.managerId === myMemberId);
    return m;
  }, [orgAgentsPage?.items, myMemberId]);

  // Mention autocomplete candidates: strictly the agents currently in
  // THIS chat (minus self). Driving the `@` popover and `extractMentions`
  // off membership — instead of org-wide discovery — keeps the picker
  // focused on the people who'll actually receive the message. To pull
  // a new agent into the conversation, use the ParticipantsHeader `[+]`
  // button (`AddParticipantDropdown` — owns its own search). Any
  // participant without a slug (`name`) is skipped — mentions need one.
  // Private agents in the chat surface here because membership, not
  // discovery, is the source of truth.
  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const out: MentionCandidate[] = [];
    for (const p of chatDetail?.participants ?? []) {
      if (p.agentId === myAgentId) continue;
      const ident = chatScopedAgentIdentity(p.agentId);
      if (!ident || !ident.name) continue;
      out.push({
        agentId: p.agentId,
        name: ident.name,
        displayName: ident.displayName,
        managedByMe: managedByMeMap.get(p.agentId) ?? false,
        avatarImageUrl: ident.avatarImageUrl ?? null,
        avatarColorToken: ident.avatarColorToken ?? null,
      });
    }
    return out;
  }, [chatDetail?.participants, chatScopedAgentIdentity, myAgentId, managedByMeMap]);

  // The `[+]` participant picker (chat header + right-sidebar) owns its
  // search input and fetches candidates directly via
  // `useOrgAgentsSearch`, so this view no longer composes a union of
  // chat participants + org-list for it. Pre-issue 494 the picker
  // sourced an in-memory list capped at 100 rows; the server-side search
  // model bypasses that cap, which is the whole point of issue 494.

  /**
   * "Needs explicit @mention" guard: a real group (3+ speakers), OR a 1-on-1
   * where the current user isn't yet a participant (their first send promotes
   * it to a 3-person group). In both cases an unaddressed message would be
   * silently dropped by `mention_only` peers and the server rejects it with
   * 400. See proposals/group-chat-ux-improvements §2.
   *
   * Keyed on **membership shape**, not `chats.type`. Since the group-chat
   * convergence (first-tree PR 465 / first-tree-context PR 281) every chat
   * is created with `type='group'`, so the old `chatDetail.type === "group"`
   * check fired for 1-on-1 DMs too and forced an @mention there — breaking the
   * "DM doesn't need an explicit @mention" UX. The server already keys on
   * shape (`services/chat/message.ts` `isOneOnOne = participants.length === 2`,
   * speakers only); this mirrors it. `chatDetail.participants` is also
   * speakers-only (`getChatDetail` filters `accessMode = 'speaker'`).
   */
  const requiresMention = useMemo(() => {
    if (!chatDetail) return false;
    return computeRequiresMention(
      chatDetail.participants.map((p) => p.agentId),
      myAgentId,
    );
  }, [chatDetail, myAgentId]);

  /** Roster is only the viewer — history stays up, but there is no peer to address. */
  const selfOnlyRoster = useMemo(() => {
    if (!chatDetail) return false;
    return isSelfOnlySpeakerRoster(
      chatDetail.participants.map((p) => p.agentId),
      myAgentId,
    );
  }, [chatDetail, myAgentId]);

  // First-message pre-fill: when the user lands on a brand-new empty chat
  // (typical right after onboarding's "Create" succeeds), drop a friendly
  // "Hi {name}!" into the input so hitting Enter is enough. Group chats are
  // skipped — the focus auto-prime there stamps "@" to pick a recipient,
  // which would conflict with this. Once pre-filled, the chatId is added
  // to a Set so re-entering the same empty chat later (user navigated away
  // before sending) doesn't slap the greeting back over their cleared draft.
  // Gated on `chatDetail` being loaded too, otherwise `requiresMention`
  // would still be its default `false` while messages/events have arrived,
  // and we'd stamp a plain greeting into a group/about-to-be-group chat
  // that actually needs an `@` recipient. Also gated on `displayName !==
  // agentId` — the name map's fallback is the raw UUID, so an unresolved
  // name would otherwise stamp "Hi <uuid>! …" and the Set guard prevents
  // a fix-up once the map loads. We just wait for it.
  // Self-only rosters never prefill: `agentId` may be the viewer's own id
  // as a ChatView mount anchor, not a recipient. Draft/attachments are
  // preserved across self-only lock so Remove of the last peer cannot
  // silently destroy unsent content.
  useEffect(() => {
    // Watchers don't see the composer; stamping a greeting into `draft`
    // is invisible at best and at worst contaminates `prefilledChatsRef`
    // so that joining-then-typing skips the greeting on the next mount.
    if (readOnly) return;
    if (selfOnlyRoster) return;
    if (prefilledChatsRef.current.has(chatId)) return;
    if (!messagesData || !eventFeedsData || !chatDetail) return;
    if (items.length > 0) return;
    if (draft.length > 0) return;
    if (requiresMention) return;
    if (displayName === agentId) return;
    const greeting = `Hi ${displayName}! What can you help with?`;
    setDraft(greeting);
    setCursor(greeting.length);
    prefilledChatsRef.current.add(chatId);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(greeting.length, greeting.length);
    });
  }, [
    chatId,
    agentId,
    messagesData,
    eventFeedsData,
    chatDetail,
    items.length,
    draft.length,
    displayName,
    requiresMention,
    readOnly,
    selfOnlyRoster,
    setDraft,
  ]);

  /** AgentIds the draft text addresses via `@<name>` tokens, resolved
   * against the in-chat membership (`mentionCandidates`). Used purely
   * as a UX signal: drives the send-button disable + tooltip when a
   * group chat has no valid mention yet. Unresolved `@<token>` tokens
   * (typos, npm package names, outsiders) contribute nothing here —
   * the button stays disabled, prompting the user to pick from
   * autocomplete or use ParticipantsHeader's `[+]`. The server still
   * runs its own unresolved-token guard on the agent path (the PR-393
   * anti-hallucination fix); on the human web path it's tolerated by the
   * `mentions.ts` regex excluding npm scoped names from token scans. */
  // Composer-only participant projection: routing stays keyed by immutable
  // `name`, and the mirror overlay must remain byte-for-byte aligned with the
  // textarea. Sent-message rendering has a separate display-name projection
  // below so presentation cannot leak back into routing.
  const mentionParticipants = useMemo<MentionParticipant[]>(
    () => mentionCandidates.map((c) => ({ agentId: c.agentId, name: c.name })),
    [mentionCandidates],
  );

  // Display-side composer model (see mention-composer-model.ts): the
  // textarea shows `@<displayName>` for committed mentions while `draft`
  // stays the canonical `@<name>` text that send / gating / persistence /
  // slash-context already consume. `cursor` (below) is display-space; the
  // model maps it back to canonical where a consumer needs that.
  const mentionComposer = useMentionComposer({
    canonical: draft,
    onCanonicalChange: setDraft,
    candidates: mentionCandidates,
    // ChatView is NOT remounted on chat switch — reset the display model on
    // chatId change even when two chats' drafts coincide textually.
    scope: chatId,
  });
  // Auto-grow is driven by the textarea's actual bound value.
  useAutoResizeTextarea(textareaRef, mentionComposer.displayText);
  // Rendered-message projection: all chat speakers (including self) carry
  // `displayName` for the visible chip while the immutable `name` remains the
  // resolver key and copy target. Reading directly from chat detail preserves
  // the membership disclosure boundary for private agents and excludes
  // non-speaker watchers.
  const renderMentionParticipants = useMemo<RenderedMentionParticipant[]>(
    () =>
      (chatDetail?.participants ?? []).flatMap((participant) =>
        participant.name
          ? [
              {
                agentId: participant.agentId,
                name: participant.name,
                displayName: participant.displayName,
              },
            ]
          : [],
      ),
    [chatDetail?.participants],
  );
  const draftMentions = useMemo(() => extractMentions(draft, mentionParticipants), [draft, mentionParticipants]);

  /**
   * Effective routing mentions sent to the server. The server enforces
   * explicit declaration (no more content-extraction fallback, no more
   * 1:1 implicit wake) — clients must put recipient uuids on the wire.
   *
   *   - In a 2-speaker chat: auto-inject the peer's uuid so a bare "hi"
   *     still reaches the recipient (the legacy 1:1 implicit-wake UX is
   *     reproduced by the client now that the server no longer fakes
   *     it).
   *   - In group chats: just the mentions the composer's chip set
   *     resolved. The send-button gate (`requiresMention &&
   *     draftMentions.length === 0`) already prevents sending with an
   *     empty mention set in groups, matching the server's
   *     explicit-recipient enforcement check.
   */
  const peerAgentId = useMemo<string | null>(() => {
    if (!chatDetail || !myAgentId) return null;
    const others = chatDetail.participants.filter((p) => p.agentId !== myAgentId);
    if (others.length === 1) {
      return others[0]?.agentId ?? null;
    }
    return null;
  }, [chatDetail, myAgentId]);
  const orientationComposerTargetName =
    pendingOrientationTargetAgentId && pendingOrientationTargetAgentId === peerAgentId
      ? chatScopedAgentName(pendingOrientationTargetAgentId)
      : null;
  const effectiveSendMentions = useMemo(
    () => (peerAgentId ? [...new Set([...draftMentions, peerAgentId])] : draftMentions),
    [draftMentions, peerAgentId],
  );

  // Group-chat mention gate, shared by the send button (dimming / title) and
  // handleSend's guard. The ask overlay owns all answering while active, so the
  // ordinary composer cannot reach this gate until the viewer enters inspect
  // mode or resolves the request.
  const sendBlockedByMentionGate = requiresMention && draftMentions.length === 0 && !askOverlayActive;

  // Once the gate lifts (a member gets @mentioned, or a dock/overlay takes over)
  // the tip is moot — dismiss it so it never lingers into the next block.
  useEffect(() => {
    if (!sendBlockedByMentionGate) dismissMentionTip();
  }, [sendBlockedByMentionGate, dismissMentionTip]);

  // Unified send-disabled gate for the composer. The overlay replaces the
  // editable composer and also disables the mutation path defensively. NOTE: the mention
  // gate is deliberately NOT part of `sendDisabled` — a truly disabled button
  // swallows clicks, so we keep the button clickable when only the mention is
  // missing and let handleSend pop the tip. `sendDimmed` carries the greyed-out
  // look for that state.
  const landingCampaignChatLocked = isLandingCampaignTrialChatLocked(chatDetail?.metadata);
  const composerLockedNoRecipient = selfOnlyRoster;
  const sendDisabled =
    askOverlayActive ||
    openRequestsUnverified ||
    landingCampaignChatLocked ||
    composerLockedNoRecipient ||
    sendMut.isPending ||
    uploading ||
    (!draft.trim() && pendingAttachments.length === 0);
  const sendDimmed = sendDisabled || sendBlockedByMentionGate;

  const mention = useMentionAutocomplete({
    value: mentionComposer.displayText,
    cursor,
    candidates: mentionCandidates,
    disabled: landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading,
    tokens: mentionComposer.tokens,
    onSelect: (_update, candidate, trigger) => {
      autoPrimedDraftRef.current = false;
      // Token-model commit: inserts `@<displayName>` into the visible text
      // and records the canonical slug/agentId as a token (the legacy
      // `@<name>` insertion in `_update` is intentionally unused).
      const applied = mentionComposer.applyPick(trigger, cursor, candidate);
      if (!applied) return;
      setCursor(applied.cursor);
      // Defer so React has committed the new value before we move the
      // selection — otherwise the textarea snaps back to its old cursor.
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(applied.cursor, applied.cursor);
      });
    },
  });

  /**
   * Slash-command setup. Per the design contract (`/ for commands` in the
   * placeholder), the popover follows the @mention context:
   *   - explicit @mention in the draft wins (most recent before cursor)
   *   - 1-on-1 chats (no required @) fall back to the sole other speaker
   *     so `/<cmd>` works without typing `@` first
   *   - group chats with no resolved @ show only system commands
   */
  const slashMentionContext = useMemo<{ agentId: string; displayName: string } | null>(() => {
    if (selfOnlyRoster) return null;
    // `draft` is canonical text; map the display-space caret back so the
    // `@<name>` scan sees the same position the user does.
    const explicit = resolveMentionContext(draft, mentionComposer.toCanonicalCursor(cursor), mentionCandidates);
    if (explicit) return explicit;
    if (!requiresMention && mentionCandidates.length === 1) {
      const c = mentionCandidates[0];
      if (!c) return null;
      return { agentId: c.agentId, displayName: c.displayName ?? c.name ?? c.agentId };
    }
    return null;
  }, [draft, cursor, mentionCandidates, requiresMention, mentionComposer.toCanonicalCursor, selfOnlyRoster]);

  // Phase 1C ships with a single in-product system command (`/clear`).
  // The four-command roadmap from the design doc (`/help`, `/me`,
  // `/invite`) needs its own UX surfaces (modals + invite flow), so it's
  // deferred to keep this PR scoped to the popover wiring. The
  // useSlashCommand hook expects an array, not an opinionated set —
  // adding the others is a one-line append once their actions exist.
  const slashSystemCommands = useMemo<SlashSystemCommand[]>(
    () => [{ kind: "system", name: "clear", description: "Clear the message draft" }],
    [],
  );

  // Agent Skills are offered only when exactly ONE agent is the routed
  // recipient. A slash sent to multiple mentioned agents executes on
  // every one of them (the Client's command registry resolves the command
  // per recipient), so a multi-recipient menu would invite each agent to
  // route an unknown base to its own local Skill. `/clear` and other
  // system commands stay available — and neither catalog is fetched.
  const slashUniqueRecipient = effectiveSendMentions.length <= 1;

  const { data: slashSkillsData } = useQuery({
    queryKey: ["agent-skills", slashMentionContext?.agentId ?? null],
    queryFn: () => {
      const id = slashMentionContext?.agentId;
      if (!id) return Promise.resolve({ skills: [] });
      return getAgentSkills(id);
    },
    // Only fetch when we actually have a scope. Re-fetching on every
    // keystroke would amplify the GET — staleTime keeps the result for
    // a minute, which matches the daemon's "upload at start" cadence.
    enabled: Boolean(slashMentionContext?.agentId) && slashUniqueRecipient,
    staleTime: 60_000,
  });

  // Defer the resources fetch until the composer actually holds a legal
  // slash trigger: `GET /agents/:uuid/resources` returns the full
  // effective-resources model (bindings, the available Team catalog,
  // complete Skill bodies), so an ordinary conversation must not pay
  // for it on mount. A disabled composer can never trigger, so it never
  // fetches either.
  const slashTriggerActive = useMemo(() => {
    if (landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading) return false;
    return detectSlashTrigger(mentionComposer.displayText, cursor, mentionComposer.tokens) !== null;
  }, [
    mentionComposer.displayText,
    mentionComposer.tokens,
    cursor,
    landingCampaignChatLocked,
    composerLockedNoRecipient,
    sendMut.isPending,
    uploading,
  ]);

  // Agent Skills are offered only when exactly ONE agent is the routed
  // recipient. A slash sent to multiple mentioned agents executes on
  // every one of them (the Client's registry resolves the command per
  // recipient), so a multi-recipient menu would invite each agent to
  // route an unknown base to its own local Skill. `/clear` and other
  // system commands stay available.
  //
  // Rollout gate for Team Skill menu entries, driven by the LIGHT
  // per-agent status query (never the full resources payload — an old
  // client must not cost a Skills/Prompts/body download just to learn it
  // is unsupported). `teamSkillInvocationSupported` is projected from the
  // recipient's route-consistent client `sdk_version`. The full resources
  // query below only enables when the status is FRESH (resolved, not
  // refetching, not errored) AND the field is exactly true: a warm cached
  // true that is mid-refetch or a failed refresh closes the gate again.
  const {
    data: slashAgentStatuses,
    isFetching: slashStatusesFetching,
    isError: slashStatusesError,
  } = useQuery({
    queryKey: chatAgentStatusQueryKey(chatId),
    queryFn: () => fetchChatAgentStatuses(chatId),
    enabled: Boolean(slashMentionContext?.agentId) && slashTriggerActive && slashUniqueRecipient,
  });
  const teamSkillMenuSupported =
    !slashStatusesFetching &&
    !slashStatusesError &&
    slashAgentStatuses?.find((s) => s.agentId === slashMentionContext?.agentId)?.teamSkillInvocationSupported === true;

  // Team Skills configured in First Tree reach the composer through the
  // same visible `effective.skills` view the Agent Detail page reads —
  // the daemon catalog alone only covers what the local runtime scanned
  // (Claude Code $HOME), so Codex-class runtimes would otherwise show an
  // empty menu. This query is independent of the skills one above:
  // either request failing degrades to the other source, never to an
  // empty menu while one catalog is still reachable.
  const slashResourcesQuery = useQuery({
    queryKey: ["agent-resources", slashMentionContext?.agentId ?? null],
    queryFn: () => {
      const id = slashMentionContext?.agentId;
      if (!id) return Promise.resolve(null);
      return getAgentResources(id);
    },
    enabled:
      Boolean(slashMentionContext?.agentId) && slashTriggerActive && slashUniqueRecipient && teamSkillMenuSupported,
    // A legal slash trigger always revalidates the recipient's Team Skill
    // catalog: the previous 60s stale window let a removed or renamed
    // Team row be sent and then resolved by the Client as a same-named
    // LOCAL Skill. staleTime 0 marks cached data stale immediately, so
    // re-observing the query (trigger off → on) refetches exactly once —
    // no explicit refetch driver is needed.
    staleTime: 0,
  });

  // While the catalog is being (re)validated the menu stays SYSTEM-ONLY.
  // Showing runtime rows during the window would repeat the winner
  // mismatch in the other direction: a runtime row the Team registry also
  // claims would render with the runtime description but execute as the
  // Team Skill. A failed validation degrades to the runtime-only catalog
  // once fetching ends — and a failed refetch must NOT keep merging the
  // stale cached rows React Query retains alongside the error.
  const slashMergedSkills = useMemo<SlashSkillInfo[]>(() => {
    if (slashResourcesQuery.isFetching) return [];
    const teamRows =
      teamSkillMenuSupported && !slashResourcesQuery.isError
        ? teamSkillRowsToSlashSkills(
            slashResourcesQuery.data?.effective.skills ?? [],
            slashResourcesQuery.data?.version ?? 0,
          )
        : [];
    return mergeSlashSkills(slashSkillsData?.skills ?? [], teamRows);
  }, [
    slashSkillsData,
    slashResourcesQuery.isFetching,
    slashResourcesQuery.isError,
    slashResourcesQuery.data,
    teamSkillMenuSupported,
  ]);

  /**
   * In-memory provenance for a Team-menu skill pick: which Team resource,
   * on which recipient, at which resources version. NOT persisted — a page
   * reload drops it, and the send-time fail-safe then requires re-selection
   * from a fresh menu instead of letting the restored base literal run as a
   * same-named local command.
   */
  const slashTeamSelectionRef = useRef<{ agentId: string; resourceId: string; name: string; version: number } | null>(
    null,
  );

  const slash = useSlashCommand({
    value: mentionComposer.displayText,
    cursor,
    systemCommands: slashSystemCommands,
    agentSkills:
      slashMentionContext && slashUniqueRecipient
        ? {
            agentId: slashMentionContext.agentId,
            agentDisplayName: slashMentionContext.displayName,
            skills: slashMergedSkills,
          }
        : null,
    mentionedAgent: slashMentionContext,
    // Committed mention tokens unlock the mention-prefixed slash mode
    // (`@Nova /code`) — the only slash path in group chats, where the
    // recipient must be addressed first.
    mentionTokens: mentionComposer.tokens,
    disabled: landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading,
    onSelect: (update, picked) => {
      autoPrimedDraftRef.current = false;
      // ANY explicit menu selection (Team, runtime, or system) discharges
      // the restored-draft guard: the user has re-proven the command
      // through the menu, even when the inserted literal is byte-identical
      // to the restored draft text.
      restoredSlashDraftRef.current = null;
      // In-memory Team Skill selection provenance for the send-time
      // precondition. Runtime/local picks carry none.
      slashTeamSelectionRef.current =
        picked.kind === "skill" && picked.skill.team
          ? {
              agentId: picked.agentId,
              resourceId: picked.skill.team.resourceId,
              name: picked.skill.name,
              version: picked.skill.team.version,
            }
          : null;
      // Slash inserts plain text (`/<command> `) — a display-space edit the
      // token model diff-adjusts existing mentions through.
      mentionComposer.replaceDisplay(update.text);
      setCursor(update.cursor);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(update.cursor, update.cursor);
      });
      if (picked.kind === "system") {
        switch (picked.name) {
          case "clear":
            // `buildSlashInsert` already cleared the textarea content;
            // nothing else to do for v1.
            break;
        }
      }
      // Skill picks are not intercepted — the literal `/<name> ` is
      // already in the textarea so the user can append arguments and
      // send. The agent's harness routes the slash on receipt.
    },
  });

  // Provenance dies the moment the draft's command or routing stops
  // matching the pick it came from — a user edit must never inherit a
  // stale Team precondition. The comparison folds case, matching the
  // Client's command parser (`/REVIEW` claims the `review` registry row).
  const draftStrictCommand = strictCommandName(draft);
  useEffect(() => {
    const p = slashTeamSelectionRef.current;
    if (!p) return;
    if (
      draftStrictCommand?.toLowerCase() !== p.name.toLowerCase() ||
      effectiveSendMentions.length !== 1 ||
      effectiveSendMentions[0] !== p.agentId
    ) {
      slashTeamSelectionRef.current = null;
    }
  }, [draftStrictCommand, effectiveSendMentions]);

  /**
   * The strict-slash draft text RESTORED from browser storage for this
   * chat scope (null when the restored draft holds no strict command).
   * Captured once per chat/user scope: any keystroke changes the draft
   * away from this exact string, so equality at send time proves the
   * draft is the untouched restored one — which carries no Team/local
   * intent proof and must be re-picked from the menu before sending.
   */
  const restoredSlashDraftRef = useRef<string | null>(null);
  // Deliberately keyed on the SCOPE, not the draft: later edits must not
  // re-arm the guard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope-only re-capture
  useEffect(() => {
    restoredSlashDraftRef.current = strictCommandName(draft) !== null ? draft : null;
  }, [chatId, user?.id]);

  // Wrapped via a variable (not nested inline) so introducing the provider
  // doesn't re-indent the entire chat body — keeps the diff about the fix.
  const body = (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Chat body: left column owns header + timeline + composer; right
          rail (chat details) sits as an independent column when open.
          Putting the header inside the left column makes its reading-
          column centre share the same base as timeline/composer, so the
          title's left edge naturally aligns with the message avatars
          regardless of whether the right rail is open. `relative` is the
          anchor for the narrow-viewport overlay variants of the right
          rail and its scrim — no effect on wider viewports where both
          render as inline siblings. */}
      <div className="flex-1 flex overflow-hidden relative">
        <div
          className="flex-1 flex flex-col overflow-hidden min-w-0 relative"
          // While a blocking ask owns this chat, lift the center column above the
          // narrow-viewport right rail (an absolute `z-30` sibling + `z-20` scrim
          // anchored to the parent) so the takeover card is never occluded on
          // phone widths. No effect on wider viewports, where the rail is an
          // inline sibling and nothing overlaps. See QA defect: mobile rail over ask.
          style={askOverlayActive ? { zIndex: 40 } : undefined}
        >
          {/* The ask pops up as a card INSIDE the workspace body — offset below
              the (stable, single-row) topic header so the header and the right
              rail stay visible. Submit and Skip resolve; Ask agent keeps the
              request open; closing enters the read-only inspect mode. Keyed by
              request id so its answer state resets when the blocking question
              changes. */}
          {askOverlayActive && dockRequest && dockPayload ? (
            <div style={{ position: "absolute", top: 52, left: 0, right: 0, bottom: 0, zIndex: 30 }}>
              <AskTakeover
                key={dockRequest.id}
                requestId={dockRequest.id}
                body={typeof dockRequest.content === "string" ? dockRequest.content : ""}
                images={imageAttachmentRefsFromMetadata(dockRequest.metadata).map((ref) => ({
                  imageId: ref.attachmentId,
                  filename: ref.filename,
                }))}
                payload={dockPayload}
                askerName={chatScopedAgentName(dockRequest.senderId)}
                sending={askBusy}
                error={askError ?? undefined}
                mentionCandidates={mentionCandidates}
                markdownComponents={askMarkdownComponents}
                isTrial={isTrial}
                mobile={composerMobile}
                askAgent={{
                  exchanges: askAgent.exchanges,
                  waiting: askAgent.waiting,
                  sending: askAgent.sending,
                  error: askAgent.error,
                  onAsk: askAgent.ask,
                }}
                onShowEarlierChat={showEarlierChatFromAsk}
                onReply={(answer) => {
                  void submitAskAnswer(dockRequest, answer);
                }}
                onSkip={() => {
                  // Skip is an explicit lifecycle close, not a dismiss or an
                  // answer inferred from display copy.
                  void submitAskAnswer(
                    dockRequest,
                    {
                      content: "(Skipped — no answer provided.)",
                      mentions: [],
                      images: [],
                    },
                    "closed",
                  );
                }}
              />
            </div>
          ) : null}
          {/* Chat header — content centred in a reading column that's now
          measured against the left column rather than the full panel.
          Title + EntityLink + ParticipantsStats live in the reading
          column; the chat-level icon strip (UserPlus / PanelRight)
          rides along at the column's right edge so it sits flush with
          the composer's right edge below. */}
          <div
            className="shrink-0 flex items-center"
            style={{
              // Min-height as a comfortable floor for a now-stable single-row
              // header: the topic sits on one line (truncating with an ellipsis
              // when long) and the description lives in the pinned summary
              // directly below, so the header no longer grows with content.
              // Vertical padding centers that single row within the min-height.
              minHeight: 52,
              padding: "var(--sp-1_5) var(--sp-6)",
              gap: 10,
              // Subtle raised background instead of a border-bottom: it
              // gives the header a visual block (so it reads as a chrome
              // bar) without the hard line. When the right rail opens,
              // both surfaces share `--bg-raised`, so the header + rail
              // form one continuous L-shaped chrome frame around the
              // timeline + composer reading column.
              background: "var(--bg-raised)",
            }}
          >
            {/* Header content spans edge-to-edge: title hugs the left
            padding, the chat-level icon strip hugs the right. The
            reading-column centering used to live here too, but it pulled
            both ends into the middle of the panel and left the icons
            floating far away from the sidebar boundary. Edge-to-edge
            keeps the icon strip flush with the right rail's left border
            so toggle + sidebar feel like one continuous control. */}
            <div
              className="flex items-center w-full"
              style={{
                gap: 10,
              }}
            >
              {/* Narrow-viewport summon: header lost the brand cluster and
                  the conversation list collapsed out of the inline shell.
                  This hamburger is the only way to get back to the chat
                  list, so it sits at the very left of the chat header
                  (i.e. the visible left edge of the workspace). */}
              {onShowConversations ? (
                <button
                  type="button"
                  onClick={onShowConversations}
                  // Mobile chat detail is a full-screen page whose only exit is
                  // back to the chat list, so it uses a back arrow. Desktop
                  // narrow Workspace summons the conversation-list overlay (a
                  // menu), so it keeps the hamburger.
                  aria-label={useMobileDetailsSheet ? "Back to conversations" : "Show conversations"}
                  title={useMobileDetailsSheet ? "Back to conversations" : "Show conversations"}
                  className="inline-flex shrink-0 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    width: 28,
                    height: 28,
                    border: 0,
                    background: "transparent",
                    borderRadius: "var(--radius-input)",
                    color: "var(--fg-3)",
                    cursor: "pointer",
                  }}
                >
                  {useMobileDetailsSheet ? (
                    <ArrowLeft size={18} strokeWidth={2.25} />
                  ) : (
                    <Menu size={16} strokeWidth={2.25} />
                  )}
                </button>
              ) : null}
              {/* Identity — title is the sole click-to-rename affordance
              (Slack / Linear pattern). The hover-only ✏️ pencil was
              dropped after the title itself became clickable: two
              affordances for the same action add visual noise without
              improving discoverability. The per-agent `StateDot` was
              also dropped — in chat-first, runtime is a per-agent
              concept that belongs on each chip avatar (D-4), not on
              the chat header. */}
              {/* Title cluster — a stable single row: the topic leads in bold
                  (truncating with an ellipsis when it runs long), followed by
                  the optional GitHub entity link. The description text is not
                  rendered inline (it made the header height jitter with the
                  running summary and buried the topic) — it now lives in the
                  pinned summary directly below. With the multi-line
                  description gone the row is naturally bounded, so the old
                  narrow-viewport `line-clamp-3` cap is no longer needed. */}
              <div className="flex min-w-0 items-center" style={{ flex: 1, gap: "var(--sp-1)" }}>
                {readOnly ? (
                  <span className="flex min-w-0 items-center" style={{ gap: "var(--sp-2)" }}>
                    <span className="truncate text-subtitle font-semibold" style={{ color: "var(--fg)" }}>
                      {chatDetail?.title ?? titleFallback ?? "…"}
                    </span>
                    <span
                      className="mono uppercase text-eyebrow shrink-0"
                      style={{
                        padding: "var(--hairline) var(--sp-1_25)",
                        borderRadius: 2,
                        color: "var(--fg-3)",
                        background: "var(--bg-sunken)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      watching
                    </span>
                  </span>
                ) : isTrial || useMobileDetailsSheet ? (
                  // Trial and mobile surfaces keep the header as
                  // navigation/context only. Rename remains a desktop detail
                  // action instead of a hidden tap target in the chat title.
                  // Gated on mobile presentation, not viewport width, so the
                  // ordinary narrow Workspace keeps its click-to-rename title.
                  <span className="truncate text-subtitle font-semibold" style={{ color: "var(--fg)" }}>
                    {chatDetail?.title ?? titleFallback ?? "…"}
                  </span>
                ) : renaming ? (
                  <span className="inline-flex items-center" style={{ gap: "var(--sp-2)" }}>
                    <input
                      ref={renameInputRef}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenaming(false);
                        }
                      }}
                      disabled={renameMut.isPending}
                      maxLength={500}
                      // Placeholder echoes the rendered title (auto-generated
                      // from the first message when no topic is set). This
                      // signals "leave blank to keep the current name" without
                      // pre-filling the input with the auto-title — a pre-fill
                      // would make a no-op commit silently promote the auto-
                      // title to a sticky `topic`, locking it against future
                      // first-message edits.
                      placeholder={chatDetail?.title ?? "Chat name"}
                      className="outline-none text-subtitle"
                      // Auto-grow with content (modern CSS `field-sizing: content`)
                      // so the ✓/× buttons sit immediately after the last typed
                      // character instead of floating at the panel's right edge.
                      // `minWidth` keeps the input usable from an empty draft;
                      // `maxWidth` prevents it from pushing chips off-screen on
                      // very long input. Browsers without `field-sizing` support
                      // (older Safari/Firefox) fall back to a sensible default
                      // sized by the input element's intrinsic width.
                      style={{
                        fieldSizing: "content",
                        // Narrower floor on phones — the desktop minimum plus
                        // the ✓/× buttons overflow a phone-width header row.
                        minWidth: narrow ? 120 : 200,
                        maxWidth: 480,
                        color: "var(--fg)",
                        background: "var(--bg-sunken)",
                        border: "var(--hairline) solid var(--border)",
                        borderRadius: "var(--radius-input)",
                        padding: "var(--sp-0_5) var(--sp-1_5)",
                      }}
                    />
                    <button
                      type="button"
                      onClick={commitRename}
                      disabled={renameMut.isPending}
                      title="Save"
                      className="inline-flex items-center"
                      style={{ color: "var(--primary)", padding: 2 }}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenaming(false)}
                      disabled={renameMut.isPending}
                      title="Cancel"
                      className="inline-flex items-center"
                      style={{ color: "var(--fg-3)", padding: 2 }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      // Pre-fill with `topic` only (the existing manual
                      // override). When `topic` is null, leave the input
                      // empty so the auto-title shown as placeholder
                      // signals "type to override, leave blank to keep
                      // tracking the first message". A no-op commit thus
                      // sends `null` to the server (clearing topic = stay
                      // in auto-title mode), not the auto-title string —
                      // which would have locked the title against future
                      // first-message edits.
                      setRenameDraft(chatDetail?.topic ?? "");
                      setRenaming(true);
                    }}
                    title="Click to rename"
                    className="min-w-0 truncate text-subtitle font-semibold text-left"
                    style={{
                      color: "var(--fg)",
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                    }}
                  >
                    {chatDetail?.title ?? "…"}
                  </button>
                )}
                <EntityLink metadata={chatDetail?.metadata} />
                {/* Chat description (running work summary) is NOT shown in the
                    header. It lives in the pinned summary between this
                    header and the message stream (rendered as markdown).
                    Read-only on the web — written by the owning agent via
                    `chat update --description`. */}
              </div>
              {/* Trial surface hides the entire audience/details cluster
                  (participant stats, add participant, chat-details toggle) —
                  the trial is a pure conversation with no side rail. */}
              {!isTrial &&
                (narrow ? (
                  <>
                    <MessageFilterControl
                      candidateIds={filterCandidateIds}
                      activeAgentId={filterAgentId}
                      agentIdentity={chatScopedAgentIdentity}
                      onSelect={setMessageFilter}
                    />
                    <button
                      type="button"
                      onClick={toggleSidebar}
                      aria-label={
                        detailsOpen
                          ? useMobileDetailsSheet
                            ? "Hide chat details"
                            : "Hide chat options"
                          : useMobileDetailsSheet
                            ? "Show chat details"
                            : "Show chat options"
                      }
                      aria-expanded={detailsOpen}
                      aria-pressed={detailsOpen}
                      title={
                        detailsOpen
                          ? useMobileDetailsSheet
                            ? "Hide chat details"
                            : "Hide chat options"
                          : useMobileDetailsSheet
                            ? "Show chat details"
                            : "Show chat options"
                      }
                      className="inline-flex shrink-0 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        width: 32,
                        height: 32,
                        border: 0,
                        background: detailsOpen ? "var(--bg-sunken)" : "transparent",
                        borderRadius: "var(--radius-input)",
                        color: detailsOpen ? "var(--fg)" : "var(--fg-3)",
                        cursor: "pointer",
                      }}
                    >
                      <PanelRight size={17} strokeWidth={2.25} />
                    </button>
                  </>
                ) : (
                  <>
                    {/* Audience — compact stats icon + quick-add icon. Replaces
              the previous chip-row, which one-shot the panel width once
              chats grew past three participants. Stats icon shows count
              + hover popover with full name list; the quick-add icon
              opens the same dropdown the sidebar's "+ Add participant"
              uses (shared backend mutation, single one-way-door notice). */}
                    <ParticipantsStats
                      participants={chatDetail?.participants ?? []}
                      chatId={chatId}
                      agentIdentity={chatScopedAgentIdentity}
                      onOpen={() => setSidebarByUser(true)}
                    />
                    {/* Vertical divider splits "look" (avatar strip = identity +
                  state) from "do" (add / open details). Keeps the four
                  icons from reading as one undifferentiated cluster. */}
                    <span
                      aria-hidden="true"
                      className="shrink-0"
                      style={{
                        width: "var(--hairline)",
                        height: "var(--sp-4)",
                        background: "var(--border)",
                        marginLeft: "var(--sp-1)",
                        marginRight: "var(--sp-1)",
                      }}
                    />
                    {readOnly ? null : (
                      <AddParticipantDropdown
                        variant="icon"
                        chatId={chatId}
                        participantIds={chatDetail?.participants?.map((p) => p.agentId) ?? [agentId]}
                        onAdded={() => queryClient.invalidateQueries({ queryKey: ["chat-detail", chatId] })}
                      />
                    )}
                    <MessageFilterControl
                      candidateIds={filterCandidateIds}
                      activeAgentId={filterAgentId}
                      agentIdentity={chatScopedAgentIdentity}
                      onSelect={setMessageFilter}
                    />
                    {/* Chat details toggle — opens the right rail (Participants /
              GitHub / Chat actions). Sits at the panel's far right,
              mirroring the rail's position. The PanelRight glyph is the
              panel-toggle convention (Linear / Notion / VS Code); the same
              glyph renders in both states — pressed styling (sunken
              background + darker foreground) carries the open/closed state.
              An ellipsis is reserved for overflow-action menus (see
              row-actions-menu.tsx), so it would mislead here. */}
                    <button
                      type="button"
                      onClick={toggleSidebar}
                      aria-label={detailsOpen ? "Hide chat details" : "Show chat details"}
                      aria-expanded={detailsOpen}
                      aria-pressed={detailsOpen}
                      title={detailsOpen ? "Hide chat details" : "Show chat details"}
                      className="inline-flex shrink-0 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        width: 28,
                        height: 28,
                        border: 0,
                        background: detailsOpen ? "var(--bg-sunken)" : "transparent",
                        borderRadius: "var(--radius-input)",
                        color: detailsOpen ? "var(--fg)" : "var(--fg-3)",
                        cursor: "pointer",
                      }}
                    >
                      <PanelRight size={16} strokeWidth={2.25} />
                    </button>
                  </>
                ))}
            </div>
          </div>

          {useMobileDetailsSheet ? null : (
            <ChatSummary
              chatId={chatId}
              description={chatDetail?.description ?? null}
              descriptionUpdatedAt={chatDetail?.descriptionUpdatedAt ?? null}
              lastReadAt={chatDetail?.lastReadAt ?? null}
              freshnessReady={!chatDetailFetching && chatDetail?.id === chatId}
              scrollContainerRef={scrollContainerRef}
              overlayContainerRef={overlayContainerRef}
            />
          )}

          {chatDetail?.engagementStatus === CHAT_ENGAGEMENT_STATUSES.DELETED && (
            <div
              className="shrink-0 flex items-center"
              style={{
                gap: "var(--sp-2)",
                padding: "var(--sp-1_5) var(--sp-6)",
                background: "var(--bg-sunken)",
                borderBottom: "var(--hairline) solid var(--border-faint)",
                color: "var(--fg-2)",
              }}
            >
              <span className="text-body" style={{ flex: 1 }}>
                This chat is deleted and won't appear in your conversation list.
              </span>
              <button
                type="button"
                disabled={restoreMut.isPending}
                onClick={() => restoreMut.mutate()}
                className="text-body"
                style={{
                  padding: "var(--sp-0_5) var(--sp-2)",
                  border: "var(--hairline) solid var(--border)",
                  borderRadius: "var(--radius-input)",
                  background: "var(--bg-raised)",
                  color: "var(--fg)",
                  cursor: restoreMut.isPending ? "default" : "pointer",
                  opacity: restoreMut.isPending ? 0.6 : 1,
                }}
              >
                {restoreMut.isPending ? "Restoring…" : "Restore"}
              </button>
            </div>
          )}

          {/* Pair-filter notice: whenever the timeline is narrowed to one
          conversation the banner says so and offers the way back, so a
          filtered view can never be mistaken for the full history. The
          transient (`?focus=`) variant additionally says the view resets on
          the next visit — it wasn't an explicit choice. */}
          {filterAgentId ? (
            <div
              data-message-filter-banner
              className="shrink-0 flex items-center"
              style={{
                gap: "var(--sp-2)",
                padding: "var(--sp-1_5) var(--sp-6)",
                background: "var(--bg-sunken)",
                borderBottom: "var(--hairline) solid var(--border-faint)",
                color: "var(--fg-2)",
              }}
            >
              <ListFilter aria-hidden size={14} strokeWidth={2.25} style={{ flexShrink: 0, color: "var(--fg-3)" }} />
              <span className="text-body" style={{ flex: 1 }}>
                {/* An unresolvable id (hand-edited URL, identity map gap) falls
                    back to neutral copy rather than leaking a raw UUID. */}
                Showing your conversation with{" "}
                {chatScopedAgentName(filterAgentId) === filterAgentId
                  ? "this agent"
                  : chatScopedAgentName(filterAgentId)}
                {hiddenByFilter > 0
                  ? ` · ${hiddenByFilter} ${hiddenByFilter === 1 ? "message" : "messages"} hidden`
                  : ""}
                {focusAgentId ? " · temporary view" : ""}
                {focusContextMissing ? (
                  <span style={{ display: "block", color: "var(--fg-3)" }}>
                    This question is older than the loaded history — the conversation before it isn’t shown.
                  </span>
                ) : null}
                {focusWindowFailed ? (
                  <span data-focus-window-error style={{ display: "block", color: "var(--state-error)" }}>
                    Earlier chat could not be loaded.{" "}
                    <button
                      type="button"
                      onClick={() => void focusWindowQuery.refetch()}
                      className="text-body"
                      style={{
                        padding: 0,
                        border: 0,
                        background: "transparent",
                        color: "inherit",
                        textDecoration: "underline",
                        cursor: "pointer",
                      }}
                    >
                      Retry
                    </button>
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => setMessageFilter(null)}
                className="text-body"
                style={{
                  padding: "var(--sp-0_5) var(--sp-2)",
                  border: "var(--hairline) solid var(--border)",
                  borderRadius: "var(--radius-input)",
                  background: "var(--bg-raised)",
                  color: "var(--fg)",
                  cursor: "pointer",
                }}
              >
                Show all messages
              </button>
            </div>
          ) : null}

          {/* Timeline region. Outer `relative flex-col` wrapper exists solely
          as the containing block for the floating pill — putting `position:
          relative` on the scroll container itself let the pill drift mid-list
          in some browsers (PR 286 manual sign-off rev 8). The wrapper sizes to
          the same bounds as the scroll viewport (single `flex-1` child + own
          `min-h-0`), so `absolute; bottom: var(--sp-3)` lands at the visible
          bottom of the chat panel regardless of scroll position.

          Scroll viewport stays full-width so the scrollbar hugs the panel's
          right edge — pushing it inward would float the column. Reading column
          inside is capped via `maxWidth` and centered to align with the
          composer below into one vertical thread. Side padding is sp-4 on the
          phone surface and sp-6 elsewhere. */}
          <ChatTimeline
            mobile={presentation === "mobile"}
            currentState={
              useMobileDetailsSheet ? (
                <MobileCurrentStateCard
                  description={chatDetail?.description ?? null}
                  descriptionUpdatedAt={chatDetail?.descriptionUpdatedAt ?? null}
                  lastReadAt={chatDetail?.lastReadAt ?? null}
                />
              ) : null
            }
            itemCount={itemCount}
            visibleItems={visibleItems}
            hiddenByBlock={hiddenByBlock}
            readOnly={readOnly}
            isTrial={isTrial}
            scrollContainerRef={scrollContainerRef}
            overlayContainerRef={overlayContainerRef}
            messagesEndRef={messagesEndRef}
            defaultWorkgroupOpen={chatDetail?.type === "direct"}
            agentNameFn={chatScopedAgentName}
            clientIdForAgent={clientIdForAgent}
            ownsClient={ownsClient}
            agentAvatarFn={agentAvatar}
            agentColorTokenFn={agentColorToken}
            myAgentId={myAgentId}
            chatId={chatId}
            agents={(chatDetail?.participants ?? []).filter((p) => p.type !== "human")}
            mentionParticipants={renderMentionParticipants}
            dockRequestId={dockRequestId}
            gapAfterMessageId={gapAfterMessageId}
            firstNewItemIdx={firstNewItemIdx}
            dividerRef={dividerRef}
            pillCount={pillCount}
            onPillClick={onPillClick}
            orientationContinuing={sendMut.isPending}
            orientationLifecycleCompleted={orientationLifecycleCompleted}
            orientationHidden={orientationHidden}
            onOrientationContinue={continueOnboardingOrientation}
          />

          {/* Input. Outer band keeps full-width border-top + side padding so
          the composer separator continues the panel's edge-to-edge frame.
          Composer card inside is capped via `maxWidth` and centered, so it
          aligns vertically with the timeline column above — eye tracks
          from last message into textarea without a horizontal jump
          (Slack / ChatGPT / Linear DM all do this). On phones, the
          bottom padding extends past `env(safe-area-inset-bottom)` so
          the home-indicator doesn't overlap the send button. */}
          {
            <div
              ref={composerFooterRef}
              className="shrink-0"
              data-chat-composer-footer
              style={{
                paddingTop: "var(--sp-2_5)",
                paddingInline: presentation === "mobile" ? "var(--sp-4)" : "var(--sp-6)",
                paddingBottom: "calc(var(--sp-3) + env(safe-area-inset-bottom, 0))",
              }}
            >
              <div style={{ maxWidth: "clamp(55rem, 75%, 70rem)", margin: "0 auto", width: "100%" }}>
                {!readOnly && chatTokenUsage && chatProcessedTokens > 0 ? (
                  <div
                    className="mono text-caption"
                    style={{ color: "var(--fg-4)", padding: "0 var(--sp-0_5) var(--sp-1)" }}
                    title={formatTokenUsageTitle(chatTokenUsage)}
                  >
                    {formatTokenCount(chatProcessedTokens)} processed tokens in this chat
                  </div>
                ) : null}
                {/* Live status is view-only awareness, so watchers keep the
                    same stable “what are agents doing?” entry as participants.
                    Reply controls below remain gated by `readOnly`. */}
                <ComposeStatusBar
                  chatId={chatId}
                  agents={(chatDetail?.participants ?? []).filter((p) => p.type !== "human")}
                  fallbackFocusRef={
                    askOverlayActive
                      ? blockedComposerRef
                      : readOnly
                        ? readOnlyComposerRef
                        : inspectAskMode && openRequestCount > 0
                          ? inspectComposerRef
                          : textareaRef
                  }
                />
                {askOverlayActive ? (
                  <div
                    ref={blockedComposerRef}
                    tabIndex={-1}
                    data-ask-blocked-composer
                    className="composer-card flex items-center"
                    style={{
                      gap: "var(--sp-3)",
                      minHeight: composerMobile ? 52 : 46,
                      padding: "var(--sp-2_5) var(--sp-3)",
                      border: "var(--hairline) solid var(--border)",
                      background: "var(--bg-raised)",
                      color: "var(--fg-3)",
                    }}
                  >
                    <span aria-hidden className="mono">
                      ?
                    </span>
                    <span className="text-body">Answer the question above to continue this chat.</span>
                  </div>
                ) : readOnly ? (
                  <div
                    ref={readOnlyComposerRef}
                    tabIndex={-1}
                    className="composer-card flex items-center"
                    style={{
                      gap: "var(--sp-3)",
                      padding: "var(--sp-2) var(--sp-3)",
                      border: "var(--hairline) solid var(--border)",
                      // Raised surface (`--bg-raised`) so the slot reads as a
                      // distinct input card lifted above the timeline (`--bg`),
                      // sharing the header chrome's surface. Mirrors the editable
                      // composer below so the read-only state shares its footprint.
                      background: "var(--bg-raised)",
                    }}
                  >
                    <Eye className="h-4 w-4 shrink-0" style={{ color: "var(--fg-3)" }} />
                    <div className="flex-1 min-w-0">
                      <div className="text-body" style={{ color: "var(--fg-2)" }}>
                        You're watching this chat — read-only.
                      </div>
                      {joinAction?.error && (
                        <div className="mono text-label" style={{ color: "var(--state-error)", marginTop: 2 }}>
                          {joinAction.error}
                        </div>
                      )}
                    </div>
                    {joinAction && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        onClick={joinAction.onJoin}
                        disabled={joinAction.joining}
                      >
                        {joinAction.joining ? "Joining…" : "Join to reply"}
                      </Button>
                    )}
                  </div>
                ) : inspectAskMode && openRequestCount > 0 ? (
                  <button
                    ref={(el) => {
                      inspectComposerRef.current = el;
                    }}
                    type="button"
                    data-inspect-ask-composer
                    onClick={reopenAskTakeover}
                    className="composer-card flex w-full items-center text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      gap: "var(--sp-3)",
                      minHeight: composerMobile ? 52 : 46,
                      padding: "var(--sp-2_5) var(--sp-3)",
                      border: "var(--hairline) solid var(--border)",
                      background: "var(--bg-raised)",
                      color: "var(--fg-2)",
                    }}
                  >
                    <span
                      aria-hidden
                      className="mono inline-flex shrink-0 items-center justify-center"
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: "var(--radius-full)",
                        background: "var(--state-needs-you)",
                        color: "var(--primary-on)",
                      }}
                    >
                      ?
                    </span>
                    <span className="text-body flex-1">
                      {openRequestCount === 1 ? "1 pending question" : `${openRequestCount} pending questions`}
                    </span>
                    <span className="text-label" style={{ color: "var(--fg-4)" }}>
                      Open
                    </span>
                  </button>
                ) : composerLockedNoRecipient ? (
                  <div
                    className="composer-card"
                    role="status"
                    data-composer-state="no-recipient"
                    style={{
                      border: "var(--hairline) solid var(--border)",
                      background: "var(--bg-raised)",
                      padding: "var(--sp-3)",
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      // Always cancel navigation / open-as-file before no-op.
                      e.preventDefault();
                    }}
                  >
                    <div className="text-body" style={{ color: "var(--fg-3)" }}>
                      {SELF_ONLY_COMPOSER_PLACEHOLDER}
                    </div>
                    {draft.trim().length > 0 || pendingAttachments.length > 0 ? (
                      <div className="text-caption" style={{ color: "var(--fg-4)", marginTop: "var(--sp-1)" }}>
                        Your draft is kept until you add someone.
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <>
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target for image upload */}
                    <div
                      className="composer-card composer-input"
                      // Phone-only: flatten the card's top corners while a picker
                      // panel (mention or slash) is docked flush above it so the two
                      // read as one welded surface (see
                      // `.composer-card[data-picker-open]` in index.css). Gated via
                      // composerPickerVisible on `!isTrial`: trial keeps the slash
                      // hook live but renders no panel, so a trial `/` must not weld
                      // an empty input.
                      data-picker-open={
                        composerPickerVisible({
                          isTrial,
                          mentionOpen: mention.trigger != null,
                          slashOpen: slash.trigger != null,
                        })
                          ? "true"
                          : undefined
                      }
                      style={{
                        position: "relative",
                        border: "var(--hairline) solid var(--border)",
                        // Raised surface (`--bg-raised`) lifts the composer above
                        // the timeline (`--bg`) so it reads as a focused input card
                        // rather than blending into the page; the hairline border
                        // still defines its edge. Radius lives in `.composer-card`.
                        background: "var(--bg-raised)",
                      }}
                      onDragOver={(e) => (isTrial ? undefined : e.preventDefault())}
                      onDrop={(e) => {
                        // Always preventDefault before any early return so a drop
                        // cannot navigate the tab / open the file.
                        if (isTrial) return;
                        e.preventDefault();
                        addFiles(Array.from(e.dataTransfer.files));
                      }}
                    >
                      {/* Group-mention tip bubble: a transient popover anchored
                          above the send button, shown only on a blocked send
                          attempt (`flashMentionTip`). Opens upward (the composer
                          hugs the screen bottom, so a hint below it would be off
                          screen), points at the send button, and auto-dismisses.
                          `pointer-events: none` so it never eats a click/keystroke
                          that would resolve the block. */}
                      {mentionTip !== "hidden" && mentionTipChatId.current === chatId && (
                        <div
                          role="status"
                          className={mentionTip === "out" ? "mention-tip mention-tip-out" : "mention-tip"}
                          style={{
                            position: "absolute",
                            right: 8,
                            // Floats just above the send button, which points the
                            // arrow at it. The send cluster sits higher on mobile
                            // (larger button in the flow-row toolbar) than in the
                            // desktop overlay strip, so lift the tip to match.
                            bottom: composerMobile ? 52 : 44,
                            zIndex: 5,
                            pointerEvents: "none",
                            maxWidth: "calc(100% - var(--sp-4))",
                            display: "flex",
                            alignItems: "center",
                            gap: "var(--sp-1_5)",
                            padding: "var(--sp-1_5) var(--sp-2_5)",
                            borderRadius: "var(--radius-panel)",
                            border: "var(--hairline) solid var(--border-strong)",
                            background: "var(--bg-raised)",
                            boxShadow: "var(--shadow-md)",
                            color: "var(--fg)",
                          }}
                        >
                          <span className="text-label">@mention someone, or no one gets this</span>
                          <span className="mention-tip-arrow" aria-hidden="true" />
                        </div>
                      )}
                      {/* Attachment preview area — above textarea. Images render
                          as thumbnails; documents/files render as FileChips. */}
                      {pendingAttachments.length > 0 && (
                        <div
                          className="flex items-center"
                          style={{ gap: 6, padding: "var(--sp-1_5) var(--sp-2_5) 0", overflowX: "auto" }}
                        >
                          {pendingAttachments.map((att) =>
                            att.kind === "image" && att.previewUrl ? (
                              <div
                                key={att.id}
                                style={{
                                  position: "relative",
                                  flexShrink: 0,
                                  borderRadius: 4,
                                  border: "var(--hairline) solid var(--border)",
                                  overflow: "hidden",
                                }}
                              >
                                <img
                                  src={att.previewUrl}
                                  alt={att.file.name}
                                  style={{ height: 32, width: "auto", display: "block", objectFit: "cover" }}
                                />
                                <button
                                  type="button"
                                  onClick={() => removeAttachment(att.id)}
                                  aria-label={`Remove ${att.file.name}`}
                                  style={{
                                    position: "absolute",
                                    top: 1,
                                    right: 1,
                                    // Mobile: bump the corner × so it's tappable;
                                    // kept modest so it doesn't swamp the small
                                    // thumbnail. Desktop stays smaller.
                                    width: composerMobile ? 20 : 14,
                                    height: composerMobile ? 20 : 14,
                                    borderRadius: "50%",
                                    background: "var(--color-overlay-scrim)",
                                    border: "none",
                                    color: "var(--bg-raised)",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    cursor: "pointer",
                                    padding: 0,
                                  }}
                                >
                                  <X className={composerMobile ? "h-3 w-3" : "h-2 w-2"} />
                                </button>
                              </div>
                            ) : (
                              <FileChip
                                key={att.id}
                                filename={att.file.name}
                                trailing={
                                  <button
                                    type="button"
                                    onClick={() => removeAttachment(att.id)}
                                    aria-label={`Remove ${att.file.name}`}
                                    style={{
                                      // Mobile: a roomier tap target on the file chip's
                                      // remove ×; desktop stays small.
                                      width: composerMobile ? 26 : 14,
                                      height: composerMobile ? 26 : 14,
                                      borderRadius: "50%",
                                      background: "var(--color-overlay-scrim)",
                                      border: "none",
                                      color: "var(--bg-raised)",
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "center",
                                      cursor: "pointer",
                                      padding: 0,
                                    }}
                                  >
                                    <X className={composerMobile ? "h-3.5 w-3.5" : "h-2 w-2"} />
                                  </button>
                                }
                              />
                            ),
                          )}
                        </div>
                      )}
                      <div style={{ position: "relative" }}>
                        {/* No mention / slash-command autocomplete on the trial
                            surface (single agent, controlled conversation). */}
                        {!isTrial && (
                          <>
                            <MentionAutocompletePopover
                              trigger={mention.trigger}
                              results={mention.results}
                              highlightIndex={mention.highlightIndex}
                              anchorRef={textareaRef}
                              onPick={mention.pick}
                            />
                            <SlashCommandPopover
                              trigger={slash.trigger}
                              results={slash.results}
                              highlightIndex={slash.highlightIndex}
                              mentionedAgent={slash.mentionedAgent}
                              anchorRef={textareaRef}
                              onPick={slash.pick}
                            />
                          </>
                        )}
                        {/* Mirror layer painting `@<participant>` chips behind
                          the textarea. Typography (`text-subtitle font-normal`)
                          is copied from the textarea's className so glyphs
                          align character-for-character; padding / sizing
                          must match the textarea's inline style below. */}
                        <MentionHighlightOverlay
                          value={mentionComposer.displayText}
                          participants={mentionParticipants}
                          tokens={mentionComposer.tokens}
                          textareaRef={textareaRef}
                          chipClassName="mention-text"
                          mirrorStyle={{
                            // Bottom padding tracks the textarea: on mobile the
                            // toolbar leaves the textarea's padding strip, so both
                            // drop to a symmetric inset and stay glyph-aligned.
                            padding: composerMobile
                              ? "var(--sp-2_25) var(--sp-3)"
                              : "var(--sp-2_25) var(--sp-3) var(--sp-7_5)",
                            // Tracks the textarea, which the mobile zoom guard
                            // (index.css) raises to the iOS no-zoom floor on
                            // phone widths; reading the same var keeps mirror
                            // glyphs aligned there.
                            fontSize: "var(--composer-font-size)",
                            lineHeight: "var(--text-subtitle--line-height)",
                            letterSpacing: "var(--text-subtitle--letter-spacing)",
                            // Textarea is `font-normal` (400) which overrides
                            // the token's 600. Match it so character-width
                            // metrics line up with the textarea, otherwise
                            // chips would drift left of the textarea glyphs.
                            fontWeight: 400,
                            boxSizing: "border-box",
                          }}
                        />
                        <textarea
                          ref={textareaRef}
                          value={mentionComposer.displayText}
                          onChange={(e) => {
                            autoPrimedDraftRef.current = false;
                            // Token-model edit: adjusts mention tokens through
                            // the diff and persists the canonical `@<name>`
                            // form into `draft` (see useMentionComposer).
                            mentionComposer.handleInput(e.target.value);
                            setCursor(e.target.selectionStart ?? e.target.value.length);
                            // Dismiss a stale upload error (e.g. the "no @mention"
                            // hint) the moment the user starts fixing it. Mirrors
                            // the unconditional clears in `addFiles` / `removeAttachment`
                            // — React bails on identical setState so the null→null
                            // case is free.
                            setUploadError(null);
                            // Same rationale for the mention tip: the user is
                            // actively editing, so dismiss it early.
                            dismissMentionTip();
                          }}
                          onSelect={(e) => {
                            setCursor(e.currentTarget.selectionStart ?? mentionComposer.displayText.length);
                          }}
                          onFocus={() => {
                            // Group / about-to-be-group chats: prime the input with `@`
                            // on focus so the autocomplete pops the recipient list right
                            // away — matches the proposal §2 "must choose a receiver
                            // before typing" UX. Once-per-chat (focusPrimedRef): we
                            // don't want to re-stamp `@` after the user has cleared
                            // their draft and tabbed away/back; that would constantly
                            // fight the user when they're trying to write a fresh
                            // empty message without addressing anyone (e.g. paste over).
                            // While a question is docked, priming is skipped — the
                            // asker is the default recipient (same gate that lifts
                            // `sendBlockedByMentionGate`), so stamping `@` would fight
                            // the dock contract as the user starts a free-text answer.
                            if (
                              // Trial never primes `@` on focus (single agent, no
                              // mention) — explicit rather than relying on the
                              // single-speaker requiresMention=false coincidence.
                              isTrial ||
                              !shouldPrimeMentionOnFocus({
                                requiresMention,
                                dockActive: dockRequest != null,
                                alreadyPrimed: focusPrimedRef.current,
                                draftLength: draft.length,
                                mentionCandidateCount: mentionCandidates.length,
                              })
                            ) {
                              return;
                            }
                            focusPrimedRef.current = true;
                            autoPrimedDraftRef.current = true;
                            mentionComposer.replaceDisplay("@");
                            setCursor(1);
                            requestAnimationFrame(() => {
                              const el = textareaRef.current;
                              if (!el) return;
                              el.setSelectionRange(1, 1);
                            });
                          }}
                          onPaste={(e) => {
                            // No image attachments on the trial surface — let text
                            // paste fall through to the default handler.
                            if (isTrial) return;
                            const files = Array.from(e.clipboardData.files);
                            if (files.length > 0) {
                              e.preventDefault();
                              addFiles(files);
                            }
                          }}
                          placeholder={
                            landingCampaignChatLocked
                              ? LANDING_TRIAL_CHAT_ENDED_PLACEHOLDER
                              : isTrial
                                ? // Trial: a single-agent, controlled conversation — no
                                  // slash commands or @mention (one agent), so the
                                  // placeholder is just the plain message prompt.
                                  `Message @${displayName}`
                                : orientationComposerTargetName && !requiresMention
                                  ? onboardingOrientationComposerPlaceholder(orientationComposerTargetName)
                                  : requiresMention
                                    ? // Group chat: the placeholder carries the rule (this
                                      // is the calm, always-there teaching surface). It
                                      // shows only while empty; once the user types it's
                                      // gone, and the tip bubble covers a blocked send.
                                      "In a group, @mention who this is for"
                                    : composerMobile
                                      ? // Mobile: drop the desktop keyboard-shortcut
                                        // teaching text — `/` and `@` live in the
                                        // toolbar and there's no keyboard hint to give
                                        // on a touch surface. Keep it to the bare prompt.
                                        `Message @${displayName}`
                                      : `Message @${displayName}  ·  / for commands  ·  @ to mention`
                          }
                          // The auto-resize hook measures `scrollHeight` after
                          // `height:auto`, which reverts the box to this `rows` count —
                          // so `rows` (not just min-height) sets the empty resting
                          // height. Mobile rests at one line; desktop keeps two.
                          rows={composerMobile ? 1 : 2}
                          onKeyDown={(e) => {
                            // Skip while an IME is composing so Enter confirms the
                            // candidate instead of sending / picking a mention.
                            if (e.nativeEvent.isComposing) return;
                            // Trial: no slash commands / mention autocomplete, so `/` and
                            // `@` type literally and Enter always sends.
                            if (!isTrial) {
                              // Atomic mention deletion: a collapsed caret flush
                              // against a committed mention removes the whole
                              // token (Backspace at its end / Delete at its
                              // start) instead of sawing one character off the
                              // display label and silently breaking the route.
                              if (e.key === "Backspace" || e.key === "Delete") {
                                const el = textareaRef.current;
                                if (el && el.selectionStart === el.selectionEnd) {
                                  const removed = mentionComposer.deleteTokenAtCaret(
                                    el.selectionStart ?? cursor,
                                    e.key === "Backspace" ? "back" : "forward",
                                  );
                                  if (removed) {
                                    e.preventDefault();
                                    setCursor(removed.cursor);
                                    // The native deletion was preventDefaulted,
                                    // so the DOM selection still points at the
                                    // pre-delete caret — re-pin it after React
                                    // commits the shortened value.
                                    requestAnimationFrame(() => {
                                      const ta = textareaRef.current;
                                      if (!ta) return;
                                      ta.setSelectionRange(removed.cursor, removed.cursor);
                                    });
                                    return;
                                  }
                                }
                              }
                              // Slash command popover handles navigation keys when active.
                              // Sits before mention so `/`-typed draft never falls through to
                              // mention-autocomplete (the trigger predicates are disjoint, but
                              // ordering documents intent).
                              if (slash.handleKey(e)) return;
                              // Mention autocomplete gets next crack: when the caret is
                              // inside an active `@trigger` (typed, pasted, or pre-existing),
                              // Enter/Tab/Arrows/Escape drive the popover instead of
                              // sending or moving the cursor.
                              if (mention.handleKey(e)) return;
                            }
                            // Mobile soft keyboards have no Shift+Enter, so Enter
                            // inserts a newline; sending is the button only. Desktop
                            // keeps Enter-to-send. Popover key handling above still
                            // claims Enter first (pick a mention / command).
                            if (!composerMobile && e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              handleSend();
                            }
                          }}
                          disabled={
                            landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading
                          }
                          className="mention-composer-textarea w-full outline-none text-subtitle font-normal placeholder:text-muted-foreground"
                          style={{
                            // Mobile: the toolbar is a flow row below, not an overlay
                            // inside the textarea, so the padding is symmetric (no
                            // tall bottom strip) and the box rests at one line and
                            // auto-grows. Desktop keeps the 2-line contract + bottom
                            // strip that houses the absolute toolbar.
                            padding: composerMobile
                              ? "var(--sp-2_25) var(--sp-3)"
                              : "var(--sp-2_25) var(--sp-3) var(--sp-7_5)",
                            background: "transparent",
                            border: "none",
                            // `rows={2}` alone won't survive the auto-resize hook:
                            // useLayoutEffect immediately sets `height = scrollHeight`,
                            // which collapses an empty textarea to ~1 line and
                            // breaks chat-view's pre-auto-grow 2-line contract.
                            // CSS `min-height` is a hard floor that wins over the
                            // hook's inline `height`, so we restate the starting
                            // size here. Cap at 10.5rem (~8 visible lines) so long
                            // pastes scroll inside instead of pushing the footer
                            // toolbar off-screen.
                            minHeight: composerMobile
                              ? "calc(1lh + var(--sp-2_25) + var(--sp-2_25))"
                              : "calc(2lh + var(--sp-2_25) + var(--sp-7_5))",
                            maxHeight: "10.5rem",
                            overflowY: "auto",
                            resize: "none",
                            // Text is rendered by `<MentionHighlightOverlay>`
                            // behind the textarea; here we only need to keep
                            // the caret and selection visible. `caretColor`
                            // restores the cursor that `color: transparent`
                            // would otherwise hide. Selection alpha picks up
                            // the browser's default highlight band, which
                            // remains visible over the overlay glyphs.
                            color: "transparent",
                            caretColor: "var(--fg)",
                            // The overlay is `position: absolute` and DOM-
                            // ordered before this textarea, so by default it
                            // paints in front of the textarea's static
                            // (caret) layer — which would hide the caret
                            // even though the text itself is transparent.
                            // Promoting the textarea to its own stacking
                            // context lifts the caret above the overlay.
                            position: "relative",
                            zIndex: 1,
                          }}
                        />
                      </div>
                      <div
                        className="flex items-center justify-between text-caption"
                        style={
                          composerMobile
                            ? {
                                // Mobile: a normal flow row below the textarea — no
                                // overlay, so it can't overlap text and its larger tap
                                // targets don't have to fit inside a thin strip. Top
                                // padding trims because the textarea's own bottom
                                // padding already sits above.
                                padding: "0 var(--sp-1) var(--sp-1)",
                                color: "var(--fg-4)",
                              }
                            : {
                                position: "absolute",
                                bottom: 6,
                                left: 10,
                                right: 10,
                                color: "var(--fg-4)",
                                // This toolbar sits inside the textarea's bottom-padding
                                // strip (`--sp-7_5`). The textarea above carries
                                // `zIndex: 1` (caret-over-overlay fix), which would
                                // otherwise hit-test ABOVE this z-auto row — the
                                // buttons stay visible through the textarea's
                                // transparent background but every click lands on the
                                // textarea instead (send/@/attach appear dead; only
                                // Enter works). Stack the toolbar higher so it gets
                                // pointer events back.
                                zIndex: 2,
                              }
                        }
                      >
                        {/* Trial: no @mention / attach affordances — just type + send. */}
                        {!isTrial && (
                          <span className="mono flex items-center" style={{ gap: composerMobile ? 2 : 10 }}>
                            <button
                              type="button"
                              onClick={() => {
                                // Insert `@` at the cursor (or replace the current selection)
                                // and re-focus. The mention autocomplete will pick it up
                                // from the resulting `value`/`cursor` state — same path as
                                // typing `@` directly. Mirrors the Slack
                                // explicit-button affordance for users who don't know the
                                // keyboard trick.
                                const el = textareaRef.current;
                                if (!el) return;
                                const text = mentionComposer.displayText;
                                const start = el.selectionStart ?? text.length;
                                const end = el.selectionEnd ?? start;
                                const next = `${text.slice(0, start)}@${text.slice(end)}`;
                                autoPrimedDraftRef.current = false;
                                mentionComposer.replaceDisplay(next);
                                setCursor(start + 1);
                                requestAnimationFrame(() => {
                                  el.focus();
                                  el.setSelectionRange(start + 1, start + 1);
                                });
                              }}
                              disabled={
                                landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading
                              }
                              title="Mention an agent (or type @)"
                              style={{
                                background: "none",
                                border: "none",
                                cursor:
                                  landingCampaignChatLocked || sendMut.isPending || uploading
                                    ? "not-allowed"
                                    : "pointer",
                                color: "var(--fg-3)",
                                padding: 0,
                                display: "inline-flex",
                                alignItems: "center",
                                // Mobile: grow the tap target to the touch minimum
                                // (icon stays small, centered).
                                ...(composerMobile ? { width: 44, height: 44, justifyContent: "center" } : {}),
                              }}
                            >
                              <AtSign className={composerMobile ? "h-5 w-5" : "h-3.5 w-3.5"} />
                            </button>
                            <button
                              type="button"
                              onClick={() => fileInputRef.current?.click()}
                              disabled={
                                landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading
                              }
                              title="Attach file"
                              style={{
                                background: "none",
                                border: "none",
                                cursor:
                                  landingCampaignChatLocked || sendMut.isPending || uploading
                                    ? "not-allowed"
                                    : "pointer",
                                color: "var(--fg-3)",
                                padding: 0,
                                display: "inline-flex",
                                alignItems: "center",
                                // Mobile: grow the tap target to the touch minimum
                                // (icon stays small, centered).
                                ...(composerMobile ? { width: 44, height: 44, justifyContent: "center" } : {}),
                              }}
                            >
                              <Paperclip className={composerMobile ? "h-5 w-5" : "h-3.5 w-3.5"} />
                            </button>
                            <input
                              ref={fileInputRef}
                              type="file"
                              accept={COMPOSER_ACCEPT_ATTRIBUTE}
                              multiple
                              disabled={
                                landingCampaignChatLocked || composerLockedNoRecipient || sendMut.isPending || uploading
                              }
                              style={{ display: "none" }}
                              onChange={(e) => {
                                if (e.target.files) {
                                  addFiles(Array.from(e.target.files));
                                  e.target.value = "";
                                }
                              }}
                            />
                          </span>
                        )}
                        {/* `ml-auto` keeps the send cluster hard-right even when the
                            left @/attach cluster is gone (trial surface) — otherwise
                            `justify-between` with a single child left-aligns it. */}
                        <span className="flex items-center ml-auto" style={{ gap: 8 }}>
                          {uploading && (
                            <span className="mono text-caption" style={{ color: "var(--primary)" }}>
                              uploading…
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={handleSend}
                            // NOT `disabled` when only the mention is missing — a
                            // disabled button swallows the click and the tip never
                            // fires. `aria-disabled` still conveys the blocked
                            // state to assistive tech while keeping it clickable.
                            disabled={sendDisabled}
                            aria-disabled={sendBlockedByMentionGate || undefined}
                            title={
                              openRequestsMountFailed
                                ? "Couldn’t check for open questions"
                                : openRequestsUnverified
                                  ? "Checking for open questions"
                                  : composerLockedNoRecipient
                                    ? "Add a participant to send a message"
                                    : sendBlockedByMentionGate
                                      ? "@mention someone to send — a group message must address someone"
                                      : // On mobile Enter inserts a newline, so the button is
                                        // the only way to send — don't advertise the Enter shortcut.
                                        composerMobile
                                        ? "Send"
                                        : "Send (Enter)"
                            }
                            aria-label={
                              openRequestsMountFailed
                                ? "Send unavailable — couldn’t check for open questions"
                                : openRequestsUnverified
                                  ? "Checking for open questions"
                                  : "Send"
                            }
                            className={cn(
                              "inline-flex items-center justify-center transition-opacity",
                              sendDimmed && "opacity-40",
                              sendDisabled && "cursor-not-allowed",
                            )}
                            style={{
                              // Mobile: a 44-unit hit area to clear the touch minimum —
                              // this is the ONLY send path on mobile (Enter inserts a
                              // newline), so it must not fall below the floor. Desktop
                              // stays compact. Icon stays visually small either way.
                              width: composerMobile ? 44 : 28,
                              height: composerMobile ? 44 : 28,
                              borderRadius: composerMobile ? 12 : "var(--radius-input)",
                              background: "var(--fg)",
                              color: "var(--bg-raised)",
                              border: "none",
                            }}
                          >
                            <ArrowUp className={composerMobile ? "h-5 w-5" : "h-3.5 w-3.5"} strokeWidth={2.5} />
                          </button>
                        </span>
                      </div>
                    </div>
                    {openRequestsMountFailed && (
                      <div
                        data-open-requests-error
                        className="flex items-center justify-between"
                        style={{ padding: "var(--sp-1_5) var(--sp-0_5) 0" }}
                      >
                        <span className="mono text-label" role="status" style={{ color: "var(--fg-3)" }}>
                          Couldn’t check for open questions.
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => void openRequestsQuery.refetch()}
                        >
                          Retry
                        </Button>
                      </div>
                    )}
                    {(sendMut.isError || uploadError) && (
                      <p
                        className="mono text-label"
                        style={{
                          color: "var(--state-error)",
                          padding: "var(--sp-1_5) var(--sp-0_5) 0",
                        }}
                      >
                        {uploadError ?? (sendMut.error instanceof Error ? sendMut.error.message : "Failed to send")}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          }
        </div>
        {/* No chat-details right rail on the trial surface — a pure
            conversation. `!isTrial` also defends against a persisted
            `showSidebar=true` carried over from a prior non-trial session. */}
        {detailsOpen && !isTrial ? (
          narrow ? (
            useMobileDetailsSheet ? (
              <MobileChatDetailsSheet
                chatId={chatId}
                participants={chatDetail?.participants ?? []}
                participantsLoading={chatDetailLoading}
                managedByMe={managedByMeMap}
                onAdded={() => queryClient.invalidateQueries({ queryKey: ["chat-detail", chatId] })}
                readOnly={readOnly}
                onDismiss={() => setSidebarByUser(false)}
              />
            ) : (
              <>
                <button
                  type="button"
                  aria-label="Dismiss"
                  onClick={() => setSidebarByUser(false)}
                  className="absolute inset-0 z-20"
                  style={{ background: "var(--overlay-scrim)", border: 0, cursor: "default" }}
                />
                <div className="absolute top-0 bottom-0 right-0 z-30 flex" style={{ boxShadow: "var(--shadow-md)" }}>
                  <ChatRightSidebar
                    chatId={chatId}
                    participants={chatDetail?.participants ?? []}
                    participantsLoading={chatDetailLoading}
                    managedByMe={managedByMeMap}
                    onAdded={() => queryClient.invalidateQueries({ queryKey: ["chat-detail", chatId] })}
                    readOnly={readOnly}
                    width="min(88vw, 20rem)"
                  />
                </div>
              </>
            )
          ) : (
            <ChatRightSidebar
              chatId={chatId}
              participants={chatDetail?.participants ?? []}
              participantsLoading={chatDetailLoading}
              managedByMe={managedByMeMap}
              onAdded={() => queryClient.invalidateQueries({ queryKey: ["chat-detail", chatId] })}
              readOnly={readOnly}
            />
          )
        ) : null}
      </div>
    </div>
  );
  return (
    <GitlabInstanceOriginContext.Provider value={gitlabInstanceOrigin}>{body}</GitlabInstanceOriginContext.Provider>
  );
}

function MobileChatDetailsSheet({
  chatId,
  participants,
  participantsLoading,
  managedByMe,
  onAdded,
  readOnly,
  onDismiss,
}: {
  chatId: string;
  participants: ChatParticipantDetail[];
  participantsLoading: boolean;
  managedByMe: Map<string, boolean>;
  onAdded: () => void;
  readOnly: boolean;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => previousFocus?.focus();
  }, []);

  const onDialogKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable.item(0);
      const last = focusable.item(focusable.length - 1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [onDismiss],
  );

  return (
    <div className="absolute inset-0 z-30 flex items-end" data-mobile-chat-details-sheet-root>
      <button
        type="button"
        aria-label="Close chat details"
        onClick={onDismiss}
        className="absolute inset-0"
        style={{ background: "var(--overlay-scrim)", border: 0, cursor: "default" }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-chat-details-sheet-title"
        data-mobile-chat-details-sheet="true"
        onKeyDown={onDialogKeyDown}
        className="relative z-10 w-full overflow-hidden border-t shadow-[var(--shadow-md)] animate-in fade-in slide-in-from-bottom-4 duration-150"
        style={{
          maxHeight: "82vh",
          borderColor: "var(--border)",
          borderRadius: "var(--radius-dialog) var(--radius-dialog) 0 0",
          background: "var(--bg-raised)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div
          className="flex items-center"
          style={{
            gap: "var(--sp-3)",
            padding: "var(--sp-4) var(--sp-4) var(--sp-2)",
            borderBottom: "var(--hairline) solid var(--border-faint)",
          }}
        >
          <div className="min-w-0" style={{ flex: 1 }}>
            <h2 id="mobile-chat-details-sheet-title" className="text-mobile-title" style={{ margin: 0 }}>
              Chat details
            </h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close chat details"
            onClick={onDismiss}
            className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-input)] border transition-colors hover:bg-[var(--bg-hover)]"
            style={{ borderColor: "var(--border)", color: "var(--fg-3)" }}
          >
            <XIcon aria-hidden className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto" style={{ maxHeight: "calc(82vh - var(--sp-16))" }}>
          <ParticipantsSection
            chatId={chatId}
            participants={participants}
            participantsLoading={participantsLoading}
            managedByMe={managedByMe}
            onAdded={onAdded}
            readOnly={readOnly}
          />
          <GitHubSection chatId={chatId} variant="mobile" />
        </div>
      </div>
    </div>
  );
}

/**
 * Stacked-avatar participant strip in the chat header. Renders up to
 * `MAX_VISIBLE` participants as overlapping circular avatars; the remainder
 * collapses into a "+N" chip. Agent avatars carry a status dot in the
 * bottom-right corner (active / idle / suspended / errored), keying off
 * the same per-(agent, chat) session row the sidebar's AgentRow reads.
 *
 * Click any avatar — or the "+N" chip — opens the sidebar's Participants
 * section. Humans render without a dot since "running state" is an
 * agent-only concept here.
 */
const MAX_VISIBLE_AVATARS = 4;

/**
 * Header entry for the timeline pair filter. Renders nothing until the viewer
 * has at least one conversed-with agent to offer — an empty menu would be a
 * dead control. The trigger mirrors the details-toggle icon-button styling;
 * an active filter keeps the trigger visually pressed so the narrowed state
 * stays discoverable even when the banner has scrolled out of mind.
 */
function MessageFilterControl({
  candidateIds,
  activeAgentId,
  agentIdentity,
  onSelect,
}: {
  candidateIds: readonly string[];
  activeAgentId: string | null;
  agentIdentity: (uuid: string | null | undefined) => {
    name: string | null;
    displayName: string;
    avatarImageUrl: string | null;
    avatarColorToken: string | null;
  } | null;
  onSelect: (agentId: string | null) => void;
}) {
  if (candidateIds.length === 0) return null;
  const filterActive = activeAgentId !== null;

  const optionRow = (label: ReactNode, selected: boolean, onClick: () => void, key: string) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onClick}
      className="flex w-full items-center text-left text-body transition-colors hover:bg-[var(--bg-hover)]"
      style={{
        gap: "var(--sp-2)",
        padding: "var(--sp-1_5) var(--sp-2_5)",
        border: 0,
        borderRadius: "var(--radius-input)",
        background: "transparent",
        color: "var(--fg)",
        cursor: "pointer",
      }}
    >
      <span className="flex min-w-0 flex-1 items-center" style={{ gap: "var(--sp-2)" }}>
        {label}
      </span>
      {selected ? <Check aria-hidden className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--fg-2)" }} /> : null}
    </button>
  );

  return (
    <Popover
      align="end"
      panelAriaLabel="Filter messages"
      panelStyle={{
        minWidth: 220,
        padding: "var(--sp-1)",
        border: "var(--hairline) solid var(--border)",
        borderRadius: "var(--radius-input)",
        background: "var(--bg-raised)",
        boxShadow: "var(--shadow-md)",
      }}
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-label={filterActive ? "Filter messages (filtered)" : "Filter messages"}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-pressed={filterActive}
          title="Filter messages"
          data-message-filter-trigger
          className="inline-flex shrink-0 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            width: 28,
            height: 28,
            border: 0,
            background: filterActive || open ? "var(--bg-sunken)" : "transparent",
            borderRadius: "var(--radius-input)",
            color: filterActive ? "var(--fg)" : "var(--fg-3)",
            cursor: "pointer",
          }}
        >
          <ListFilter size={16} strokeWidth={2.25} />
        </button>
      )}
    >
      {({ close }) => (
        <div role="menu" aria-label="Filter messages" className="flex flex-col">
          {optionRow(
            <span className="truncate">All messages</span>,
            !filterActive,
            () => {
              onSelect(null);
              close();
            },
            "all",
          )}
          {candidateIds.map((id) => {
            const ident = agentIdentity(id);
            const label = ident?.displayName ?? id.slice(0, 8);
            return optionRow(
              <>
                <span
                  aria-hidden="true"
                  className="shrink-0"
                  style={{ display: "inline-flex", width: 18, height: 18, borderRadius: 999, overflow: "hidden" }}
                >
                  <RealAvatar
                    src={ident?.avatarImageUrl ?? null}
                    name={label}
                    seed={id}
                    colorToken={ident?.avatarColorToken ?? null}
                    size={18}
                  />
                </span>
                <span className="truncate">{label}</span>
              </>,
              activeAgentId === id,
              () => {
                onSelect(id);
                close();
              },
              id,
            );
          })}
        </div>
      )}
    </Popover>
  );
}

function ParticipantsStats({
  participants,
  chatId,
  agentIdentity,
  onOpen,
}: {
  participants: ChatParticipantDetail[];
  chatId: string;
  agentIdentity: (uuid: string | null | undefined) => {
    name: string | null;
    displayName: string;
    avatarImageUrl: string | null;
    avatarColorToken: string | null;
  } | null;
  onOpen: () => void;
}) {
  if (participants.length === 0) return null;
  const visible = participants.slice(0, MAX_VISIBLE_AVATARS);
  const overflow = participants.length - visible.length;

  return (
    <div className="inline-flex items-center" style={{ paddingLeft: 0 }}>
      {visible.map((p, idx) => (
        <ParticipantAvatar
          key={p.agentId}
          participant={p}
          chatId={chatId}
          agentIdentity={agentIdentity}
          stackIndex={idx}
          onOpen={onOpen}
        />
      ))}
      {overflow > 0 ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Show ${overflow} more participant${overflow === 1 ? "" : "s"}`}
          className="mono text-label inline-flex items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            marginLeft: -8,
            width: 24,
            height: 24,
            borderRadius: 999,
            border: "var(--hairline-bold) solid var(--bg-raised)",
            background: "var(--bg-sunken)",
            color: "var(--fg-3)",
            cursor: "pointer",
          }}
        >
          +{overflow}
        </button>
      ) : null}
    </div>
  );
}

function ParticipantAvatar({
  participant,
  chatId,
  agentIdentity,
  stackIndex,
  onOpen,
}: {
  participant: ChatParticipantDetail;
  chatId: string;
  agentIdentity: (uuid: string | null | undefined) => {
    name: string | null;
    displayName: string;
    avatarImageUrl: string | null;
    avatarColorToken: string | null;
  } | null;
  stackIndex: number;
  onOpen: () => void;
}) {
  const isHuman = participant.type === "human";
  const ident = agentIdentity(participant.agentId);
  const label = ident?.displayName ?? ident?.name ?? participant.agentId.slice(0, 8);

  // Composite per-agent status for the dot, from the chat-level /agent-status
  // query — the same key the sidebar's AgentStatusPanel uses, so React Query
  // dedupes it to one request and the admin WS keeps it live (no per-avatar
  // poll). Humans have no runtime status. Rendered through the shared
  // viewOf / StatusGlyph vocabulary so the header strip and the sidebar agree.
  const { data: statuses } = useQuery({
    queryKey: chatAgentStatusQueryKey(chatId),
    queryFn: () => fetchChatAgentStatuses(chatId),
    enabled: !isHuman,
    refetchInterval: 30_000,
  });
  const status = isHuman ? undefined : statuses?.find((s) => s.agentId === participant.agentId);
  const view = status ? viewOf(status.main) : null;
  const stateText = view ? view.label : isHuman ? "human" : "…";

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${label} · ${stateText}. Open participants.`}
      title={`${label} · ${stateText}`}
      className="relative inline-flex items-center justify-center transition-transform hover:translate-y-px"
      style={{
        marginLeft: stackIndex === 0 ? 0 : -8,
        zIndex: MAX_VISIBLE_AVATARS - stackIndex,
        border: 0,
        background: "transparent",
        padding: 0,
        cursor: "pointer",
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: "inline-block",
          width: 24,
          height: 24,
          borderRadius: 999,
          border: "var(--hairline-bold) solid var(--bg-raised)",
          overflow: "hidden",
        }}
      >
        <RealAvatar
          src={ident?.avatarImageUrl ?? null}
          name={label}
          seed={participant.agentId}
          colorToken={ident?.avatarColorToken ?? null}
          size={22}
        />
      </span>
      {view ? (
        <span aria-hidden="true" className="absolute" style={{ right: -1, bottom: -2 }}>
          <StatusGlyph
            colorVar={view.colorVar}
            shape={view.shape}
            pulse={view.pulse}
            size={8}
            ariaLabel={view.label}
            separator
          />
        </span>
      ) : null}
    </button>
  );
}
