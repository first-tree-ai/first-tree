import {
  FIRST_CHAT_ORIENTATION_CHAT_METADATA_KEY,
  FIRST_CHAT_ORIENTATION_CHAT_STATES,
  FIRST_CHAT_ORIENTATION_METADATA_KEY,
  type LandingCampaignActionContext,
  parseLandingCampaignTrialChatMetadata,
  readFirstChatOrientationChatState,
  readFirstChatOrientationMessageMetadata,
  type SendMessage,
} from "@first-tree/shared";
import { and, desc, eq, gt, isNull, like, or, sql } from "drizzle-orm";
import type { Database } from "../db/connection.js";
import { agents } from "../db/schema/agents.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { inboxEntries } from "../db/schema/inbox-entries.js";
import { members } from "../db/schema/members.js";
import { messages } from "../db/schema/messages.js";
import { createChat } from "./chat/conversation.js";
import { runDeferredSendMessagePostCommitEffects, sendMessage } from "./chat/message.js";
import { stampOnboardingCompleted } from "./onboarding-completion.js";

/**
 * Shared idempotency key for the Agent's own Feishu CLI setup Task.
 *
 * The Task is a system mechanism, not a step the member performs, so every way
 * of reaching it — the Agent Detail repair action, a reload, a second tab,
 * and a retry — has to converge on one conversation instead of leaving a
 * trail of identical Tasks.
 *
 * The Client is part of the key because the capability the Task establishes is
 * a fact about one machine: moving the Agent to another Computer genuinely
 * needs a new check there, and reusing the old machine's Task would answer a
 * question nobody asked. An Agent with no Client cannot run the check at all,
 * so those callers share one inert key rather than minting a fresh Task per
 * request.
 *
 * The surface token stays last. `clients.id` is client-supplied free text, and
 * this column is read by suffix elsewhere — `hasTreeSetupKickoffMessage` scans
 * for `%:tree-setup` and `%:tree` — so a key ending in an arbitrary client id
 * could impersonate another namespace and, in that case, silently retire the
 * organization's Context Tree setup prompt. A fixed suffix cannot. The two
 * UUIDs ahead of it keep the client segment unambiguous.
 */
export function feishuCliSetupKickoffKey(humanAgentId: string, agentId: string, clientId: string | null): string {
  return `${humanAgentId}:${agentId}:${clientId ?? "unbound"}:feishu-cli`;
}

/** Shared idempotency key for a landing-campaign action launcher. */
export function campaignActionKickoffKey(humanAgentId: string, action: LandingCampaignActionContext): string {
  // GitHub owner/repo are case-insensitive, and the two paths derive the slug
  // from separate parses of the handoff — lowercasing here (the single shared
  // composition point) keeps the key identical even if the URLs differ in case.
  const repoSlug = action.repoSlug.toLowerCase();
  // Preserve the production-scan key because it is stored as the durable
  // idempotency key for existing campaign-action chats.
  if (action.campaign === "production-scan") return `${humanAgentId}:scan-fix:${repoSlug}`;
  return `${humanAgentId}:campaign-action:${action.campaign}:${repoSlug}`;
}

/**
 * Attach a campaign action conversion to the caller's matching trial chat.
 *
 * The analytics export is intentionally limited to valid trial rows. Recording
 * the conversion on that row keeps the export inside its existing trust
 * boundary and avoids exporting ordinary task-chat content. A shared report
 * opened by somebody who did not run the trial simply has no matching row and
 * is left unattributed without blocking their task chat.
 */
export async function recordCampaignActionConversion(
  db: Database,
  input: {
    humanAgentId: string;
    organizationId: string;
    action: LandingCampaignActionContext;
    actionChatId: string;
  },
): Promise<boolean> {
  const canonicalRepoKey = `github.com/${input.action.repoSlug.toLowerCase()}`;

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: chats.id, metadata: chats.metadata })
      .from(chats)
      .innerJoin(
        chatMembership,
        and(
          eq(chatMembership.chatId, chats.id),
          eq(chatMembership.agentId, input.humanAgentId),
          eq(chatMembership.accessMode, "speaker"),
        ),
      )
      .where(
        and(
          eq(chats.organizationId, input.organizationId),
          sql`${chats.metadata}->'landingCampaignTrial'->>'campaign' = ${input.action.campaign}`,
          sql`lower(${chats.metadata}->'landingCampaignTrial'->'repo'->>'canonicalKey') = ${canonicalRepoKey}`,
        ),
      )
      .orderBy(desc(chats.createdAt))
      .for("update")
      .limit(1);
    const trial = parseLandingCampaignTrialChatMetadata(row?.metadata);
    if (!row || !trial) return false;
    if (trial.actionConversion?.chatId === input.actionChatId) return true;

    await tx
      .update(chats)
      .set({
        metadata: {
          ...row.metadata,
          landingCampaignTrial: {
            ...trial,
            actionConversion: {
              chatId: input.actionChatId,
              recordedAt: new Date().toISOString(),
            },
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(chats.id, row.id));
    return true;
  });
}

export type KickoffOnboardingArgs = {
  /** The membership whose completion is stamped once the chat exists. */
  memberId: string;
  /** The caller's human agent in the org — the chat creator and message sender. */
  humanAgentId: string;
  /** Organization that owns the kickoff chat. */
  organizationId: string;
  /** The bootstrap agent the kickoff chat is opened with. */
  targetAgentId: string;
  /** The user-visible first message body sent into the kickoff chat. */
  bootstrap: string;
  /** Optional trusted metadata for a server-owned bootstrap variant. */
  bootstrapMetadata?: Record<string, unknown>;
  /** Current Web capability for the optional, soft first-chat Orientation. */
  orientationVersion?: 1;
  /** Display title for the created chat. */
  topic: string;
  /** Stable idempotency key for this kickoff surface. */
  kickoffKey: string;
  /**
   * How the membership's onboarding state is stamped once the chat exists:
   *   - "completed"    — terminal completion (audit stamp + suppressor,
   *     reason="completed"), the single-chat start-chat default;
   *   - "invitee_skip" — team-agent start: suppress auto-open only
   *     (reason="invitee_skip"), never completion, so the member's personal
   *     agent setup stays pending and resumable;
   *   - "none"         — stamp nothing (support/background chats that defer
   *     completion until every required chat exists).
   */
  stamp: "completed" | "invitee_skip" | "none";
  /**
   * Optional side effect to run once the kickoff chat exists AND its
   * participants are validated — createChat enforces the cross-org / active /
   * private-target checks on first creation; an existing chat was validated
   * when it was created — but BEFORE the bootstrap is sent. Running it earlier
   * would let an unauthorized kickoff mutate another org/agent's resources
   * before the chat is rejected.
   */
  onChatReady?: () => Promise<void>;
};

export type KickoffOnboardingResult = {
  chatId: string;
  /** Present only when this call actually sent the bootstrap message — the
   *  route uses it to notify recipients. Absent on a retry that found the
   *  message already there. */
  sent?: { recipients: string[]; messageId: string };
};

export type TreeSetupRecoveryMessage = {
  content: string;
  fingerprint: string;
};

/**
 * Append the current server-owned recovery diagnosis to an existing setup
 * chat and wake its selected agent. The setup kickoff itself is intentionally
 * sent only into an empty chat, but recovery is a new user turn: returning to
 * an established Phase 1/2 conversation must not silently navigate to stale
 * history.
 *
 * The chat row lock serializes concurrent CTA clicks. Only an immediately
 * repeated identical recovery turn is suppressed; once either participant has
 * replied, the same underlying failure can be raised again as a fresh turn.
 */
export async function appendTreeSetupRecoveryMessage(
  db: Database,
  args: {
    chatId: string;
    humanAgentId: string;
    targetAgentId: string;
    recovery: TreeSetupRecoveryMessage;
  },
): Promise<{ recipients: string[]; messageId: string } | null> {
  const result = await db.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    const [chat] = await txDb
      .select({ id: chats.id })
      .from(chats)
      .where(eq(chats.id, args.chatId))
      .for("update")
      .limit(1);
    if (!chat) throw new Error(`Context Tree setup chat "${args.chatId}" disappeared before recovery send`);

    const [latest] = await txDb
      .select({ content: messages.content, metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.chatId, args.chatId))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(1);
    if (
      latest?.metadata.contextTreeRecoveryFingerprint === args.recovery.fingerprint ||
      latest?.content === args.recovery.content
    ) {
      return null;
    }

    const sent = await sendMessage(
      txDb,
      args.chatId,
      args.humanAgentId,
      {
        format: "text",
        content: args.recovery.content,
        metadata: { contextTreeRecoveryFingerprint: args.recovery.fingerprint },
        source: "api",
      },
      { addressedToAgentIds: [args.targetAgentId], deferPostCommitEffects: true },
    );
    if (!sent.deferredPostCommitEffects) {
      throw new Error("Context Tree recovery send did not return deferred post-commit effects");
    }
    return {
      recipients: sent.recipients,
      messageId: sent.message.id,
      postCommitEffects: sent.deferredPostCommitEffects,
    };
  });
  if (!result) return null;
  await runDeferredSendMessagePostCommitEffects(db, result.postCommitEffects);
  return { recipients: result.recipients, messageId: result.messageId };
}

/**
 * Adopt the retired org-keyed setup chat only when its complete participant ACL
 * is exactly the initiating human and selected private agent. Older clients
 * used one org-wide key for an ordinary private task chat; blindly reusing that
 * row can cross administrator ownership boundaries, while always creating a
 * new row discards a safe same-chat Phase 1 history. The row lock + conditional
 * update make the narrow safe migration race-resilient.
 */
export async function adoptSafeLegacyTreeSetupChat(
  db: Database,
  args: { humanAgentId: string; organizationId: string; targetAgentId: string },
): Promise<void> {
  const legacyKey = `${args.organizationId}:tree-setup`;
  const scopedKey = `${args.humanAgentId}:${args.targetAgentId}:tree-setup`;

  await db.transaction(async (tx) => {
    const [scoped] = await tx
      .select({ id: chats.id })
      .from(chats)
      .where(eq(chats.onboardingKickoffKey, scopedKey))
      .limit(1);
    if (scoped) return;

    const [legacy] = await tx
      .select({ id: chats.id })
      .from(chats)
      .where(and(eq(chats.organizationId, args.organizationId), eq(chats.onboardingKickoffKey, legacyKey)))
      .for("update")
      .limit(1);
    if (!legacy) return;

    const participants = await tx
      .select({ accessMode: chatMembership.accessMode, agentId: chatMembership.agentId })
      .from(chatMembership)
      .where(eq(chatMembership.chatId, legacy.id));
    const expected = new Set([args.humanAgentId, args.targetAgentId]);
    const exactPrivateBoundary =
      participants.length === expected.size &&
      participants.every((participant) => participant.accessMode === "speaker" && expected.has(participant.agentId));
    if (!exactPrivateBoundary) return;

    await tx
      .update(chats)
      .set({ onboardingKickoffKey: scopedKey })
      .where(and(eq(chats.id, legacy.id), eq(chats.onboardingKickoffKey, legacyKey)));
  });
}

/**
 * True only after a tree setup kickoff has a bootstrap message. A chat row by
 * itself is not enough: `kickoffOnboarding` creates the chat before sending the
 * message, so a send failure can leave an empty idempotency-keyed chat that a
 * later Context setup retry should still fill.
 */
export async function hasTreeSetupKickoffMessage(db: Database, organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: messages.id })
    .from(chats)
    .innerJoin(messages, eq(messages.chatId, chats.id))
    .where(
      and(
        eq(chats.organizationId, organizationId),
        or(like(chats.onboardingKickoffKey, "%:tree-setup"), like(chats.onboardingKickoffKey, "%:tree")),
      ),
    )
    .limit(1);
  return !!row;
}

async function promoteOrientationBootstrapForLegacyReuse(
  db: Database,
  args: KickoffOnboardingArgs,
  context: { chat: typeof chats.$inferSelect; openingMessage: typeof messages.$inferSelect },
) {
  if (args.orientationVersion === 1) return null;
  if (!readFirstChatOrientationMessageMetadata(context.openingMessage.metadata)) return null;
  if (readFirstChatOrientationChatState(context.chat.metadata) !== FIRST_CHAT_ORIENTATION_CHAT_STATES.PENDING) {
    return null;
  }

  // A visible human turn after the Orientation bootstrap already owns the
  // wake-up. A stale legacy tab may retry kickoff while that delivery is still
  // pending; promoting the bootstrap as well would enqueue two triggers for
  // the same transition into first-task guidance.
  const [continuation] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.chatId, context.chat.id),
        eq(messages.senderId, args.humanAgentId),
        gt(messages.id, context.openingMessage.id),
      ),
    )
    .limit(1);
  if (continuation) return null;

  const [target] = await db
    .select({ inboxId: agents.inboxId, status: agents.status })
    .from(agents)
    .where(eq(agents.uuid, args.targetAgentId))
    .limit(1);
  if (!target || target.status !== "active") return null;

  const [delivery] = await db
    .select()
    .from(inboxEntries)
    .where(
      and(
        eq(inboxEntries.inboxId, target.inboxId),
        eq(inboxEntries.messageId, context.openingMessage.id),
        eq(inboxEntries.chatId, context.chat.id),
      ),
    )
    .for("update")
    .limit(1);
  if (delivery && (delivery.notify || delivery.status !== "pending")) return null;

  if (delivery) {
    await db.update(inboxEntries).set({ notify: true }).where(eq(inboxEntries.id, delivery.id));
  } else {
    await db.insert(inboxEntries).values({
      inboxId: target.inboxId,
      messageId: context.openingMessage.id,
      chatId: context.chat.id,
      notify: true,
    });
  }

  // The keyed create path holds this chat row FOR UPDATE. Persist the owner of
  // the wake outside the immutable bootstrap message; the first ordinary human
  // send takes the same lock before deciding whether its fan-out should wake.
  await db
    .update(chats)
    .set({
      metadata: sql`jsonb_set(
        ${chats.metadata},
        ARRAY[${FIRST_CHAT_ORIENTATION_CHAT_METADATA_KEY}]::text[],
        ${JSON.stringify({ version: 1, state: FIRST_CHAT_ORIENTATION_CHAT_STATES.LEGACY_STARTED })}::jsonb,
        true
      )`,
    })
    .where(eq(chats.id, context.chat.id));

  return {
    message: context.openingMessage,
    recipients: [target.inboxId],
    deferredPostCommitEffects: {
      chatId: context.chat.id,
      messageId: context.openingMessage.id,
      organizationId: args.organizationId,
      recipientAgentIds: [args.targetAgentId],
    },
  };
}

/**
 * Idempotent server-side tail of onboarding. Folds the three steps the browser
 * used to orchestrate (create the first chat → send the bootstrap → stamp
 * completion) into one resumable operation:
 *
 *   1. find-or-create the kickoff chat, keyed by the caller-supplied stable
 *      onboarding key (race-safe via the unique index on
 *      `chats.onboarding_kickoff_key`);
 *   2. send the bootstrap message only if the chat has no messages yet;
 *   3. stamp membership onboarding state per `stamp` only after the chat
 *      exists, and only if not already stamped.
 *
 * Re-running it — a reopened tab, a network retry, or the tree setup recovery
 * surface — converges on the same chat. Single-chat onboarding paths pass
 * `stamp: "completed"`; the team-agent quick start passes `"invitee_skip"`
 * (suppress auto-open without completion); support/background paths pass
 * `"none"` and stamp completion only after all required chats exist.
 */
export async function kickoffOnboarding(db: Database, args: KickoffOnboardingArgs): Promise<KickoffOnboardingResult> {
  const orientationMetadata =
    args.orientationVersion === 1 ? { [FIRST_CHAT_ORIENTATION_METADATA_KEY]: { version: 1 } } : null;
  const initialMessage: SendMessage = {
    format: "text",
    content: args.bootstrap,
    ...(args.bootstrapMetadata || orientationMetadata
      ? { metadata: { ...args.bootstrapMetadata, ...orientationMetadata } }
      : {}),
    source: "api",
  };
  const created = await createChat(db, {
    mode: "task",
    initiatorAgentId: args.humanAgentId,
    organizationId: args.organizationId,
    initialRecipientAgentIds: [args.targetAgentId],
    contextParticipantAgentIds: [],
    topic: args.topic,
    initialMessage,
    allowFirstChatOrientation: args.orientationVersion === 1,
    silentInitialMessage: args.orientationVersion === 1,
    source: "manual",
    onboardingKickoffKey: args.kickoffKey,
    beforeInitialMessage: args.onChatReady,
    onTaskReuse: (tx, context) => promoteOrientationBootstrapForLegacyReuse(tx, args, context),
  });

  // 3. Stamp onboarding state now that the chat exists, when requested.
  //    Multi-chat onboarding paths defer this until every required kickoff
  //    chat has succeeded ("none"). Completion mirrors POST
  //    /me/onboarding-completed: the audit stamp AND the suppressor
  //    (reason="completed") are written together. A team-agent start writes
  //    only the suppressor with reason="invitee_skip", keeping the member's
  //    personal-agent journey pending and resumable.
  if (args.stamp === "completed") {
    await stampOnboardingCompleted(db, args.memberId);
  } else if (args.stamp === "invitee_skip") {
    // Guarded like PATCH /me/onboarding: only the first suppressor wins, so a
    // retry (or a member who already dismissed/completed) never rewrites an
    // existing stamp or downgrades a completed membership.
    await db
      .update(members)
      .set({
        onboardingSuppressedAt: new Date(),
        onboardingSuppressedReason: "invitee_skip",
      })
      .where(and(eq(members.id, args.memberId), isNull(members.onboardingSuppressedAt)));
  }

  return {
    chatId: created.chat.id,
    ...(created.notificationMessageId && created.recipients.length > 0
      ? { sent: { recipients: created.recipients, messageId: created.message.id } }
      : {}),
  };
}
