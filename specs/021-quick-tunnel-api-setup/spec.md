# Feature Specification: Quick Tunnel API Setup

**Feature Branch**: `[021-quick-tunnel-api-setup]`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "Install and configure cloudflared tunnel on the local machine and allow the frontend API URL to be changed in the interface, including a button to paste the copied Quick Tunnel URL."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Connect the web app to a local API (Priority: P1)

A maintainer runs the API on their own computer, starts a temporary Cloudflare Quick Tunnel, and connects the web app to that API using the URL shown by the tunnel.

**Why this priority**: This is the primary workflow for testing the hosted web app against a locally running API.

**Independent Test**: Copy a valid HTTPS Quick Tunnel URL, use the API settings interface to paste and save it, and verify that the effective API base contains the tunnel host and `/opspilot/`.

**Acceptance Scenarios**:

1. **Given** API settings are open and a valid Quick Tunnel URL is copied, **When** the maintainer activates the paste action, **Then** the API URL field is populated with that URL.
2. **Given** the tunnel URL is populated, **When** the maintainer saves the settings, **Then** the normalized API base is saved and used for chat requests.
3. **Given** clipboard access is unavailable or contains an invalid URL, **When** the maintainer activates the paste action, **Then** the interface explains the problem and leaves manual editing available.
4. **Given** the Quick Tunnel is restarted and receives a different URL, **When** the maintainer copies and pastes the new URL, **Then** the frontend can be reconfigured without rebuilding or redeploying it.

---

### User Story 2 - Set up a temporary local tunnel safely (Priority: P2)

A maintainer follows repository instructions to install and run `cloudflared` locally, configure the local API for the hosted frontend origin, and understand that the temporary tunnel exposes the API publicly.

**Why this priority**: Clear setup and safety guidance prevents configuration errors and accidental use of an unauthenticated public API for production.

**Independent Test**: Follow the documented local setup steps, start the API and a Quick Tunnel, and identify the browser origin setting and the development/testing-only security limitation.

**Acceptance Scenarios**:

1. **Given** the maintainer has a supported Windows development machine, **When** they follow the setup instructions, **Then** they can install `cloudflared` and start a temporary tunnel to the local API.
2. **Given** the API is accessed from the hosted frontend, **When** the maintainer configures the API's allowed browser origin, **Then** requests from that site are accepted by the API's CORS policy.
3. **Given** the tunnel is active, **When** the maintainer reads the security guidance, **Then** they are warned that the API is publicly reachable and that the tunnel is for development/testing only until application authentication is available.

### Edge Cases

- The clipboard API is unavailable, permission is denied, or clipboard contents are empty.
- Clipboard contents are not an HTTP or HTTPS API origin, or contain credentials, query parameters, or a fragment.
- A copied URL has a trailing slash or already includes `/opspilot/`.
- The Quick Tunnel URL changes after `cloudflared` restarts.
- The hosted frontend uses HTTPS while the configured API URL is not HTTPS.
- CORS is not configured to allow the hosted frontend origin.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Maintainers MUST be able to edit and save the API URL from the frontend interface.
- **FR-002**: The API settings interface MUST provide an explicit user action to populate the URL field from clipboard contents.
- **FR-003**: The interface MUST validate clipboard contents as an HTTP or HTTPS URL and MUST surface clipboard permission and validation errors without preventing manual entry.
- **FR-004**: A saved API URL MUST use the normalized `/opspilot/` API path and MUST be used for subsequent chat requests.
- **FR-005**: The API URL MUST remain configurable at runtime without rebuilding the static frontend.
- **FR-006**: The README MUST explain how to install `cloudflared` on Windows, start a temporary Quick Tunnel to the local API, copy its public URL, configure the API's allowed frontend origin, and enter the tunnel URL in the frontend.
- **FR-007**: The documentation MUST state that Quick Tunnel URLs are temporary and can change after restart.
- **FR-008**: The documentation MUST warn that a tunnel makes the API publicly reachable and MUST limit the documented workflow to development/testing while the API lacks application authentication.
- **FR-009**: The interface MUST retain manual API URL editing when clipboard access is unavailable.

### Key Entities

- **API base URL**: The endpoint origin selected by a maintainer and normalized with the API path.
- **Quick Tunnel URL**: A temporary public HTTPS address that forwards requests to the local API.
- **Clipboard contents**: User-selected text read only after an explicit paste action in API settings.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A maintainer can configure a copied valid tunnel URL from the interface in at most three actions after opening API settings.
- **SC-002**: 100% of invalid URL and clipboard-access failures produce a visible explanation while preserving manual URL editing.
- **SC-003**: A changed Quick Tunnel URL can be applied without rebuilding or redeploying the frontend.
- **SC-004**: The README contains the complete install, run, CORS, paste, and development/testing security steps in one place.

## Assumptions

- The API runs locally on port `3000` unless configured otherwise.
- The maintainer starts the API and `cloudflared` separately; the frontend does not install, launch, or discover the tunnel process.
- The feature targets the existing Windows development workflow and Cloudflare Quick Tunnels, not named tunnels or production hosting.
- Application-level authentication is not part of this feature; therefore public tunnel use is for development/testing only.
