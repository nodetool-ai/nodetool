# Host interface for nodes and native apps

Node code and native QML apps need the same things from the machine they run
on: files and network, NodeTool's database objects, and stored bytes. Today
node code gets them through a wide context with one method per use, reaches
around it with Node APIs, and QML apps get none of them except over the
server's REST API. This page proposes one small interface with three
namespaces and a few managed services, used by node code and QML alike, with
one implementation on the server and one in the native host.

It extends section 5 of the [full plan](full-plan.md). Nothing here is built.

## 1. What exists today

| # | Finding | Where |
|---|---|---|
| F1 | Node code uses 74 context members. `ProcessingContext` implements them on the server and the graph runner's guest context implements all but five in process | [`node-context.ts`](../../../packages/runtime-core/src/node-context.ts), `node-context-members.json` |
| F2 | Database objects are one method per type and operation: 27 model interface operations such as `getScript`, `createStoryboard`, `updateTimelineSequence` and `upsertEntity`. A new document type adds methods to the interface, the server context and the guest | [`model-interfaces.ts`](../../../packages/runtime-core/src/model-interfaces.ts) |
| F3 | Stored bytes have four entry points: `storage` (temp), the asset store behind `createAsset` and `resolveAssetBytes`, `workspace` for the project folder, and `localPath` | `NodeContextAssets` in `node-context.ts` |
| F4 | Node packages bypass the context. In `packages/*nodes*/src`, 23 files import `node:fs` (13 of them in `video-nodes`), 3 import `node:child_process` (Blender, ManimGX, yt-dlp), 10 read `process.env`, and 13 call `fetch` | `grep` on main at `cc37edb3` |
| F5 | In the graph runner, files, assets, HTTP, media and GPU are C++ host capabilities granted by `HostOptions`. The database is the TypeScript repository (the real Drizzle schema and migrations) running in the guest on SQLite compiled into the runner | [graph runner README](../../../native/graph-runner/README.md#what-node-code-can-reach) |
| F6 | QML has no host interface. `NodeTool.Media`'s asset list polls the server | `native/media/src/AssetListModel.h` |
| F7 | On a desktop, the local server and an in-process runner can share one data folder: `nodetool.sqlite3` and `assets/<user>/<id>.<ext>`. Both open SQLite in WAL mode with a 5 second busy timeout. The node editor's runner already uses that asset folder | `packages/config/src/paths.ts`, `WorkflowSession.cpp` |

F4 is why the in-process runner needs shims for `node:fs` and a parity table
of unavailable exports. F2 and F6 are why a native app cannot list a
storyboard without a server.

## 2. Rules

1. **Granted, never ambient.** Code reaches the machine only through the
   object it is handed. No `node:fs`, `node:child_process`, `process.env` or
   global `fetch` in node packages.
2. **Deny by default.** Each namespace and each root, origin and program is
   granted by the host. A missing grant fails with its name.
3. **Owner and project come from the host.** No call takes a user id. The
   host scopes every database and storage call to the run's owner and
   project.
4. **No host paths cross the interface.** Files are addressed by root and
   relative path, objects by id, bytes by asset id or URI. The exceptions are
   `materialize`, which hands a native decoder a local copy of a file, and
   `io.exec`, which stages files for a host program.
5. **Async, cancellable, streaming where bytes are large.** Every call takes
   the run's signal. Reads and fetches can stream.
6. **One definition, four implementations.** The types live in
   `@nodetool-ai/runtime-core`. The server's run context, the native host, a
   client of a NodeTool server and a test fake implement them, and one
   contract suite runs against all four.
7. **The same names in QML.** A QML app sees the same namespaces and
   operations, adapted to Qt types.
8. **Any backend behind the same interface.** A caller never knows whether
   `Host` is served in process or by a NodeTool server, local, remote or
   cloud. So every operation is a request and a response of plain JSON plus
   byte streams, with cursors for paging and error codes instead of thrown
   host objects. Nothing that only works in one process, such as a live file
   handle or a callback, crosses the interface.

## 3. The interface

```ts
interface Host {
  io: Io;
  db: Db;
  storage: Storage;
  secrets: Secrets;
  providers: Providers;   // as NodeContextProviders today
  tools: Tools;           // injected tools and the permission gate
}
```

### 3.1 `io`: host system

| Member | What it does | Replaces |
|---|---|---|
| `io.files(root)` | The existing `Workspace` interface (`read`, `readText`, `write`, `writeNew`, `exists`, `stat`, `list`, `move`, `copy`, `delete`) over a named root: `project`, `scratch`, or a read-only root the host names. Adds `open(path)` for ranged reads and `watch(path)` | `context.workspace`, `workspaceDir`, direct `node:fs` |
| `io.fetch(request, options)` | WHATWG `fetch` with a streaming body and abort. The host applies the `safeFetch` policy to every URL and redirect. `options.auth: "provider:<id>"` makes the host add that provider's credentials for its registered origins, so keys never reach node code | global `fetch`, `safeFetch`, `fetchExternalMedia`, the `http:request` grant |
| `io.exec(program, args, files)` | Runs a host program the host registered by name, such as `blender`, with input files staged from a root and outputs copied back. Returns exit code, logs and output paths | `node:child_process` in Blender and yt-dlp nodes |
| `io.media`, `io.gpu` | Codec probing, frame reading, encoding and GPU image work, as the runner's `media` and `gpu` capabilities provide today | `node-av`, `sharp` and the native adapters |

### 3.2 `db`: NodeTool objects

One generic collection interface instead of one method per type and
operation:

```ts
interface Collection<Row, Create, Patch, Query> {
  get(id: string): Promise<Row | null>;
  list(query?: Query): Promise<{ rows: Row[]; next: string | null }>;
  create(input: Create): Promise<Row>;
  update(id: string, patch: Patch): Promise<Row | null>;
  delete(id: string): Promise<boolean>;
  watch(query?: Query): AsyncIterable<CollectionChange<Row>>;
}

interface Db {
  assets: Collection<...>;          // rows only, bytes go through storage
  workflows: Collection<...>;
  jobs: Collection<...>;
  threads: Collection<...>;
  messages: Collection<...>;
  scripts: Collection<...>;
  storyboards: Collection<...>;
  imageDocuments: Collection<...>;
  timelineSequences: Collection<...>;
  entities: Collection<...>;
  projects: Collection<...>;
  settings: Collection<...>;
}
```

- Each kind's row, create, patch and query types come from one Zod schema in
  `@nodetool-ai/protocol`, next to the Drizzle table that already exists.
- A collection may omit operations. `jobs` has no `create` for node code, and
  `settings` is read-only to nodes.
- Special queries stay as named query fields, not methods. `findRecastStoryboard`
  becomes `storyboards.list({ recastOf })`.
- `watch` is new. QML list models need it. On the server it maps onto the
  existing `resource_change` bus (`packages/websocket/src/lib/resource-change-bus.ts`).
  The runner's SQLite exposes no update hook, so in process it needs the
  repository to publish its own writes, and `PRAGMA data_version` polling to
  notice commits by another process such as the local server.
- The 27 current methods stay as thin wrappers until node code has moved.

### 3.3 `storage`: bytes

| Member | What it does | Replaces |
|---|---|---|
| `storage.assets.put(bytes, meta)` | Stores bytes and creates the asset row in one step, so bytes never exist without a row | `createAsset`, `updateAssetBytes` |
| `storage.assets.read(id, range?)` | Reads by row and exact key. Never lists a folder: one row lookup, then the exact key | `resolveAssetBytes`, `getAssetInfo` |
| `storage.assets.url(id)` | A URL a viewer can load: a signed URL on the server, a `file:` or `local-media:` URL in process | `normalizeOutputValue` modes `temp_url` and `storage_url` |
| `storage.temp` | Run-scoped bytes (`memory://`), dropped when the run ends | `context.storage` |
| `storage.cache` | Keyed cache with a size limit, per owner | `context.cache` |

### 3.4 Managed services

- `secrets.get(key)` and `secrets.setting(key)`. The only way to read
  configuration. `process.env` is not part of the interface.
- `providers`. Unchanged from `NodeContextProviders`. In process, provider
  calls go through `io.fetch` with `auth`, which is the streaming transport
  in [section 6 of the full plan](full-plan.md#6-provider-bridge).
- `tools`. Injected tool definitions and `permissions.request`.
- Run members stay on the context and are not part of `Host`: job id,
  signal, messages, progress, cost, variables and channels.

## 4. Implementations

| Namespace | Inside the server (`ProcessingContext`) | Native host, in process |
|---|---|---|
| `io.files` | `LocalWorkspace`, object storage workspace | The runner's `files` capability over granted roots |
| `io.fetch` | `safeFetch` with credential injection | The runner's `http` capability, plus the streaming host job |
| `io.exec` | The runtime's host program launcher | New: a host job with a program allowlist |
| `db` | Drizzle on SQLite or Postgres | The same TypeScript repository in the guest, on the local server's `nodetool.sqlite3` (F7) |
| `storage.assets` | `StorageAdapter` on files, S3 or Supabase | The runner's `assets` capability on the local server's asset folder |
| `secrets` | Encrypted secrets table | Keychain, through the host's `secrets` grant |

### Switching to a server

A third implementation, the server client, serves `Host` from a NodeTool
server over its existing API. The same client works for the local desktop
server, a remote self-hosted server and the cloud. Only the base URL and the
credential differ.

| Namespace | Server client |
|---|---|
| `db.assets`, `db.storyboards`, other kinds | The tRPC routers that already exist per kind (`assets`, `storyboards`, `scripts`, `timeline`, `settings` and the rest under `packages/websocket/src/trpc/routers/`) |
| `storage.assets` | `assets.createUpload` and `finalizeUpload` to write, the asset's `get_url` to read |
| `io.files` | The `files` and `workspace` routers, on the server's project folder |
| `watch` | `resource_change` messages on the WebSocket |
| `secrets`, `providers` | Not exposed to the client. Calls that need them run on the server |
| `io.exec`, `io.media`, `io.gpu` | Not exposed. Work that needs them runs as a workflow on the server |

Who picks the backend:

- **Node code** never picks. It runs inside one runner, and that runner's
  context serves `Host`. On the server, `ProcessingContext` serves it
  directly. In the native runner, the guest serves it.
- **A native app** picks once, at start, from one setting: in process, or a
  server URL with a credential from `native/account`. `NodeTool.Host` wraps
  whichever implementation the setting names. App QML is the same in both
  cases.
- **A workflow an app runs** goes to the same backend the app uses. An app on
  a server backend submits its jobs to that server and reads its outputs back
  through `Host`.

A namespace the chosen backend does not serve fails with `not_granted` and
names the backend, so an app can show that a feature needs the other mode.

### QML apps

A QML module `NodeTool.Host` exposes the same namespaces as singletons:
`Files`, `Db`, `Storage`, `Secrets`. Operations return a result object with
`done`, `value` and `error` that QML can bind to. `Db.model("storyboards",
query)` returns a `QAbstractItemModel` driven by `watch`, which replaces
polling such as F6.

Inside a native app, the C++ host already implements `io` and `storage`.
`db` is the one namespace that runs in the guest, because its schema and
migrations are TypeScript. The host calls it through a new runner entry point
for service calls outside a job, `GraphRunner::call(service, json)`, on the
runner's I/O lane.

## 5. Decisions

Matthias agreed to D1 to D4 on 2026-12-02.

| # | Decision | Decided | Reason |
|---|---|---|---|
| D1 | Where `db` runs for QML | In the guest, called through the runner | One schema and one migration path, shared with the server. A C++ repository would be a second copy that drifts. Measure the cost per call in S5 and add a read-only C++ path only if it is too slow |
| D2 | Generic collections or per-type methods | Generic collections | One interface for every document type. A new type is a schema, not three edits |
| D3 | How to enforce rule 1 | A lint rule on node packages, with the F4 files moved first | Without it, the guest keeps needing shims |
| D4 | Shared local data | The native host opens the local server's data folder, and refuses a database whose schema version differs from its own | The app, Studio and the native editors see the same objects with no server running. A guest that migrates the shared file could break the installed server |

### Changes of 2026-12-02

[Section 10 of the native Host design](host-interface-native.md#10-changes-to-agreed-decisions-and-to-8138)
is approved by the implementation order of 2026-12-02. It changes the decisions above as follows.

- D1: `db` still runs in a guest. The native host uses two service guests that take no jobs. They import the real TypeScript read and write functions. Nothing runs on the job worker.
- D2: Generic collections stay for the TypeScript interface. In C++, rows have `get` and `list`. Documents have `load` and `save` with a base revision and a result.
- D4: The native host still opens the local server's data folder. It adds a durable `change_log` and a proof of the folder, and then opens the paths that the server names. Both need small server changes.
- Rules 4 and 8: They hold for node code and QML. The C++ media store gives in-process C++ a reader on an open file, and no path.
- D3: No change.

PR #8138 stays open and merges on its own schedule. It brings the TypeScript `Host` types and the `host-boundary` lint rule. Section 10 lists its native parts that stay.

## 6. Steps

The first slice (S1 to S3 for three kinds) is specified in
[host interface, slice 1](host-interface-slice-1.md).

| # | Step | Done when |
|---|---|---|
| S1 | Add the `Host` types to `runtime-core` and expose them as `context.host`. `ProcessingContext` implements them by wrapping its current members | Server tests pass and one node uses `context.host` |
| S2 | The guest context implements `context.host` over its capabilities | `gr_node_context_tests` covers the new members |
| S3 | Move the F4 files to `io`, then turn on the lint rule | No node package imports `node:fs`, `node:child_process` or reads `process.env` |
| S4 | Generic `db` collections with Zod schemas. Old document methods become wrappers | The 27 operations route through collections |
| S5 | `GraphRunner::call` and the `NodeTool.Host` QML module. First consumer: an asset list model on the local database | A QML list shows local assets with no server process, and updates when a run creates one |
| S6 | One contract suite run against the server context, the guest, the server client and the fake | The suite runs in CI for all four |

## 7. Open questions

| # | Question |
|---|---|
| Q1 | Does `io.exec` belong in native apps at all, or only on the server and the desktop backend? |
| Q2 | Should `watch` be part of the node interface, or only of QML and server clients? |
| Q3 | How is the schema version stored and compared for D4? |
| Q4 | Which roots besides `project` and `scratch` does a native app need, for example the user's chosen output folder? |
