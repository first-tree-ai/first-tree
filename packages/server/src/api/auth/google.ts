import { randomBytes } from "node:crypto";
import {
  googleCallbackQuerySchema,
  googleExternalProfile,
  oauthStartQuerySchema,
  safeRedirectPath,
} from "@first-tree/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  findOrCreateUserFromExternalAccount,
  IdentityAccountInactiveError,
  IdentityConflictError,
  IdentityMismatchError,
  LastIdentityError,
  linkExternalIdentity,
  unlinkExternalIdentity,
} from "../../services/auth/identity.js";
import {
  completeExternalAccountBootstrap,
  OAuthBootstrapError,
  oauthBootstrapBoundary,
} from "../../services/auth/oauth/bootstrap.js";
import { buildGoogleAuthorizeUrl, exchangeGoogleCode } from "../../services/auth/oauth/google.js";
import {
  STATE_NONCE_COOKIE_NAME,
  STATE_NONCE_COOKIE_TTL_SECONDS,
  signOAuthState,
  verifyOAuthState,
} from "../../services/auth/oauth/state.js";
import { signTokensForActiveUser } from "../../services/auth/tokens.js";
import { membershipRecoveryPolicy } from "../../services/team/membership.js";
import { resolvePublicUrl } from "../../utils/public-url.js";
import { buildCookie, protectOAuthStateNonce, readOAuthStateNonce } from "./oauth-cookie.js";

const ACCOUNT_RETURN_PATH = "/settings/account";

export async function googleOauthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/start", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply) => {
    const config = app.config.oauth?.google;
    if (!config) return reply.status(503).send({ code: "provider-not-configured", error: "Google is not configured" });
    if (app.config.authMode === "oidc-required") {
      return reply.status(403).send({ code: "sign-in-method-disabled", error: "Google sign-in is disabled" });
    }
    const { next } = oauthStartQuerySchema.parse(request.query);
    const oidcNonce = randomBytes(24).toString("base64url");
    const { token, nonce } = await signOAuthState(app.config.secrets.jwtSecret, safeRedirectPath(next ?? null), {
      provider: "google",
      intent: "sign-in",
      oidcNonce,
    });
    // Encrypt the short-lived CSRF nonce before placing it in the browser
    // cookie.
    // The value is a nonce-only CSRF token, not an access credential or
    // provider identity; it is short-lived, HttpOnly, SameSite=Lax, and Secure
    // in production.
    reply.header("Set-Cookie", stateCookie(nonce, STATE_NONCE_COOKIE_TTL_SECONDS, app.config.secrets.encryptionKey));
    const redirectUri = `${resolvePublicUrl(app, request)}/api/v1/auth/google/callback`;
    app.log.info({ event: "oauth.start", provider: "google", intent: "sign-in" }, "OAuth flow started");
    return reply.redirect(
      buildGoogleAuthorizeUrl({ clientId: config.clientId, redirectUri, state: token, nonce: oidcNonce }),
      302,
    );
  });

  app.get("/callback", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply) => {
    const config = app.config.oauth?.google;
    if (!config) return redirectError(reply, "provider-not-configured");
    const { code, state, error: providerError } = googleCallbackQuerySchema.parse(request.query);
    if (providerError) return redirectError(reply, "provider-exchange-failed");
    if (!code || !state) return redirectError(reply, "provider-exchange-failed");
    const cookieNonce = readOAuthStateNonce(
      request.headers.cookie,
      STATE_NONCE_COOKIE_NAME,
      app.config.secrets.encryptionKey,
    );
    let verified: Awaited<ReturnType<typeof verifyOAuthState>>;
    try {
      verified = await verifyOAuthState(
        app.config.secrets.jwtSecret,
        state,
        cookieNonce,
        app.config.secrets.jwtPreviousSecret,
      );
    } catch (error) {
      app.log.warn({ err: error, event: "oauth.callback_rejected", provider: "google" }, "OAuth state rejected");
      return redirectError(reply, "state-expired");
    }
    if (verified.provider && verified.provider !== "google") {
      app.log.warn({ event: "oauth.callback_rejected", provider: "google", reason: "provider-mismatch" });
      return redirectError(reply, "state-expired", verified.next);
    }
    // Clear the single-use OAuth state cookie after validating it.
    reply.header("Set-Cookie", stateCookie("", 0, app.config.secrets.encryptionKey));

    // In oidc-required mode, reject sign-in and link/unlink intents BEFORE nonce check and provider exchange
    // Legacy callbacks with undefined intent are treated as sign-in
    if (app.config.authMode === "oidc-required") {
      const effectiveIntent = verified.intent ?? "sign-in";
      if (effectiveIntent === "sign-in") {
        return redirectError(reply, "sign-in-method-disabled", verified.next);
      }
      if (effectiveIntent === "link" || effectiveIntent === "unlink") {
        return redirectError(reply, "sign-in-method-disabled", ACCOUNT_RETURN_PATH);
      }
    }

    if (!verified.oidcNonce) return redirectError(reply, "state-expired");

    let profile: ReturnType<typeof googleExternalProfile>;
    try {
      const claims = await exchangeGoogleCode({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        code,
        redirectUri: `${resolvePublicUrl(app, request)}/api/v1/auth/google/callback`,
        nonce: verified.oidcNonce,
      });
      profile = googleExternalProfile(claims);
    } catch (error) {
      app.log.warn({ err: error, event: "oauth.exchange_failed", provider: "google" }, "Google OAuth exchange failed");
      return redirectError(reply, "provider-exchange-failed", verified.next);
    }

    if (verified.intent === "link" || verified.intent === "unlink") {
      if (!verified.userId) return redirectError(reply, "state-expired", ACCOUNT_RETURN_PATH);
      try {
        if (verified.intent === "link") {
          await linkExternalIdentity(app.db, verified.userId, profile);
          app.log.info({ event: "identity.linked", provider: "google", userId: verified.userId }, "Identity linked");
          return reply.redirect(`${ACCOUNT_RETURN_PATH}?connection=google-linked`, 302);
        }
        await unlinkExternalIdentity(
          app.db,
          verified.userId,
          "google",
          profile.subject,
          {
            google: Boolean(app.config.oauth?.google),
            github: Boolean(app.config.oauth?.githubApp),
            oidc: app.config.authMode === "oidc-required" && Boolean(app.config.oidc),
          },
          verified.targetIdentityId ?? "",
        );
        app.log.info({ event: "identity.unlinked", provider: "google", userId: verified.userId }, "Identity unlinked");
        return reply.redirect(`${ACCOUNT_RETURN_PATH}?connection=google-unlinked`, 302);
      } catch (error) {
        if (error instanceof IdentityAccountInactiveError)
          return reply.redirect(`${ACCOUNT_RETURN_PATH}?error=account-inactive`, 302);
        if (error instanceof IdentityConflictError)
          return reply.redirect(`${ACCOUNT_RETURN_PATH}?error=identity-conflict`, 302);
        if (error instanceof IdentityMismatchError)
          return reply.redirect(`${ACCOUNT_RETURN_PATH}?error=identity-mismatch`, 302);
        if (error instanceof LastIdentityError)
          return reply.redirect(`${ACCOUNT_RETURN_PATH}?error=last-provider`, 302);
        throw error;
      }
    }

    return completeGoogleSignIn(app, request, reply, profile, verified.next);
  });
}

async function completeGoogleSignIn(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  profile: ReturnType<typeof googleExternalProfile>,
  next: string,
) {
  const account = await findOrCreateUserFromExternalAccount(app.db, profile);
  let bootstrap: Awaited<ReturnType<typeof completeExternalAccountBootstrap>>;
  try {
    bootstrap = await completeExternalAccountBootstrap(app.db, account, {
      next,
      allowedOrganizationId: app.config.access?.allowedOrganizationId ?? null,
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    });
  } catch (error) {
    if (error instanceof OAuthBootstrapError)
      return redirectError(reply, error.code, next, {
        callbackIntent: "sign-in",
        accountCreated: account.created,
      });
    throw error;
  }
  if (bootstrap.teamCreated) {
    app.log.info(
      {
        event: "onboarding.team_created",
        provider: "google",
        userId: account.userId,
        organizationId: bootstrap.organizationId,
        source: "oauth-bootstrap",
      },
      "onboarding funnel: team auto-created at OAuth bootstrap",
    );
  }
  let tokens: Awaited<ReturnType<typeof signTokensForActiveUser>>;
  try {
    tokens = await signTokensForActiveUser(
      app.db,
      account.userId,
      app.config.secrets.jwtSecret,
      app.config.auth,
      "auth.oauth",
      membershipRecoveryPolicy(app.config.access?.allowedOrganizationId),
    );
  } catch (error) {
    const boundary = oauthBootstrapBoundary(error);
    if (boundary) {
      return redirectError(reply, boundary.code, next, {
        callbackIntent: "sign-in",
        accountCreated: account.created,
      });
    }
    throw error;
  }
  const fragment = new URLSearchParams({
    access: tokens.accessToken,
    refresh: tokens.refreshToken,
    next: bootstrap.next,
    joinPath: bootstrap.joinPath,
    accountCreated: account.created ? "1" : "0",
    callbackIntent: "sign-in",
    org: bootstrap.organizationId,
    ...(bootstrap.orgPinned ? { orgPinned: "1" } : {}),
  }).toString();
  app.log.info(
    {
      event: account.created ? "oauth.account_created" : "oauth.account_reused",
      provider: "google",
      userId: account.userId,
    },
    "OAuth sign-in completed",
  );
  return reply.redirect(`/auth/complete#${fragment}`, 302);
}

function stateCookie(value: string, maxAge: number, encryptionKey: string): string {
  return buildCookie({
    name: STATE_NONCE_COOKIE_NAME,
    value: maxAge > 0 ? protectOAuthStateNonce(value, encryptionKey) : "",
    maxAge,
    secure: process.env.NODE_ENV === "production",
  });
}

function redirectError(
  reply: FastifyReply,
  code: string,
  next = "/",
  metadata: { callbackIntent?: "sign-in"; accountCreated?: boolean } = {},
) {
  const fragment = new URLSearchParams({
    error: code,
    next,
    ...(metadata.callbackIntent ? { callbackIntent: metadata.callbackIntent } : {}),
    ...(metadata.accountCreated !== undefined ? { accountCreated: metadata.accountCreated ? "1" : "0" } : {}),
  }).toString();
  return reply.redirect(`/auth/complete#${fragment}`, 302);
}
