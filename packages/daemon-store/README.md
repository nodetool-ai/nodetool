# @nodetool-ai/daemon-store

Implements NodeTool's `ProcessingContextModelInterfaces` store port over
`nodetool-daemon` RPCs. The provider sidecar uses this package to read and write
assets, rows, generations, timelines, chat state, and secrets through the local
daemon instead of opening SQLite or the keychain directly.

## Exports

- `@nodetool-ai/daemon-store` — `createDaemonStore`, `daemonLocalPath`,
  `entityFromRow`, `ACCEPTED_RECOVERY_GRACE_MS`, and wire helpers.
- `@nodetool-ai/daemon-store/node` — Node.js file helpers for staging and
  importing local asset bytes through the daemon.

## Architecture

- `store.ts` wires `ProcessingContextModelInterfaces` onto a `DaemonCall`
  transport without coupling to a socket implementation.
- `assets.ts`, `rows.ts`, `generations.ts`, `timeline.ts`, `chat.ts`, and
  `models.ts` map store operations to daemon wire methods.
- All file writes go through `assets.stage` and `assets.import` so the daemon
  remains the single owner of the database and project folders.

## Build and test

```bash
npm run build --workspace=packages/daemon-store
npm run lint --workspace=packages/daemon-store
npm run test --workspace=packages/daemon-store
npm run test:loopback --workspace=packages/daemon-store
```
