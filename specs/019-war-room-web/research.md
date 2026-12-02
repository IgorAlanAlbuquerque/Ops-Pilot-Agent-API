# Phase 0 Research: War Room Web

## Decision: Separate Vite application

**Decision**: Create `web/` as an independent Vite and React TypeScript application.

**Rationale**: The repository currently has no frontend. Separation keeps browser dependencies and build output isolated from Node, Express, and MCP entrypoints.

**Alternatives considered**:
- Server-rendered pages: rejected because the feature requires a reactive chat and trace UI.
- React in `src/`: rejected because browser code would mix with server entrypoints.

## Decision: API base composition

**Decision**: Configure an origin, normalize it, and compose `/opspilot/chat`. Preserve `/chat` as a compatibility route.

**Rationale**: The requested base is `/opspilot/`, while the existing endpoint is `/chat`. Prefixing supports the desired base without breaking current clients.

**Alternatives considered**:
- Store a complete `/chat` URL: rejected because settings should represent an API base.
- Replace `/chat` immediately: rejected because existing scripts and clients use it.

## Decision: CORS

**Decision**: Add native Express CORS middleware with exact origins read from `OPSPILOT_CORS_ORIGINS`, a comma-separated allowlist.

**Rationale**: The browser may run on a separate Vite origin. Exact allowlisting avoids exposing the API broadly.

**Alternatives considered**:
- A wildcard origin: rejected for this operational interface.
- Vite proxy-only: insufficient for separately deployed frontend origins.

## Decision: Typed response parsing

**Decision**: Use Zod in the browser API adapter. Known trace events use a discriminated union; unknown events use a safe generic fallback.

**Rationale**: Existing server events are typed and can be validated before rendering.

**Alternatives considered**:
- Unchecked `unknown` payloads: rejected because components need stable contracts.
- Raw JSON for every event: rejected because the UI must present typed trace states.

## Decision: Approval card

**Decision**: Render HTTP 202 as a pending card and make approve or deny a terminal client state.

**Rationale**: The specification requires a human decision card but the existing API has no decision endpoint.

**Alternatives considered**:
- Automatic mutation: deferred because no server contract is specified.
- Dismiss after a click: rejected because the selected decision should remain visible.

## Decision: Browser persistence

**Decision**: Persist only API URL and theme preference.

**Rationale**: This satisfies configuration persistence without defining an unexpected chat-retention policy.

**Alternatives considered**:
- Persist full conversations: rejected due to unspecified retention and privacy requirements.
- Persist credentials: rejected because credentials are not part of the feature and must not be stored.
