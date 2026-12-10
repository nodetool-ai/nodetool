# @nodetool-ai/sidecar

Local provider sidecar for native NodeTool apps. Serves tier 1 generation
commands, model and credit tRPC routes, and provider MCP tools on loopback while
persisting all data through `nodetool-daemon` (`@nodetool-ai/daemon-store`).

## Design rules

- Never opens SQLite or the OS keychain directly. Every read and write goes
  through `nodetool-daemon` via `@nodetool-ai/daemon-client`.
- Ships as one ES module (`dist/sidecar.mjs`) with zero `.node` native addons.
  `scripts/check-bundle.mjs` enforces the dependency closure and native-addon
  stub guards.
- Uses the LGPL `ffmpeg` helper (`NODETOOL_FFMPEG_PATH` or `PATH`) via
  `@nodetool-ai/runtime/ffmpeg-codecs` for audio decode, fast MP3 speech
  uploads, and partial video window trims.

## Endpoints

- `GET /health` — liveness and daemon readiness probe.
- WebSocket (MsgPack) — tier 1 generation and transcription commands
  (`commands.ts`, `session.ts`).
- `POST /mcp` — provider MCP tools (`find_model`, `list_providers`,
  `list_models`, `generate_text`, `transcribe_audio`).
- `/trpc/*` — model catalog, provider configuration, credit balance, and
  settings routes (`routes/`).

## Build, bundle, and test

```bash
npm run build --workspace=packages/sidecar
npm run bundle --workspace=packages/sidecar
npm run check:bundle --workspace=packages/sidecar
npm run lint --workspace=packages/sidecar
npm run test --workspace=packages/sidecar
npm run test:loopback --workspace=packages/sidecar
```
