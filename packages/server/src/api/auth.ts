import { connectTokenExchangeSchema, loginSchema, refreshTokenSchema } from "@first-tree/shared";
import type { FastifyInstance } from "fastify";
import * as authService from "../services/auth/tokens.js";
import { membershipRecoveryPolicy } from "../services/team/membership.js";
import { resolvePublicUrl } from "../utils/public-url.js";

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/login", { config: { otelRecordBody: true } }, async (request, reply) => {
    if (app.config.authMode === "oidc-required") {
      return reply.status(403).send({ code: "sign-in-method-disabled" });
    }
    const body = loginSchema.parse(request.body);
    const result = await authService.login(
      app.db,
      body.username,
      body.password,
      app.config.secrets.jwtSecret,
      app.config.auth,
      membershipRecoveryPolicy(app.config.access?.allowedOrganizationId),
    );
    return reply.send(result);
  });

  app.post("/refresh", { config: { otelRecordBody: true } }, async (request, reply) => {
    const body = refreshTokenSchema.parse(request.body);
    const result = await authService.refreshAccessToken(
      app.db,
      body.refreshToken,
      app.config.secrets.jwtSecret,
      app.config.auth,
      membershipRecoveryPolicy(app.config.access?.allowedOrganizationId),
      app.config.secrets.jwtPreviousSecret,
    );
    return reply.send(result);
  });

  app.post("/connect-token", { config: { otelRecordBody: true } }, async (request, reply) => {
    const body = connectTokenExchangeSchema.parse(request.body);
    const issuer = resolvePublicUrl(app, request);
    const result = await authService.exchangeConnectToken(
      app.db,
      body.token,
      app.config.secrets.jwtSecret,
      app.config.auth,
      issuer,
      membershipRecoveryPolicy(app.config.access?.allowedOrganizationId),
    );
    return reply.send(result);
  });
}
