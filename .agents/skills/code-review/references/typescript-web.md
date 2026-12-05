# TypeScript and web checklist

For diffs under `packages/`, `web/`, `electron/` and `mobile/`. The rules are
in [AGENTS.md](../../../../AGENTS.md),
[Development Standards](../../../../docs/DEVELOPMENT_STANDARDS.md),
[packages/AGENTS.md](../../../../packages/AGENTS.md) and
[web/src/AGENTS.md](../../../../web/src/AGENTS.md). Test, CI and tool-output
checks are in [ci-build.md](ci-build.md).

## Backend packages (`packages/`)

- **Imports**: cross-package imports use `@nodetool-ai/<package>`. A relative
  path into another package, or a path that contains `/dist/`, is a finding.
- **ESM extensions**: a relative import needs `.js`. A missing extension
  passes typecheck and fails at runtime in built packages.
- **Dependency direction**: a new import respects the
  [package dependency order](../../../../packages/AGENTS.md#package-dependency-order).
  Lean packages (`runtime-core`, `execution-core`, `server-minimal`, `cli`)
  gain no dependency on full packages.
- **Decorator packages** load from `dist/`. After a change there, tests are
  valid only when `npm run build:packages` ran first. Check the verification
  the author reports.
- **Runtime data files**: a file loaded relative to `import.meta.url` breaks
  in the packaged Electron backend. It must be registered in
  `PACKAGE_RUNTIME_ASSETS` and loaded with `loadPackageAssetJson`.
- **Protocol types**: a new message or data shape belongs in
  `packages/protocol`, not in a local copy.
- **WebSocket framing**: workflow WebSocket messages use MsgPack and the
  existing serialization helpers. REST uses JSON. `JSON.stringify` on a
  WebSocket send path is `important`.
- **Workspace access**: run files go through `context.workspace` with
  folder-relative paths. Code that branches on local versus cloud storage, or
  uses `context.workspaceDir` or `workspace.localDir` without a null check,
  fails for virtual workspaces.
- **Outbound fetch**: a URL chosen by a caller, provider or model goes through
  `safeFetch` or `fetchExternalMedia`. A check of the initial URL does not
  cover redirects. A new surface is added to the
  [URL Egress Inventory](../../../../docs/url-egress-inventory.md).
- **Resource IDs**: see
  [Resource ID Principles](../../../../AGENTS.md#resource-id-principles). A
  boundary that accepts an agent-visible ID accepts the full ID or an exact
  12-character prefix with a uniqueness check. `startsWith` alone is a
  finding.
- **Errors**: `throw new Error(...)`, never a string. An empty `catch` has a
  comment with the reason. A swallowed error that hides a failed write or a
  failed run is a correctness finding.
- **Streaming nodes**: `genProcess` yields each item. Check for unbounded
  buffers on paths with backpressure.
- **Validation**: input from HTTP, WebSocket, IPC, tools and files is parsed
  with a Zod schema at the boundary.
- **Async**: each promise is awaited or handled. Check new `forEach(async …)`,
  missing `await` on cleanup, and listeners or timers with no removal.

## Web (`web/src/`)

- **Raw MUI imports** outside `ui_primitives/` and `editor_ui/`. A touched UI
  file also migrates its existing raw MUI usage.
- **Design tokens**: raw radius, font size, transition, spacing, color or
  z-index values. See [Design System](../../../../docs/DESIGN.md).
- **Media**: `asset://<id>` and media refs are identifiers. They reach `src`
  or `poster` only as a `ResolvedMediaUrl`, through `ResponsiveImage`,
  `VideoPlayer` or `AudioPlayback` with a `locator` prop.
- **Zustand**: a store read with no selector re-renders on every write. A
  selector that returns a new object needs `useShallow`. `getState()` in a
  render body is a bug.
- **WebSocket**: `new WebSocket(...)` bypasses `GlobalWebSocketManager`.
- **TanStack Query**: server data uses `useQuery` and `useMutation`. A
  mutation invalidates the keys it changes. `useEffect` with `fetch` for
  backend data is a standards finding.
- **ReactFlow**: a new array or object for `nodes`, `edges` or `nodeTypes` on
  each render remounts the canvas content.
- **Effects**: compare each new `useEffect` dependency array with what the
  body reads. Name the stale value and the user action that shows it. An
  effect that subscribes returns a cleanup.
- **Accessibility**: a new interactive element has a role, a label and
  keyboard access.

## Electron (`electron/src/`)

See [Electron security](../../../../docs/DEVELOPMENT_STANDARDS.md#12-electron-security).

- `contextIsolation: true`, `nodeIntegration: false`, no `webSecurity: false`.
- Each new IPC handler validates its input. Renderer input is untrusted. No
  raw argument reaches `fs`, `child_process` or `shell.openExternal` without
  an allowlist.
- Paths relative to `import.meta.url` or `__dirname` are checked against the
  [packaged file layout](../../../../electron/src/AGENTS.md#packaged-file-layout).

## Mobile (`mobile/`)

- `mobile/` is not a root workspace. Scripts use `npm --prefix mobile`.
- The `@nodetool-ai/app-runtime` source mapping agrees across
  `metro.config.js`, `tsconfig.json` and `jest.config.js`.

## Leads

Run these over the changed files only. A hit is a lead. Read the site before
you report it.

```bash
rg "@nodetool-ai/[a-z-]+/dist"                 # dist imports
rg "new WebSocket\("                            # bypasses GlobalWebSocketManager
rg "JSON\.(stringify|parse)" packages/websocket # WebSocket paths only
rg "from ['\"]@mui/material" web/src            # outside ui_primitives/, editor_ui/
rg "as any\b|as unknown as|@ts-ignore|@ts-expect-error"
rg "\bfetch\(" packages                         # caller-chosen URL without safeFetch
```
