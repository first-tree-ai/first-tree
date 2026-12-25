import { z } from "zod";
import { trustedInstallerUrlSchema } from "../url-policy.js";

export const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});
export type Login = z.infer<typeof loginSchema>;

export const loginResponseSchema = z.object({
  accessToken: z.string().max(16 * 1024),
  refreshToken: z.string().max(16 * 1024),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const refreshTokenSchema = z.object({
  refreshToken: z
    .string()
    .min(1)
    .max(16 * 1024),
});
export type RefreshToken = z.infer<typeof refreshTokenSchema>;

export const connectTokenExchangeSchema = z.object({
  token: z.string().min(1).max(4096),
});
export type ConnectTokenExchange = z.infer<typeof connectTokenExchangeSchema>;

export const connectTokenResponseSchema = z.object({
  /**
   * Opaque short code accepted by `<binName> login <code>`.
   */
  token: z.string().max(4096),
  expiresIn: z.number().int().nonnegative(),
  /** `<binName> login <code>` — channel-aware bin name. */
  command: z.string().max(4096),
  /**
   * Authoritative bootstrap command shown by web onboarding and connection
   * dialogs. Prod/staging return independent public installer and explicit
   * `~/.local/bin/<binName> login <code>` lines without shell-level
   * transactional failure protection. Dev returns only the source-built CLI
   * login command.
   */
  bootstrapCommand: z.string().max(16 * 1024),
  /**
   * Public installer URL for prod/staging. Connect tokens never appear here;
   * the token is only in the local login command. `null` for dev.
   */
  installerUrl: trustedInstallerUrlSchema.nullable(),
  /**
   * Bin name the operator types after install. Channel-aware:
   *   - prod    → "first-tree"
   *   - staging → "first-tree-staging"
   *   - dev     → "first-tree-dev"
   * Web onboarding uses this to render the right `… login <code>` line
   * (and the right `… agent add` prefix in the new-agent-dialog).
   */
  binName: z.string().min(1).max(100),
});
export type ConnectTokenResponse = z.infer<typeof connectTokenResponseSchema>;
