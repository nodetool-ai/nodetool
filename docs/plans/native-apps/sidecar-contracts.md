# Sidecar contracts

**Navigation:** [Sidecar plan](sidecar.md) → Contracts

The interfaces between the steps of the [sidecar plan](sidecar.md). One step
writes each contract, and later steps use it. Change a contract here first,
then change the code of both sides.

## Contract A: the TypeScript daemon client (T1 writes it, T4 uses it)

```ts
export interface DaemonIdentity { kind: "trusted"; name: string }
export interface ConnectOptions {
  dataDir: string;               // the data folder of the daemon
  identity: DaemonIdentity;
  want?: string[];               // capabilities the caller requires
  daemonPath?: string;           // the nodetool-daemon binary to start
  start?: boolean;               // default true: start the daemon when no endpoint answers
}
export interface CallResult { result: unknown; payload?: Uint8Array }
export class DaemonError extends Error { readonly code: string; readonly details?: unknown }
export class DaemonClient {
  static connect(options: ConnectOptions): Promise<DaemonClient>;
  readonly capabilities: ReadonlySet<string>;   // from welcome
  call(method: string, params?: unknown, payload?: Uint8Array,
       options?: { signal?: AbortSignal }): Promise<CallResult>;
  close(): Promise<void>;
}
```

`connect` rejects with code `missing_capability` before any request when a
`want` entry is not in the daemon's capabilities. A daemon error answer
rejects `call` with a `DaemonError` that carries the daemon's code and
details. Keep this API even where the wire names differ, and map them.

## Contract B: generic row operations (T2 writes them, T4 uses them)

Section 4.2 of sidecar.md is the specification.

- Kinds: `prediction`, `generation_attempt`, `generation_output`,
  `generation_attachment`, over `nodetool_predictions`,
  `nodetool_generation_attempts`, `nodetool_generation_outputs` and
  `nodetool_generation_attachments` (schemas in `packages/models/src/schema/`).
- Row fields use the SQLite column names. A column that the schema declares
  with `jsonText` travels as a JSON value, and the daemon stores its JSON text.
  A boolean column travels as `true` or `false`.
- `conflict` is the error code of a failed `expect` or `check`, with details
  `{ current: { <each expect column>: <value> } }`, or of an existing id on
  `rows.put`.
- The daemon advertises the capability `rows.generic.v1`.
- Each table of the four kinds has the integer column `row_version` (not
  null, default 0), since migration 20261212_000001. The daemon keeps it: a
  `rows.put` stores 0, and each `rows.patch` and each patch in a `rows.batch`
  adds 1 in the same statement. A `check` adds nothing. A put row or a `set`
  that names `row_version` is refused with `invalid`. An `expect` can name
  it, so a write fenced on the `row_version` of a read fails with `conflict`
  after any other write of the row, also one in the same millisecond. A
  fence must not rely on `updated_at` for this. The Drizzle store does not
  change the column.
- `nodetool_generation_outputs.pending_import` (JSON `{handle, assetId}`,
  nullable) exists since commit e015fca699, migration 20261211_000001. A daemon
  build bundles migrate.bin from `packages/models` dist, which is built.

## Contract C: the port methods (T3 writes them, T4 and T5 use them)

T3 adds them to `packages/runtime-core/src/model-interfaces.ts` and documents
each one there with TSDoc. Each method must map onto the operations of
contract B plus `assets.stage`, `assets.import`, `secrets.get` and
`settings.list`. TypeScript owns every state transition (rule R7).

Three daemon methods serve the asset and timeline port methods:

- `assets.discard {handle}` (capability `assets.discard.v1`, grant
  `assets.write` on `import` or `bytes`) removes the staging file and the
  journal entry of a handle that reached no import, and answers `{}`. An
  unknown handle, or one of another user, is `not_found`. A handle whose
  import committed is `conflict`. The daemon store calls it when the bytes
  of `createAssetFromStream` or `createAssetFromFile` fail, the stream is
  aborted, or `onStaged` throws. A failed discard is left to the sweep at
  the close of the connection.
- `documents.save {kind: "timeline", ...}` takes the payload
  `{document, ops}` (capability `documents.ops.v1`). `ops` is a list of
  `{tool, input}` with a tool name and an input object, as `DocumentChangeOp`.
  Another shape is `invalid`. The one `updated` event of the save carries
  `ops`. Ops whose JSON text is above 256 KiB, a replay of the mutation id,
  and a save with no ops give an event with none, which an editor takes as a
  whole document.
- `assets.localPath {id}` (capability `assets.localPath.v1`, trusted
  sessions only) answers `{path}`: the absolute path, with links resolved, of
  the regular file of an owned asset inside its project folder. An asset
  with no workspace path is an old server asset, looked up as
  `<data folder>/assets/<user id>/<file>`, then `<data folder>/assets/<file>`,
  with the file names of `assetFileNameCandidates`. An unknown or foreign
  id, an external file, a link and a missing file are `not_found`. The
  daemon store uses it for `readAssetBytes` when the host passes no
  `localPath`.

## Contract D: the sidecar process (T6)

Both T6 workers build against this. Change it only through the coordinator.

- Program: `node sidecar.mjs`. In a package, `sidecar.mjs` sits in `backend/`
  beside `runtime/node` (`runtime/node.exe` on Windows). In a development run,
  `NT_SIDECAR_SCRIPT` names the bundle (`packages/sidecar/dist/sidecar.mjs`).
- Arguments: `--data-dir <absolute folder>`: the data folder whose daemon the
  sidecar uses (the folder `DaemonClient.connect({dataDir})` takes).
  `--exit-on-stdin-close`: the sidecar exits when its stdin reaches end of
  file. The app passes it, and its QProcess holds the write end of that pipe.
  The pipe closes when the app ends for any reason, SIGKILL or a crash
  included. The chat provider sidecar (`native/providers`) ends the same way.
- Environment the app sets:
  - `PORT`: a free loopback port that the app picked. The sidecar listens on
    `127.0.0.1:$PORT` only.
  - `NODETOOL_SIDECAR_TOKEN`: at least 32 characters. Required: with no token
    or a shorter one the sidecar exits with status 2 before it listens.
  - `NODETOOL_DAEMON_PATH`: the daemon executable (the client cannot find it
    beside `process.execPath`, which is the Node binary).
  - `NODE_COMPILE_CACHE`: optional.
  - `NODETOOL_SIDECAR_FAL_ORIGIN`: for tests only. The app never sets it. An
    http origin on `127.0.0.1` or `[::1]`, such as `http://127.0.0.1:8123`.
    The fal queue calls and the fal storage upload go to it in place of
    `queue.fal.run` and `rest.fal.ai`, and a result file on it is read without
    the public host check. Any other value is exit status 2 before the sidecar
    listens.
- Health: `GET /health` answers 200 with `{"ok":true,"service":"nodetool-sidecar"}`
  once the sidecar is connected to the daemon, and needs no token. Before that,
  or while the daemon is unreachable, it answers 503. Nothing else is served
  without the token.
- `/ws`: the upgrade needs `Authorization: Bearer <token>`. Without it, or with
  another token, the answer is HTTP 401 and no upgrade. The protocol is the one
  the full server speaks on `/ws` for the same messages, in MsgPack (binary) and
  in text mode after `{"command":"set_mode","data":{"mode":"text"}}`, which the
  native GenerationTransport sends first (see
  native/timeline/src/ai/GenerationTransport.cpp for the acknowledgment it waits
  for). Tier 1 messages: `generate_media`, `lookup_generations`,
  `cancel_generation`, `generate_text`, `transcribe_audio`. Any other command
  answers an error message with the text "This needs a NodeTool server." and
  keeps the socket open.
- Stop: SIGTERM or SIGINT ends the sidecar within 5 s, and so does the end of
  stdin with `--exit-on-stdin-close`. A request in flight is left to recovery.
  The sidecar also exits when the daemon connection cannot be restored for
  60 s.
- Logs: one line per event on stdout and stderr; the app merges both into
  `sidecar.log`. No key, token or secret ever appears in a log line.
