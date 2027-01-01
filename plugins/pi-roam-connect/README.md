# NodeTool Connect

Shared Pi Roam plugin that connects Creative Canvas, Timeline, and Sketch to a live NodeTool server without exposing NodeTool URLs or credentials to browsers.

## Features

- **Global-inheritable `ConnectionKind`:** Configure a loopback (`http://127.0.0.1:7777`) or remote HTTPS NodeTool server once in Global settings, with optional `ntk_...` bearer token stored in `pi.secrets`, daily USD budget cap, and optional agent auto-approve threshold.
- **Cross-plugin Chord contract:** Serves `@nodetool-ai/pi-roam-shared/connect.ts` (`nodetool.connect` v1) so sibling plugins can call `ConnectService` when installed and degrade cleanly offline.
- **Streaming media proxy:** `GET /x/nodetool.connect/media/:workspace/:thing/:media/:variant` (signed `SignIns.urlToken`, `abortWhenLost` mid-stream revocation, HTTP `Range` 206/416, `ETag` refresh) and `POST /x/nodetool.connect/upload/:workspace/:thing` (up to 2 GiB streaming upload with orphan `deleteAsset` cleanup).
- **Connection-wide Run Ledger & Crash Recovery:** Commits `state = "sent"` and reserves budget before writing to `/ws`, never auto-resends on disconnect/restart, reconciles via `lookup_generations` or `reconnect_job` (`last_seq`) with job lookup fallback, and settles final cost atomically.

## Development

```bash
npm run setup
npm run format && npm run check && npm test && npm run test:page
```
