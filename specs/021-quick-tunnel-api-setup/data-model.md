# Phase 1 Data Model: Quick Tunnel API Setup

No new persistent entities are introduced. The feature reuses the existing browser-local API base setting.

## ApiBaseUrl

- `value`: HTTP or HTTPS URL entered or pasted by the maintainer.
- `normalizedValue`: URL with the API's `/opspilot/` path, produced by `normalizeApiBase`.
- `persistence`: Existing `localStorage` key `opspilot.apiBase`, written only when the maintainer saves.
- Validation: Reject unsupported protocols, credentials, query strings, and fragments.

## Clipboard input lifecycle

1. The maintainer activates the paste button.
2. The browser returns clipboard text or rejects the read.
3. Returned text is validated and normalized before it replaces the editable field.
4. The maintainer reviews and saves the URL through the existing settings flow.
5. Clipboard errors leave manual input usable and do not write to storage.
