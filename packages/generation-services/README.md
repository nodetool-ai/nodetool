# @nodetool-ai/generation-services

Shared media generation services that run on `ProcessingContextModelInterfaces`.
Both the full NodeTool server (`@nodetool-ai/websocket`) and the local provider
sidecar (`@nodetool-ai/sidecar`) execute the same generation handlers, durable
attempt lifecycle, cost tracking, and recovery worker through their respective
store implementations.

## Exports

- `@nodetool-ai/generation-services` — `DirectGenerationService`,
  `runMusicGeneration`, `createGenerationRecoveryWorker`,
  `createFalRecoveryQueueProvider`, `linkGenerationAssets`, ledger, cancel,
  lifecycle, webhook inbox, and model catalog helpers.
- `@nodetool-ai/generation-services/testing` — store conformance test helpers
  used to verify parity across database and daemon store implementations.

## Modules

- `handlers/` — direct image, video, audio, music, speech, and transcription
  generation handlers (`DirectGenerationService`, `music.ts`, `references.ts`).
- `lifecycle.ts` and `recovery-worker.ts` — durable generation submission,
  lease-based polling, cancellation (`cancel.ts`), and recovery adapters.
- `ledger.ts`, `pricing.ts`, and `tracker.ts` — generation ledger rows, cost
  accounting, and asset-to-generation links.

## Build and test

```bash
npm run build --workspace=packages/generation-services
npm run lint --workspace=packages/generation-services
npm run test --workspace=packages/generation-services
```
