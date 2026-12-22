# Changelog

## 0.3.0 - 21.12.2026

- `portmii.registerPortmiiTools(server, { only? })` registers Portmii's free tools on an official MCP SDK v1 or v2 server. First tool: `portmii_account` (plan, calls left, included tools, upgrade link). It is not metered. The text for the agent is in `content` and in `structuredContent.message`, because some clients show the model only `structuredContent`. Tool arguments from the agent are forwarded; Portmii checks them against the tool's type and drops unknown fields. New Portmii tools appear after an SDK update unless `only` pins the list.
- `quotaHints: true` appends Portmii's short text to a tool result when 5 or fewer calls are left. `portmii.tool(name, handler, { structuredHint: true })` also puts it into `structuredContent.portmiiHint`; a tool with an `outputSchema` must declare that field.
- Denials for a tool outside the customer's plan (`entitlement_missing`) or an exhausted usage limit (`usage_limit_exceeded`) now carry Portmii's agent text with an upgrade link as the error message. Older Portmii responses without that text keep the previous messages.
- Portmii returns a more detailed error/status description on how to upgrade your plan

## 0.2.1 - 01.11.2026

- Updated ci workflow and dependencies.

## 0.2.0 - 01.11.2026

Your server now decides access; Portmii's answer is input.

- **Breaking:** `onUnavailable: 'deny' | 'allow'` is required. It applies when Portmii cannot answer (network error, timeout, `5xx`, `feature_disabled`, `dependency_unavailable`). A missing or invalid value throws `INVALID_CONFIG`.
- `authorize(decision)` hook for calls Portmii denies. `decision` has `toolName`, `reasonCode` and, when sent, `grant`. Without the hook, denied calls fail as before.
- `onUnmetered({ toolName, reason })` is called before a tool runs without a usage reservation.
- `PortmiiError.grant` carries the subscription facts of a denial.

## 0.1.0 - Unreleased

Initial release.

- `createPortmii({ authType, serverUrl })` with `providerKey` and `baseUrl` defaulting to `PORTMII_PROVIDER_KEY` and `PORTMII_BASE_URL`.
- `portmii.auth` middleware: OAuth protected-resource metadata, `401` discovery challenge, OAuth token verification via Portmii's JWKS and customer API keys.
- `portmii.tool(name, handler)` for the official MCP SDK v1 and v2: reserve usage, run, then commit or release.
- Automatic retries of network errors, timeouts and `5xx` responses with a stable idempotency key.
- `PortmiiError` with stable codes, including `INVALID_CONFIG` for setup errors.
- Node.js `^20.19.0 || >=22.12.0`, ESM and CommonJS.
