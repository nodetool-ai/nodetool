# Host interface, slice 1

The first buildable part of the [host interface](host-interface.md). It adds
the `Host` types, serves them from four implementations for three object
kinds, moves the first node code onto them, and starts the lint rule that
keeps node code off ambient host APIs. Matthias agreed to decisions D1 to D4 of
the proposal on 2026-12-02.

Out of this slice: `watch`, `io.fetch`, `io.exec`, `io.media`,
`storage.assets.url`, every other object kind, the QML module and
`GraphRunner::call`. Each comes in a later slice.

## 1. Deliverables

| # | Deliverable | Package |
|---|---|---|
| A1 | `Host` types, error codes and the `Collection` interface | `runtime-core`, new `src/host.ts` |
| A2 | Row, create, patch and query schemas for assets, storyboards and settings | `protocol`, new `src/api-schemas/host.ts` |
| A3 | `context.host` on `NodeContext`, served by `ProcessingContext` | `runtime-core`, `runtime` |
| A4 | `context.host` in the graph runner's guest context | `native/graph-runner/guest` |
| A5 | `createServerHost(client)`, serving `Host` from a NodeTool server | `sdk` |
| A6 | `createFakeHost()`, in memory, for tests | `runtime-core` |
| A7 | One contract suite run against A3, A4, A5 and A6 | `runtime-core/tests/host-contract/` |
| A8 | Lint rule `host-boundary/no-ambient-host` with a migration baseline | `tools/oxlint/host-boundary/` |
| A9 | First call sites moved: `llm-nodes` scratch files, `video-nodes` storyboard calls | `llm-nodes`, `video-nodes` |

## 2. Types (A1)

```ts
// packages/runtime-core/src/host.ts

export type HostErrorCode =
  | "not_found"     // update or delete of a missing or foreign row
  | "not_granted"   // the backend does not serve this namespace or root
  | "conflict"      // baseUpdatedAt is behind the stored row
  | "invalid"       // input failed its schema
  | "cancelled";    // the run's signal fired

export class HostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    message: string,
    readonly backend: HostBackend
  ) { super(message); }
}

export type HostBackend = "server-context" | "native" | "server-client" | "fake";

export interface Page<Row> {
  rows: Row[];
  next: string | null;
}

export interface Collection<Row, Create, Patch, Query> {
  get(id: string): Promise<Row | null>;
  list(query?: Query, cursor?: string | null): Promise<Page<Row>>;
  create(input: Create): Promise<Row>;
  update(id: string, patch: Patch): Promise<Row>;
  delete(id: string): Promise<void>;
}

export interface ReadOnlyCollection<Row, Query> {
  get(id: string): Promise<Row | null>;
  list(query?: Query, cursor?: string | null): Promise<Page<Row>>;
}

export interface Host {
  readonly backend: HostBackend;
  readonly io: HostIo;
  readonly db: HostDb;
  readonly storage: HostStorage;
  readonly secrets: HostSecrets;
}

export interface HostIo {
  /** A root of files. "project" is the run's project folder, "scratch" a
   *  folder that exists for the run and is removed when it ends. */
  files(root: "project" | "scratch"): Workspace;
}

export interface HostDb {
  readonly assets: ReadOnlyCollection<AssetRow, AssetQuery>;
  readonly storyboards: Collection<
    StoryboardRow, StoryboardCreate, StoryboardPatch, StoryboardQuery>;
  readonly settings: ReadOnlyCollection<SettingRow, SettingQuery>;
}

export interface HostStorage {
  readonly assets: {
    put(bytes: Uint8Array, meta: AssetPut): Promise<AssetRow>;
    read(id: string): Promise<Uint8Array | null>;
  };
}

export interface HostSecrets {
  get(key: string): Promise<string | null>;
  setting(key: string): Promise<string | null>;
}
```

Rules for every implementation:

- `get` returns `null` for a missing row or one owned by someone else. It
  never says which.
- `update` and `delete` throw `not_found` in the same two cases.
- Every call checks the run's signal before and after and throws `cancelled`.
- Input is parsed with the A2 schema before it reaches storage, and a failure
  throws `invalid` with the Zod issues in the message.
- Owner and project come from the context, never from the input.
- Row values are plain JSON. No `Date`, no `Buffer`, no class instances.

`db.assets` is read-only in this slice. Rows are created with
`storage.assets.put`, so bytes never exist without a row.

## 3. Schemas (A2)

Rows reuse the server's existing API schemas, so the server client returns
them unchanged.

| Kind | Row | Create | Patch | Query |
|---|---|---|---|---|
| assets | `assetResponse` without `get_url`, `thumb_url`, `proxy_url` and `proxy_status` | none, see `AssetPut` | none | `{ parent_id?, content_type?, workflow_id?, job_id?, page_size? }`, a subset of `listInput` |
| storyboards | `storyboardResponse` | `createStoryboardInput` without `projectId` | `patchStoryboardInput` plus `baseUpdatedAt?: string` | `{ limit?, recastOf?: { templateId, recastKey } }` |
| settings | new `settingRow`: `{ key, value, description, updated_at: string \| null }` | none | none | `{ keys?: string[] }` |

`AssetPut` is `{ name, contentType, parentId?, nodeId?, metadata?, path? }`,
the fields of today's `createAsset` minus the ones the context supplies.

`settings.get(id)` takes the setting key as its id. Secrets are never rows
here: `secrets.get` reads them.

Assets use snake_case and storyboards camelCase because their API schemas do.
This slice keeps both as they are.

## 4. Mapping from today's members (A3)

`context.host` is new. The 74 existing members stay, so no node breaks. This
table says which members `Host` replaces, now or in a later slice. A member
marked "stays" belongs to the run, not to the host.

| Group | Members | Becomes |
|---|---|---|
| run | `jobId`, `workflowId`, `signal`, `triggerEvent`, `persistOutputAssets`, `sandboxModuleCatalog` | stays |
| messages | all 9 | stays |
| variables | all 7 | stays |
| subgraph | all 5 | stays |
| agents | `getInjectedTool` | `host.tools`, later slice |
| agents | `hasControlEventSupport`, `sendControlEvent`, `setSendControlEvent` | stays |
| secrets | `getSecret`, `getSetting` | `host.secrets.get`, `host.secrets.setting` |
| secrets | `getResolvedSecretValues` | stays (redaction of the run's output) |
| providers | all 12 | `host.providers`, later slice, unchanged signatures |
| assets | `createAsset` | `host.storage.assets.put` |
| assets | `resolveAssetBytes` | `host.storage.assets.read` |
| assets | `getAssetInfo` | `host.db.assets.get` |
| assets | `listFolderAssets` | `host.db.assets.list({ parent_id })` |
| assets | `storage` | `host.storage.temp`, later slice |
| assets | `workspace`, `workspaceDir` | `host.io.files("project")` |
| assets | `localPath` | `host.io.files(root).materialize(path)` |
| assets | `normalizeOutputValue` | stays (shapes the run's output) |
| documents | `getStoryboard`, `listStoryboards`, `findRecastStoryboard`, `createStoryboard`, `updateStoryboard` | `host.db.storyboards` |
| documents | the other 13 | their own collections, later slices |
| documents | `hasModelInterface` | a collection the backend lacks throws `not_granted` |

`ProcessingContext.host` builds each namespace from the members in the last
column, with no second code path. `io.files("scratch")` is a folder from
`workspace.scratchDir()`, removed in the run's cleanup.

Run `npm run check:node-context --workspace=packages/runtime-core` after
adding the member, which regenerates `node-context-members.json`.

## 5. Native guest (A4)

The guest context (`guest/host/context.mjs`) gets a `host` getter built the
same way from its own members and `guest/host/models.mjs`. The storyboard
collection calls the existing model interfaces. `gr_node_context_tests` must
pass with `host` implemented, not declared unavailable.

## 6. Server client (A5)

`createServerHost(client: NodetoolClient)` in `@nodetool-ai/sdk` serves `Host`
from any NodeTool server through the typed tRPC client the SDK already
builds. The base URL and credential are the client's, so local, remote and
cloud servers need no other change.

| Host call | Server call |
|---|---|
| `db.assets.get`, `list` | `assets.get`, `assets.list` |
| `storage.assets.put` | `assets.createUpload`, an upload to its target, `assets.finalizeUpload` |
| `storage.assets.read` | `assets.get`, then a `GET` of its `get_url` |
| `db.storyboards.*` | `storyboards.get`, `list`, `create`, `update`, `delete` |
| `db.settings.*` | `settings.list`, which returns every known setting with its value. Map `env_var` to `key`, drop rows with `is_secret`, and filter by key for `get`. `updated_at` is null for this backend |
| `secrets.*`, `io.files` | throw `not_granted` with backend `server-client` |

`findRecastStoryboard` has no server route. Add a `recastOf` input to
`storyboards.list` that calls the same model method, or the contract case for
it fails for this backend.

Map tRPC error codes to `HostErrorCode`: `NOT_FOUND` to `not_found`,
`CONFLICT` to `conflict`, `BAD_REQUEST` to `invalid`, `FORBIDDEN` and
`UNAUTHORIZED` to `not_granted`.

## 7. Contract suite (A7)

One set of cases in `packages/runtime-core/tests/host-contract/cases.ts`,
exported as a function that takes a factory for a fresh `Host` with an empty
store. Each backend's test file calls it:

| Backend | Where it runs |
|---|---|
| fake | `runtime-core` Vitest |
| server context | `runtime` Vitest, `ProcessingContext` on an in-memory SQLite database |
| server client | `sdk` Vitest, against the in-memory server used by `packages/websocket/src/e2e-server.ts` |
| native | `native/graph-runner/unittests`, a guest script that runs the same cases, selected by `npm run test:affected:native` |

Cases, at least:

1. A storyboard round trip: create, get, list, update, delete, then get
   returns `null`.
2. `update` with a stale `baseUpdatedAt` throws `conflict`.
3. `update` of a missing id throws `not_found`.
4. Invalid create input throws `invalid`.
5. `list` pages with `next` until `null`, and the pages hold every row once.
6. `recastOf` finds the one matching board.
7. `storage.assets.put` then `db.assets.get` returns the row, and
   `storage.assets.read` returns the same bytes.
8. `db.assets.list({ parent_id })` returns the children of a folder.
9. `db.settings.get` returns a stored setting and `null` for an unknown key.
10. A cancelled signal makes the next call throw `cancelled`.
11. A namespace the backend does not serve throws `not_granted` and names the
    backend.
12. Every returned row survives `JSON.parse(JSON.stringify(row))` unchanged.

Prove the suite can fail: break one implementation on purpose, show the
failing case, then restore it.

## 8. Lint rule (A8)

`tools/oxlint/host-boundary/index.mjs`, built like
`tools/oxlint/pack-boundaries/index.mjs`, with a
`migration-baseline.json` of the sites that exist when it lands. It applies to
`packages/*-nodes/src/**` and `packages/nodes-core/src/**` and reports:

- an import of `node:fs`, `node:fs/promises`, `node:child_process` or `fs`,
- a read of `process.env`,
- a call of the global `fetch`.

A site in the baseline passes. A baseline entry with no matching site fails,
so the baseline only shrinks. Register the plugin in `.oxlintrc.json` and add
tests next to `pack-boundaries/tests/`, including one input that must fail.

## 9. First call sites (A9)

- `packages/llm-nodes/src/nodes/shots.ts` and `video-frames.ts` make a temp
  folder with `node:fs` to hand a clip to the media decoder. Replace that with
  `host.io.files("scratch")`: `write` the bytes, `materialize` the path for the
  decoder. Remove both files' baseline entries.
- `packages/video-nodes/src/nodes/storyboard.ts` has five storyboard calls on
  the context. Move them to `host.db.storyboards`.

## 10. Checks

- `npm run check:node-context --workspace=packages/runtime-core`
- The four mandatory checks in the root `AGENTS.md`: `npm run test:affected`,
  `npm run typecheck`, `npm run lint`, and
  `npm run dev:nodetool -- harness gate --base origin/main`
- `npm run test:affected:native` for the guest change
- `npm run codegen:dsl:check` is not affected, because no node's inputs or
  outputs change

## 11. Done when

- All four backends pass the contract suite in CI.
- The three moved files use `context.host` and nothing else for these calls.
- The lint rule is on, with a baseline, and its failing test is shown in the
  PR.
- No existing test changed its expectations.
