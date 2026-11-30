# Electron Guidelines

**Navigation**: [Root AGENTS.md](../../AGENTS.md) → **Electron**

> **Read [docs/DEVELOPMENT_STANDARDS.md §12 Electron Security](../../docs/DEVELOPMENT_STANDARDS.md#12-electron-security) first.** It is the canonical source for Electron security, IPC, sandboxing, and platform standards. The rules below are the area-specific overlay.

Desktop application wrapping the NodeTool web UI with native capabilities (local file system, SQLite, Python/Conda integration).

## Prerequisites

- **Use the Node version in [`.nvmrc`](../../.nvmrc).** The development launcher checks that version and passes its executable to the backend. The backend runs on vanilla Node, so `better-sqlite3` is rebuilt against Node headers by `electron/scripts/rebuild-native.mjs`, invoked from the repo root `postinstall`.
- Use `nvm use` from the repo root (reads `.nvmrc`).
- `npm install`/`npm ci` runs the rebuild automatically (from the root `postinstall`, after reify). To force a rebuild: `npm run rebuild:native` (root) or `npm --prefix electron run rebuild:native`.
- **electron-builder does not rebuild native modules** (`npmRebuild: false` in `electron-builder.json`). The app `files` exclude every ABI-locked module, and the packed backend's copies are rebuilt against the bundled Node inside `afterPack` (`scripts/after-pack.cjs`) — so the default Electron-ABI rebuild only ever clobbered the workspace's Node-ABI `better-sqlite3`, breaking the dev backend until the next `rebuild:native`.
- **One macOS backend bundle feeds both the arm64 and x64 apps.** The release job stages it on an arm64 runner, so npm installs only arm64 per-arch packages. `afterPack` retargets the x64 app: it swaps each foreign-arch package (`@napi-rs/canvas-darwin-*`, `@img/sharp-*`, `@seydx/node-av-*`, `@msgpackr-extract/*`, `@esbuild/*`) for its counterpart from the registry, prunes `node-web-audio-api` prebuilds, and rebuilds node-gyp modules whose Mach-O arch differs. A foreign-arch package with no declared counterpart fails the build.

## Build, Lint & Test

```bash
cd electron
npm install              # Install dependencies
npm start                # Start Electron app (requires built web)
npm run build            # Production build (tsc + vite + electron-builder)
npm run vite:build       # Vite build only (main + preload)
npm run typecheck        # TypeScript check
npm run lint             # oxlint
npm run lint:fix         # Auto-fix lint issues
npm test                 # Run unit tests
npm run test:coverage    # Unit tests with coverage
```

### Packaged file layout

The packaged backend is one esbuild bundle (`resources/backend/server.mjs`), so every file the backend resolves relative to `import.meta.url` — provider `*-manifest.json` files, example workflows, `package://` assets — must be staged next to it by the repo-root `scripts/bundle-backend.mjs`. In dev these resolve through normal package resolution, so a staging gap only breaks the packaged app.

Data files a package loads at runtime go through one guarded path: declare the file in `PACKAGE_RUNTIME_ASSETS` (`packages/config/src/package-asset-registry.ts`) and load it with `loadPackageAssetJson` from `@nodetool-ai/config` — never with `readFileSync(new URL(...))` or `createRequire` directly. The accessor resolves both layouts, rejects unregistered files immediately in dev, and records outcomes for diagnostics (`getPackageAssetResolutions`). The registry also drives packaging: the repo-root `scripts/bundle-backend.mjs` stages every entry (and fails on a `dist/*-manifest.json` that isn't registered), and `scripts/verify-backend-bundle.mjs` (run automatically after bundling, also `npm run verify:backend-bundle`) re-checks the final artifact — manifests referenced by `server.mjs`, examples, assets, webgpu dawn binaries, and the esbuild binary the sandbox compiler spawns.

electron-builder copies the production tree of `electron/package.json` into `app.asar`. Keep `dependencies` to the modules `dist-electron/main.js` requires at runtime: the main-process externals in `vite.config.ts`. Put everything Vite inlines in `devDependencies`. The backend has its own modules under `resources/backend`, so a workspace package listed here ships a second copy of its whole dependency graph.

A large library that only some nodes use belongs in `RUNTIME_PACKAGES` (`packages/runtime-install/src/packages/definitions.ts`), not in the bundle. Declare it as an optional peer (plus a devDependency) of the package that imports it, add its id to `RuntimePackageId` in `@nodetool-ai/protocol` and `src/types.d.ts`, and load it through `importOptionalModule` from `@nodetool-ai/config`, which falls back to the optional-node root the Package Manager installs into. On failure throw `missingRuntimePackageError` from `@nodetool-ai/protocol`, so the editor offers the install. List it in `ESBUILD_ONLY_EXTERNAL_PACKAGES` in `scripts/bundle-backend.mjs` so the bundle neither inlines nor stages it, or in `COMMON_EXTERNAL_PACKAGES` when the Docker image should still ship it. A library another staged package imports statically cannot move.

### Development Modes

```bash
# From repo root:
npm run electron            # Build web + Electron, then start
npm run electron:dev        # Start against web Vite server (requires active conda env)
```

### Tests

This workspace has no Playwright suite — main-process behavior is covered by
the Jest tests in `src/__tests__/`. Browser-level E2E lives in `web/`.

`src/__tests__/ipc.surface.test.ts` (harness `electron-ipc-surface`) reads the
preloads and the main-process sources and fails when an IPC channel has one
end missing: an `invoke` with no handler, a `send` with no `ipcMain.on`, a
subscription with no emitter, or the reverse of each. It recognizes
`ipcRenderer.invoke`/`send`/`sendSync`, `createEventSubscription`,
`createIpcMainHandler`/`ipcMain.handle`, `ipcMain.on`, `webContents.send` and
`broadcastToWindows`. A new call shape fails the suite until the scanner
learns it.

## Key Technologies

| Library | Version | Purpose |
|---------|---------|---------|
| Electron | [`package.json`](../package.json) | Desktop shell |
| React | 19.2 | UI framework |
| TypeScript | 7 native CLI / 6 API compatibility | Type safety and compiler tooling |
| Zustand | 5.0 | State management |
| Vite | 8.0 | Build tool (main + preload processes) |
| better-sqlite3 | — | Local SQLite database |
| sharp | — | Image processing |
| sqlite-vec | — | Vector embeddings |

## Architecture

```
electron/src/
├── main.ts              # Main process entry point
├── preload.ts           # Preload script (contextBridge)
├── config.ts            # Conda environment detection
├── WorkflowRunner.ts    # Workflow execution in main process
└── components/          # React components for Electron UI
```

**Process model**: Main process (Node.js) ↔ Preload script (contextBridge) ↔ Renderer process (React).

### Vaults (multiple databases)

A **vault** is a switchable, isolated data store — its own SQLite database plus
its own assets and vector-store directories. It lets a user keep separate sets
of workflows/data apart and switch between them from the desktop app. This is
distinct from the in-database `nodetool_workspaces` concept (a per-user working
directory for file tools); vaults sit one level above the database.

- `vaults.ts` — source of truth: the vault list + active id are persisted in
  `settings.yaml` (`vaults`, `activeVaultId`). The built-in **Default** vault
  has `null` paths, meaning "use the backend defaults", so existing installs are
  untouched. `getActiveVaultEnv()` returns `DB_PATH`/`ASSET_FOLDER`/
  `VECTORSTORE_DB_PATH` overrides for the active vault.
- `server.ts` merges those overrides into the backend's environment at startup
  (skipped when an external `DATABASE_URL` is set — vaults are SQLite-only).
- `vaultSwitch.ts` — `applyVaultSwitch(id)`: persist active id → restart the
  backend (so it opens the new database) → re-register shortcuts → reload the
  main window. Restarting the process is intentional: the backend holds its
  SQLite connection in a singleton, so a clean restart beats a live swap.
- UI: a native **Vaults** menu (quick switch + "Manage Vaults…", which opens
  the in-app settings) and a Vaults section in the web settings
  (`web/src/components/menus/VaultsSettings.tsx`) for create / rename / delete /
  switch, over `window.api.vaults.*` (IPC `VAULT_*`).

### VST instruments

Timeline tracks can play third-party VST3 instruments. Plug-ins never load into
Electron: `vstHost.ts` runs NodeToolVstHost as a child process and talks to it
in JSON lines. The helper's JUCE source, protocol and build are in
[native/vst-host](../../native/vst-host/README.md). `npm run build:vst-host`
stages it in `electron/vst-host/`, which electron-builder packs as
`resources/vst-host/`. The helper is found through `NODETOOL_VST_HOST`, then
that folder, then `<userData>/vst-host/`. The renderer reaches it over
`window.api.vst.*` (IPC `VST_*`).

- Every plug-in path a request names must appear in the helper's own scan.
  The renderer cannot point the helper at another library.
- Renders come back through a temporary file that main creates and deletes.
- The browser build has no host. A VST track is silent there, and its device
  view says why.

### Cloud account

The desktop app shares the cloud sign-in of the node editor and the timeline.
`cloudAccount.ts` runs nodetool-account-helper, which links the native account
library, and talks to it in JSON lines. The helper, its protocol and its build
are in [native/account-helper](../../native/account-helper/README.md).
`node electron/scripts/build-account-helper.mjs` stages it in
`electron/account-helper/`, packed as `resources/account-helper/`.

- Main sends the helper's HTTP requests over HTTPS to the cloud server's
  origin only, with no redirects, and opens only `<origin>/oauth/authorize`.
- The renderer reaches it over `window.api.cloudAccount.*` (IPC
  `CLOUD_ACCOUNT_*`) and receives the account state, never a token.
- Cloud requests and transfer calls go over `window.api.cloud.*` (IPC
  `CLOUD_REQUEST`, `CLOUD_TRANSFER`). `cloudRequests.ts` applies the list of
  routes and sends a helper `http` message only when it matches a pending
  request. Media loads through the `nodetool-cloud:` scheme, which maps to
  `/api/assets/*` and `/api/storage/*` on the signed-in server only.
- Run on a cloud document uses `window.api.cloud.socket.*` (IPC
  `CLOUD_SOCKET_*`, D25). `cloudSocket.ts` opens `/ws` on the signed-in
  server with a token from the helper and relays frames. A socket belongs to
  the window that opened it and closes when that window goes away or the
  account signs out.
- A cloud document opens in the cloud window (D27, `cloudWindow.ts`). Only
  main decides which window that is: the page reads its server and account
  once at boot (IPC `CLOUD_WINDOW_ORIGIN`). The window uses its own session
  partition, so its persisted stores never mix with the local window's, and
  closes when the account signs out or changes. A ready page is told first
  (IPC `CLOUD_WINDOW_CLOSING`) and writes its drafts, then answers
  (`CLOUD_WINDOW_FLUSHED`), or the window closes after `CLOSE_GRACE_MS`. Main
  destroys the window, because a page with unsaved documents refuses a close
  request. A document opened during that wait opens once the old window is
  gone. A request, transfer or
  socket from a cloud window of another account is refused, and another
  account signing in ends the pending requests and sockets of the first.
  The window's session has no local client token, so its drafts go through
  `cloudLocal.ts` (IPC `CLOUD_LOCAL_CALL`), which names the server key and
  account itself.
- File > Publish to Cloud… and File > Synchronize… send menu events to the
  main window, whose `CloudTransferHost` opens the review sheet. The entries
  are enabled only while the main window reports a project folder with a full
  id and a signed-in account (IPC `MENU_SET_CLOUD_TRANSFER`, accepted from the
  main window only).
- Unlike the VST host, the helper is never loaded from the user data folder.

## Rules

Desktop UI in `electron/src/components/` follows [UX Guidelines](../../docs/UX_GUIDELINES.md), as the web UI does.

### Security (Critical — non-negotiable)

> See [DEVELOPMENT_STANDARDS §12](../../docs/DEVELOPMENT_STANDARDS.md#12-electron-security) for the full checklist (CSP, auto-update signing, `setWindowOpenHandler`, sandbox flag, `webSecurity`).

- **`contextIsolation: true`** on every `BrowserWindow`. No exceptions.
- **`nodeIntegration: false`** on every `BrowserWindow`. No exceptions.
- **`sandbox: true`** on renderer windows whenever possible.
- **`webSecurity: true`** — never disable.
- **Always** use `contextBridge.exposeInMainWorld` for IPC. Never assign to `window` directly.
- **Validate every IPC input with Zod** in the main process before acting on it. Untrusted renderer is the attacker model.
- **`shell.openExternal`** only with an allowlisted URL scheme (`https:`, `mailto:`). Never pass user input directly.
- **`webContents.setWindowOpenHandler`** denies all by default; allow specific URLs only.
- **No `eval`, no `new Function`** anywhere in main or preload.
- **Auto-update** must verify code signatures (`electron-updater` with publisher verification).
- **CSP** is set in production builds. **target**: drop `'unsafe-inline'` for scripts.

### IPC Communication

- Define IPC channels as string constants — never use string literals inline.
- Use `ipcMain.handle` / `ipcRenderer.invoke` for request-response (async).
- Use `webContents.send` / `ipcRenderer.on` for main-to-renderer events.
- Always clean up IPC listeners when windows are destroyed.
- IPC handlers wrap their body in try/catch and return a discriminated `{ ok: true, data } | { ok: false, error }` — never throw across the IPC boundary.
- Every IPC handler is span-instrumented for tracing. See [DEVELOPMENT_STANDARDS §17](../../docs/DEVELOPMENT_STANDARDS.md#17-observability).

### Platform Code

- Guard platform-specific code with `process.platform` checks (`darwin`, `win32`, `linux`).
- Test on macOS, Windows, and Linux.
- Use `path.join()` for file paths — never hardcode path separators.

### Performance

- Use worker threads for heavy operations in the main process.
- Implement proper cleanup on app quit (close DB connections, stop servers).
- Use lazy loading for non-critical modules in the main process.
- The Electron app bundles the backend server — it starts on launch and stops on quit.

### Conda Integration

- The app detects the active Conda environment via `config.ts`.
- Python-based nodes (HuggingFace, MLX) require a Conda environment with the correct dependencies.
