# Phase 0 Research: Quick Tunnel API Setup

## Decision: Reuse the browser Clipboard API for an explicit paste action

**Decision**: Read text with `navigator.clipboard.readText()` only when the maintainer activates the paste button in API settings.

**Rationale**: The hosted frontend is served over HTTPS, and the platform clipboard API supports a user-initiated read. This avoids adding a local helper or asking the frontend to discover a changing tunnel URL.

**Alternatives considered**:
- Automatically discover the Quick Tunnel URL: rejected because the URL is printed by the local `cloudflared` process and the browser has no supported direct access to that process.
- Add a local helper service: rejected because it adds another process and interface solely to transfer a URL that the maintainer can copy.
- Require manual typing only: rejected because an explicit paste button reduces mistakes while preserving the existing editable field as fallback.

**Sources**:
- [MDN: Clipboard.readText()](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/readText)

## Decision: Normalize pasted URL using existing API configuration logic

**Decision**: Send clipboard text through `normalizeApiBase` and the existing save path.

**Rationale**: The existing helper validates HTTP/HTTPS, disallows URL credentials, queries and fragments, and adds `/opspilot/`. Reusing it keeps pasted and typed configuration behavior consistent.

**Alternatives considered**:
- Add custom URL parsing in the component: rejected because it duplicates validation and may diverge from saved API configuration.
- Persist automatically on paste: rejected because the maintainer should review and explicitly save the selected API base.

**Source**:
- Existing `web/src/services/api-config.ts`.

## Decision: Use a Cloudflare Quick Tunnel only for local development/testing

**Decision**: Document the official Windows MSI installation, `cloudflared tunnel --url http://localhost:3000`, and the frontend-origin CORS setting. Make the public exposure warning prominent.

**Rationale**: Quick Tunnels provide a temporary `trycloudflare.com` hostname without account or domain setup, but anyone with the URL can reach the forwarded service and the hostname changes when recreated. The current OpsPilot API has no application authentication; CORS only affects browser enforcement and does not authenticate callers.

**Alternatives considered**:
- Use a named Cloudflare Tunnel: rejected for this feature because it requires a stable hostname/account configuration beyond the requested local Quick Tunnel workflow.
- Treat the temporary public URL as a production endpoint: rejected because the API is unauthenticated and Quick Tunnels have no uptime guarantee.

**Sources**:
- [Cloudflare Docs: Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
- [Cloudflare Docs: cloudflared downloads](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/)
- Existing `src/http/server.ts` CORS and chat endpoint configuration.
