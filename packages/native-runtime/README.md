# @nodetool-ai/native-runtime

Locates the prebuilt `nodetool-graph-runner` and `timeline-document-service`
executables and the shared QuickJS `modules/guest.js` bundle, and provides a
typed client for executing workflows with `nodetool-graph-runner`.

```ts
import {
  documentServiceBinary,
  graphRunnerBinary,
  graphRunnerGuestBundle,
  runGraph
} from "@nodetool-ai/native-runtime";

const runner = graphRunnerBinary();
const guest = graphRunnerGuestBundle();
const docService = documentServiceBinary();

const result = await runGraph({
  graph: { nodes: [], edges: [] },
  params: {},
  noDaemon: true
});
```

## Graph runner client

- `runGraph(options)` executes `nodetool-graph-runner run`, streams stdout
  `ProcessingMessage` NDJSON lines through `onMessage`, and returns parsed
  `status`, `outputs`, `error`, and `messages`.
- `startGraphRun(options)` returns a cancellable handle (`cancel()`, `result`,
  `pid`, `args`).
- `compileGuestBundle(options)` runs `nodetool-graph-runner compile` to build a
  QuickJS bytecode `.bin` bundle from `modules/guest.js`.
- `benchGraphRunnerLoad(options)` runs `nodetool-graph-runner run --bench-load`
  and parses resident memory counters.
- `resolveGraphRunnerRuntime()` and `isGraphRunnerAvailable()` check whether
  both the runner binary and guest bundle are discoverable.

## Platform packages

`@nodetool-ai/native-runtime-<platform>-<arch>` ships both
`nodetool-graph-runner` and `timeline-document-service` inside `bin/` next to
one shared `bin/lib/` directory so ICU, OpenSSL, and GLib are not duplicated
across packages. Platform-independent `modules/guest.js` (and its generated
`modules/THIRD_PARTY_NOTICES.txt`) ships once inside `@nodetool-ai/native-runtime`
rather than being duplicated in each OS tarball.

[`platforms.json`](platforms.json) lists the published platforms. A release
attaches them to `optionalDependencies` on this package. Checked-in manifests
omit `optionalDependencies` so local checkouts use local CMake builds. The macOS
packages (`@nodetool-ai/native-runtime-darwin-arm64` and
`@nodetool-ai/native-runtime-darwin-x64`) require macOS 15.0 or later.
