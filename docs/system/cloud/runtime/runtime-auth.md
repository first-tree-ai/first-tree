---
title: "In-Product Runtime Authentication"
description: "Browser-OAuth-supported runtimes, including Grok Build, authenticate in-product on the daemon host; Amp, Kimi, OpenCode, and Pi use provider-owned host-local login outside First Tree, and First Tree never handles provider tokens."
soft_links:
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/onboarding.md
---

# In-Product Runtime Authentication

## Decision

A member authenticates supported runtime-provider credentials from inside the product, and the entry point is the **chat where a session fails needing login**, not the computer card. When a running session's turn fails with a credential error (the provider-failure policy classifies it `credential`; see [client-runtime.md](client-runtime.md)), the chat surfaces a "log in to <provider>" action on that error. The daemon then runs the provider's **official browser-OAuth login** on the host (Codex `codex login`; Claude Code `claude auth login`; Cursor `cursor-agent login`; Grok Build `grok login`): the provider's sign-in page opens on the host, the user authorizes, and the provider CLI writes its local credential. The flow is the same for Claude Code, Codex, Cursor, and Grok Build.

Kimi Code is an explicit V1 exception, not a widening of the accepted auth methods. Its SDK login helper uses device authorization, which violates the browser-redirect-only constraint below. First Tree therefore does not expose an in-product Kimi login action or add Kimi to the runtime-auth wire enum. The Kimi handler reuses the provider-owned credential under `~/.kimi-code`; on a credential failure it instructs the operator to install/run the official `kimi` CLI and enter `/login` outside First Tree. The Server still never receives or stores the Kimi token.

OpenCode is also outside the V1 in-product login enum. It brokers multiple
upstream providers whose supported authentication methods include browser
redirects, device authorization, manually supplied keys, and provider-specific
environment or profile credentials. First Tree does not flatten that
heterogeneous surface into a misleading universal login action. The OpenCode
handler reuses the provider-owned host credential; a credential failure points
the operator to `opencode auth login` or the selected provider's own setup.

Pi is likewise outside the V1 in-product login enum. The external Pi runtime
reuses the provider-owned host credential and directs credential failures to
Pi's official login/setup path. First Tree does not read, relay, or persist the
credential and does not represent Pi authentication as a managed login action.

Amp is likewise outside the V1 in-product login enum. Authentication stays on
the host via Amp's own `amp login` or `AMP_API_KEY`. First Tree does not expose
an Amp Connect action, does not join the Amp login URL or one-time query
material, and does not read, relay, or persist Amp credentials. A credential
failure points the operator at host-local Amp recovery guidance only; durable
chat-visible errors must not retain Amp login URLs, one-time query parameters,
or API-key values.

For Claude Code, Codex, Cursor, and Grok Build, login progress rides the capabilities snapshot the
daemon already PATCHes — a `pendingAuth` (in-flight) / `lastAuthError`
(terminal) marker on the provider's capability entry — so the web surfaces it
by polling capabilities, with no separate realtime channel. These markers are
independent of the availability `state`: capability detection reports artifact
and platform execution support but no auth state, so the markers, not the
`state`, carry that in-product login lifecycle. Amp, Kimi, OpenCode, and Pi
never set these markers. Browser OAuth is the only in-product method, identical for
Claude Code, Codex, Cursor, and Grok Build.

## Rationale

- **The login entry lives where the auth need becomes known — the failing chat, not the computer card.** Capability detection reports only artifact and platform execution support, not auth state, so there is no `unauthenticated` card row to hang a "Connect" button on, and an available row would be lying if it implied "ready to chat". Whether a credential is missing / expired / revoked is only knowable when a session actually runs and the provider rejects it; that failure surfaces in the chat, so the remediation belongs there too — the user logs in at the exact point they are blocked, with no separate setup detour. A card-side Connect would also have to invent an auth state the probe deliberately stopped computing.
- **Browser redirect, not device codes.** A device-code "enter this code on another device" flow is not an acceptable onboarding experience, so it is not offered: the only supported flow is "click → authorize on the provider's page → redirect back → credential saved locally", identical across providers. A headless host therefore has no in-product login (see Constraints), which is an accepted trade for one consistent, low-friction path.
- **A provider broker is not one auth provider.** OpenCode's upstream-specific
  credential methods do not share one redirect contract. Delegating setup to
  OpenCode preserves provider-native behavior without making First Tree a
  credential broker or presenting an action that works for only a subset of
  the selected providers.
- **Zero token custody is a hard constraint.** The OAuth exchange is browser ↔ provider ↔ the CLI's own localhost callback, entirely on the host. First Tree's server never sees, stores, or relays the access/refresh token; over the wire it carries only the reverse "start" command and the capability status. This rules out routing the token through First Tree (e.g. a web-captured access-token injection) on the primary path, and rules out hand-rolling the provider's OAuth client or extracting web-session tokens. The same custody rule applies to host-local external runtimes: First Tree must not retain Amp login URLs, one-time authorization query material, or API-key values in durable chat history.
- **The gap is credentials — plus, for external-by-default runtimes, a runnable binary.** Claude Code, Codex, Cursor, and Grok Build each need the resolved binary that backs execution before login can start. Published global installs make Claude Code and Codex external by default, while non-global or explicit opt-in deployments may retain an SDK-bundled engine (see [client-runtime.md](client-runtime.md)). A missing engine is remediated separately before login; it is not a credential failure. Once the binary exists, driving the provider's own login in-product closes the credential gap without putting First Tree in token custody.

## Constraints

- **The browser path requires local topology.** It needs the daemon host to have a desktop browser AND to be the machine the user is at, so the opened page and the localhost callback are reachable — the normal "connect your own computer" onboarding. Headless / remote hosts have no in-product login path: the user completes sign-in on a machine with a browser, or supplies an API key out of band.
- **One Claude auth state.** Claude Code (SDK) and `claude-code-tui` share the same Claude keychain credential, so a single Claude login authenticates both; the TUI's only extra requirement is tmux, never a separate login. The UI must not present the TUI as a second Claude login to perform.
- **Credentials are per-OS-user and stay on the host.** The login writes the provider's standard local credential store under the user running the daemon; refresh / expiry is owned by the runtime, not maintained by First Tree.
- **External-auth runtimes remain explicit.** An Amp, Kimi, OpenCode, or Pi
  credential failure may offer copyable provider-owned recovery guidance, but it
  must not set `pendingAuth` or advertise a First Tree-managed login operation.
  Amp recovery guidance must not embed Amp login URLs, one-time query material,
  or API-key values into durable chat-visible errors.

## Cross-Domain

The login mechanism is a runtime concern — see [client-runtime.md](client-runtime.md) for the artifact/platform capability probe and the provider-failure policy that classifies a `credential` failure. [onboarding.md](../onboarding.md) covers connecting a computer (installing a runtime); authenticating it is no longer a card action but the in-chat login described here.
