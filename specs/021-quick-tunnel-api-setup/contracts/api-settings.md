# API Settings UI Contract

## Existing manual configuration

- API settings remain editable in the existing settings dialog.
- Saving normalizes the origin with `/opspilot/` and persists it in the current browser.
- Subsequent chat requests use the saved base URL.

## Clipboard paste action

- A named button reads text only after a maintainer activates it.
- The value is validated and normalized by the same API URL rules as manual input.
- Successful paste updates the field but does not save until the maintainer submits the form.
- Clipboard permission failures, missing clipboard support, empty text, and invalid URLs produce visible feedback.
- The URL input remains manually editable after any clipboard failure.

## Local Quick Tunnel setup

- Install `cloudflared` from Cloudflare's official Windows release.
- Start the API and set `OPSPILOT_CORS_ORIGINS` to the frontend's origin (scheme and host only; no project path).
- Run `cloudflared tunnel --url http://localhost:3000` in a separate terminal.
- Copy the temporary HTTPS URL printed by `cloudflared`; paste it into API settings and save.
- Stop the tunnel with Ctrl+C when finished. Do not use this unauthenticated public API setup for production.
