# Nodetool Chrome Extension

A minimal Manifest V3 extension that connects your logged-in Chrome browser to
your local Nodetool server over a direct localhost WebSocket CDP relay.

## Build status: manual-only

This package is **intentionally outside the npm workspace** (it is not listed
in the root `package.json` `workspaces` or Turbo pipeline). It builds directly
with TypeScript and Vite and outputs only:

- `dist/manifest.json`
- `dist/background/service-worker.js`
- `dist/popup/popup.html` (plus compiled JS/CSS)
- `dist/assets/icons/*`

## Development

```bash
cd chrome-extension
npm install        # standalone install — not part of the root workspace
npm run typecheck  # tsc --noEmit
npm run build      # vite build -> dist/
npm run dev        # vite build --watch
npm test           # vitest run
npm run clean      # remove dist/
```

## Loading and pairing

1. Run `npm run build` to produce `dist/`.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Click **Load unpacked** and select `chrome-extension/dist`.
4. Open NodeTool **Settings → Integrations → Browser extension** and click
   **Connect extension** to pair in one click (or paste the local WebSocket URL
   and pairing token under **Connection settings** in the extension popup).

## Wire protocol

`src/lib/protocol.ts` is a **mirror** of
`packages/browser/src/extension/protocol.ts`. The extension cannot import from
`packages/`, so both files stay byte-identical apart from their header comments.
Change one, change the other.

The extension connects to `ws://127.0.0.1:<port>/ws/extension?token=<token>`,
sends a `hello` frame advertising `version`, `protocolVersion: 2`, and
`capabilities: ["cdp", "multi-session"]`, maintains a 25-second keepalive alarm
and `{ kind: "ping", ts }` heartbeat, and stops reconnecting if the server
rejects credentials (`4001` or `4003`).
