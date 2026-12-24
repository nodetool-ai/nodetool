# @nodetool-ai/native-services

Zero-dependency leaf package holding NodeTool's declarative native service
catalog, binary locator, and one-shot process runner primitives.

## Exports

| Subpath | Runtime | Contents |
|---|---|---|
| `@nodetool-ai/native-services/catalog` | Browser and Node (zero `node:` imports) | Static `catalog.json` import, family/service metadata, stage protocol versions, target helpers |
| `@nodetool-ai/native-services/backend-selection` | Browser and Node (zero `node:` imports) | Pure backend-selection rules shared across `websocket`, `cli-local`, `cli`, and diagnostics |
| `@nodetool-ai/native-services/locator` | Node | Per-service binary and companion-asset resolution (`ResolvedService`), host-anchor metadata, `resolveSidecarNode()` |
| `@nodetool-ai/native-services/process` | Node | `clampTimeoutMs`, `BoundedUtf8Buffer`, `runOneShotProcess`, `startOneShotProcess`, `cleanupDirectoryWithRetry`, and per-service environment allowlist builders |
| `@nodetool-ai/native-services/catalog.json` | JSON | Declarative inventory read by both TypeScript and release scripts |

## Package families

- `daemon` (`@nodetool-ai/daemon-<target>`, hosted by `@nodetool-ai/daemon-client`):
  ships `nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`,
  `nodetool-realtime`, and `nodetool-mcp-relay` across 5 targets (`darwin-arm64`,
  `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64`).
- `native-runtime` (`@nodetool-ai/native-runtime-<target>`, hosted by
  `@nodetool-ai/native-runtime`): ships `nodetool-graph-runner` and
  `timeline-document-service` (`protocolVersion: 2`) across 4 targets
  (`darwin-arm64`, `darwin-x64`, `linux-x64`, `win32-x64`).

## Verification

```bash
./node_modules/.bin/tsc -p packages/native-services/tsconfig.json
TMPDIR=/private/tmp NODETOOL_DAEMON=0 ./node_modules/.bin/vitest run --config packages/native-services/vitest.config.ts
```
