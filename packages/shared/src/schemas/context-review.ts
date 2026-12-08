/**
 * Metadata of historical Context Reviewer run messages. The Context Reviewer
 * is retired, but stored run messages still render as GitHub / GitLab
 * dispatcher messages through `trusted-system-message.ts`, so their metadata
 * shape stays defined here.
 */
import { z } from "zod";
import { normalizeGitLabWebOrigin } from "../canonical-git-repo-url.js";

export const CONTEXT_REVIEW_EVENTS = ["APPROVE", "REQUEST_CHANGES", "COMMENT"] as const;

export const contextReviewEventSchema = z.enum(CONTEXT_REVIEW_EVENTS);
export type ContextReviewEvent = z.infer<typeof contextReviewEventSchema>;

const commitOidSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/i, "expected a full 40-character commit OID")
  .transform((value) => value.toLowerCase());

const submissionCommonSchema = {
  payloadHash: z.string().min(1),
};

/** Every durable state written by the App review publisher. */
export const contextReviewSubmissionStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending") }).strict(),
  z
    .object({
      state: z.literal("submitting"),
      ...submissionCommonSchema,
      attemptId: z.string().min(1),
      reviewedHead: commitOidSchema,
      event: contextReviewEventSchema,
      claimedAt: z.string().datetime(),
      reviewerClientId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      state: z.literal("unknown"),
      ...submissionCommonSchema,
      attemptId: z.string().min(1),
      reviewedHead: commitOidSchema,
      event: contextReviewEventSchema,
      failedAt: z.string().datetime(),
      reviewerClientId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      state: z.literal("failed"),
      ...submissionCommonSchema,
      code: z.string().min(1),
      failedAt: z.string().datetime(),
    })
    .strict(),
  z
    .object({
      state: z.literal("submitted"),
      ...submissionCommonSchema,
      reviewedHead: commitOidSchema,
      event: contextReviewEventSchema,
      reviewId: z.number().int().positive(),
      reviewUrl: z.string().url(),
      appActor: z.string().min(1),
      submittedAt: z.string().datetime(),
      reviewerAgentUuid: z.string().min(1),
      reviewerManagerHumanAgentId: z.string().min(1),
      reviewerClientId: z.string().min(1),
      reviewerManagerGithubLogin: z.string().min(1).nullable(),
    })
    .strict(),
]);
export type ContextReviewSubmissionState = z.infer<typeof contextReviewSubmissionStateSchema>;

/**
 * Server-authored metadata for a trusted GitHub App Context Reviewer run.
 * Ordinary message writes cannot set the reserved `contextReview*` namespace,
 * so clients may use this complete shape as a synthetic GitHub sender signal.
 */
const contextReviewerRunCommonSchema = {
  contextTreeReviewer: z.literal(true),
  contextReviewRunId: z.string().min(1),
  contextReviewOrganizationId: z.string().min(1),
  contextReviewReviewerAgentUuid: z.string().min(1),
  contextReviewReviewerManagerHumanAgentId: z.string().min(1),
};

const githubContextReviewerRunMessageMetadataSchema = z
  .object({
    source: z.literal("github"),
    ...contextReviewerRunCommonSchema,
    contextReviewRepository: z
      .string()
      .trim()
      .regex(/^[^\s/]+\/[^\s/]+$/),
    contextReviewPrNumber: z.number().int().positive(),
    contextReviewHeadSha: commitOidSchema.optional(),
    contextReviewSubmission: contextReviewSubmissionStateSchema,
  })
  .passthrough();

const gitlabContextReviewerRunMessageMetadataSchema = z
  .object({
    source: z.literal("gitlab"),
    ...contextReviewerRunCommonSchema,
    contextReviewRepository: z
      .string()
      .trim()
      .regex(/^[^\s/]+\/[^\s]+$/),
    contextReviewConnectionId: z.string().min(1),
    contextReviewInstanceOrigin: z
      .string()
      .url()
      .refine((value) => normalizeGitLabWebOrigin(value) === value, "expected a normalized GitLab instance origin"),
    contextReviewProjectId: z.number().int().positive(),
    contextReviewMrIid: z.number().int().positive(),
    contextReviewEntityUrl: z.string().url(),
    contextReviewHeadSha: commitOidSchema.optional(),
  })
  .passthrough();

export const contextReviewerRunMessageMetadataSchema = z.discriminatedUnion("source", [
  githubContextReviewerRunMessageMetadataSchema,
  gitlabContextReviewerRunMessageMetadataSchema,
]);
export type ContextReviewerRunMessageMetadata = z.infer<typeof contextReviewerRunMessageMetadataSchema>;
