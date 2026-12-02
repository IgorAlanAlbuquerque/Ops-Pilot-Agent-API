# Quickstart: Local API through a Quick Tunnel

## Prerequisites

- Windows development machine
- Node.js 22 and project dependencies installed
- GitHub Pages frontend URL

## Install cloudflared

Download and install the 64-bit Windows MSI from [Cloudflare's official downloads](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/). Open a new PowerShell terminal and verify:

```powershell
cloudflared --version
```

## Run the API and start a temporary tunnel

In the repository root, open one PowerShell terminal:

```powershell
$env:OPSPILOT_CORS_ORIGINS = 'https://<owner>.github.io'
npm run dev
```

Replace `<owner>` with the GitHub Pages account name. Use only the origin (scheme and host), not the repository path. Keep this terminal running.

Open a second terminal and start the tunnel to the default local API port:

```powershell
cloudflared tunnel --url http://localhost:3000
```

Copy the `https://....trycloudflare.com` URL printed in the terminal.

## Connect the frontend

1. Open the hosted OpsPilot frontend and select **API settings**.
2. Copy the Quick Tunnel URL, then activate the clipboard-paste button (or paste it manually).
3. Confirm the effective base ends in `/opspilot/` and save.
4. Send a test message to verify the API connection.

The Quick Tunnel hostname is temporary and changes when a new tunnel is created. Repeat the copy/paste steps after restarting `cloudflared`.

## Security and cleanup

A Quick Tunnel makes the local API publicly reachable to anyone with its URL. The current API has no application authentication; CORS is not authentication. Restrict this workflow to development/testing and do not expose production data. Stop `cloudflared` and the local API with Ctrl+C when finished.
