import {
  type AuthProviderAvailability,
  authProviderAvailabilitySchema,
  CONNECT_BOOTSTRAP_CODE_PLACEHOLDER,
  type ConnectBootstrapCommandTemplate,
} from "@first-tree/shared";
import type { ChannelName } from "@first-tree/shared/channel";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client.js";

type ServerBootstrapConfig = {
  channel: ChannelName | null;
  connectBootstrapCommandTemplate: ConnectBootstrapCommandTemplate | null;
  growthLandingPagesEnabled: boolean;
  authProviders: AuthProviderAvailability;
  sunsetAt: Date | null;
};

/**
 * Narrow the bootstrap `/config` payload to its release channel without an
 * `as` cast. Returns null for any unrecognised shape (older server that does
 * not report `channel`, malformed body) so callers fall back to their safe
 * default — treat unknown as prod and keep channel-scoped UI hidden.
 */
export function extractChannel(data: unknown): ChannelName | null {
  if (typeof data === "object" && data !== null && "channel" in data) {
    const { channel } = data;
    if (channel === "dev" || channel === "staging" || channel === "prod") return channel;
  }
  return null;
}

/**
 * Narrow the growth landing feature flag from the public bootstrap config.
 * Older servers and malformed payloads resolve to false so public growth
 * funnels fail closed.
 */
export function extractGrowthLandingPagesEnabled(data: unknown): boolean {
  if (typeof data === "object" && data !== null && "growthLandingPagesEnabled" in data) {
    const { growthLandingPagesEnabled } = data;
    return growthLandingPagesEnabled === true;
  }
  return false;
}

/**
 * Shutdown time of this deployment. Null for older servers, malformed values,
 * and deployments that are not going to shut down.
 */
export function extractSunsetAt(data: unknown): Date | null {
  if (typeof data !== "object" || data === null || !("sunsetAt" in data)) return null;
  if (typeof data.sunsetAt !== "string") return null;
  const date = new Date(data.sunsetAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function extractAuthProviderAvailability(data: unknown): AuthProviderAvailability {
  if (typeof data !== "object" || data === null || !("authProviders" in data)) {
    return { google: false, github: false, oidc: false };
  }
  const result = authProviderAvailabilitySchema.safeParse(data.authProviders);
  return result.success ? result.data : { google: false, github: false, oidc: false };
}

export function extractConnectBootstrapCommandTemplate(data: unknown): ConnectBootstrapCommandTemplate | null {
  if (typeof data !== "object" || data === null || !("connectBootstrapCommandTemplate" in data)) return null;
  const template = data.connectBootstrapCommandTemplate;
  if (typeof template !== "object" || template === null) return null;
  if (!("command" in template) || typeof template.command !== "string") return null;
  if (!("codePlaceholder" in template) || template.codePlaceholder !== CONNECT_BOOTSTRAP_CODE_PLACEHOLDER) return null;
  if (template.command.split(CONNECT_BOOTSTRAP_CODE_PLACEHOLDER).length !== 2) return null;
  return {
    command: template.command,
    codePlaceholder: CONNECT_BOOTSTRAP_CODE_PLACEHOLDER,
  };
}

function extractServerBootstrapConfig(data: unknown): ServerBootstrapConfig {
  return {
    channel: extractChannel(data),
    connectBootstrapCommandTemplate: extractConnectBootstrapCommandTemplate(data),
    growthLandingPagesEnabled: extractGrowthLandingPagesEnabled(data),
    authProviders: extractAuthProviderAvailability(data),
    sunsetAt: extractSunsetAt(data),
  };
}

async function fetchServerBootstrapConfig(): Promise<ServerBootstrapConfig> {
  const data = await api.get<unknown>("/bootstrap/config");
  return extractServerBootstrapConfig(data);
}

function useServerBootstrapConfig(): { config: ServerBootstrapConfig | null; settled: boolean } {
  const { data, status } = useQuery({
    queryKey: ["server-bootstrap-config"],
    queryFn: fetchServerBootstrapConfig,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  // With infinite staleTime `pending` is the only not-yet-resolved status;
  // `success` (a config object) and `error` both count as settled, so safe
  // defaults apply the moment we know.
  return { config: data ?? null, settled: status !== "pending" };
}

/**
 * The release channel this server speaks (`dev` | `staging` | `prod`) plus
 * whether the fetch has settled. A caller that *gates* on the channel
 * (redirects rather than just hides) needs to tell "still loading" (channel is
 * null because the fetch is in flight — render neutral, take no action) apart
 * from "resolved to unknown/prod" (null because the server reported nothing
 * usable — apply the prod-safe default). Server-wide and fixed for the life of
 * a deploy, so it is fetched once from the public bootstrap `/config` endpoint
 * and cached for the session.
 */
export function useServerChannelState(): { channel: ChannelName | null; settled: boolean } {
  const { config, settled } = useServerBootstrapConfig();
  return { channel: config?.channel ?? null, settled };
}

export function useContextTreeSetupPreviewBootstrapState(): {
  channel: ChannelName | null;
  commandTemplate: ConnectBootstrapCommandTemplate | null;
  settled: boolean;
} {
  const { config, settled } = useServerBootstrapConfig();
  return {
    channel: config?.channel ?? null,
    commandTemplate: config?.connectBootstrapCommandTemplate ?? null,
    settled,
  };
}

/**
 * Whether growth landing pages are explicitly enabled by the server. This is
 * independent from release channel: unknown / older servers and fetch errors
 * fail closed to `false`, while `settled` lets redirecting callers avoid a
 * loading-time bounce.
 */
export function useGrowthLandingPagesState(): { enabled: boolean; settled: boolean } {
  const { config, settled } = useServerBootstrapConfig();
  return { enabled: config?.growthLandingPagesEnabled ?? false, settled };
}

export function useGrowthLandingPagesEnabled(): boolean {
  return useGrowthLandingPagesState().enabled;
}

export function useAuthProviderAvailabilityState(): {
  providers: AuthProviderAvailability;
  settled: boolean;
} {
  const { config, settled } = useServerBootstrapConfig();
  return {
    providers: config?.authProviders ?? { google: false, github: false, oidc: false },
    settled,
  };
}

export function useSunsetState(): { sunsetAt: Date | null; settled: boolean } {
  const { config, settled } = useServerBootstrapConfig();
  return { sunsetAt: config?.sunsetAt ?? null, settled };
}
