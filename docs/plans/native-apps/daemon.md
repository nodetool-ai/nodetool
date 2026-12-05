# NodeTool daemon: design

One process owns a data folder. It holds `writer.lock`, it is the only process
that opens the SQLite database, and many native apps use it at the same time
over a same-user local transport.

This page is a design. No code exists for it. Context: [vision](vision.md),
[full plan](full-plan.md) (sections 10, 12 and 13) and the
[architecture review](architecture-review.md) (F3, single writer).

Codes: `G` is a fixed input decision, `F` a finding about existing code, `D` a
decision of this design, `S` an integration step, `Q` an open question. Every
claim about existing code carries a `file:line` reference. A claim that was not
checked says "unverified".

## 1. Fixed inputs

| Code | Input |
|---|---|
| G1 | One owner. The daemon holds `writer.lock` and is the only process that opens SQLite. Apps, the in-app graph runner and agent tools never open it. |
| G2 | C++. No JavaScript in the daemon and no SQL on the wire. Apps send typed operations. |
| G3 | Data only: documents with the server's save rules, rows, settings, secrets, the change feed, schema checks and asset writes. Workflow execution, media decode, provider calls and UI stay in the app. |
| G4 | Same OS user is the whole security model. No TCP port. Windows: named pipe restricted to the user's SID with `PIPE_REJECT_REMOTE_CLIENTS`. macOS and Linux: Unix socket in a `0700` folder. |
| G5 | Mini apps get manifest grants that the daemon enforces on every operation. Grants guard against agent mistakes. First-party editors connect as trusted clients. |
| G6 | Secrets live in the daemon. |
| G7 | Windows and macOS are first targets. |
| G8 | Start on demand, stop when idle, exactly one daemon per data folder. |
| G9 | Built separately. Code that uses `AppHost`'s services does not change. |

## 2. What exists

### 2.1 Inventory

| Area | Fact | Evidence |
|---|---|---|
| `AppHost` | Two modes, `Local` and `Remote`. Accessors return `Documents`, `Rows`, `MediaStore`, `Settings`, `Secrets` by `shared_ptr`. | `native/app-host/include/nodetool/app_host/app_host.h:35-38`, `:150-156` |
| `AppHost::openLocal` | Opens `Datastore` (takes `writer.lock`), then `documents::local`, `rows::local`, `media::local`, `settings::module` or memory, and `LazyKeychainSecrets`. | `native/app-host/src/app_host.cpp:554`, `:588`, `:595`, `:873`, `:880-885`, `:895` |
| `AppHost::openRemote` | One `ServerSession`, then the server backends of the same five interfaces. | `native/app-host/src/app_host.cpp:953`, `:968`, `:975-976`, `:999` |
| `WriterLock` | Exclusive advisory OS lock on `<dataDir>/writer.lock`. `flock` on POSIX, `LockFileEx` on Windows. A second holder gets `Errc::Busy`. The file records `pid`, `instanceId`, `appName`. A crash frees it. | `native/datastore/include/nodetool/datastore/writer_lock.h:10-34`, `native/datastore/src/writer_lock.cpp:43`, `:158` |
| `Datastore` | Owns the lock, a `WriteLane`, a `ReadLane` and the `ChangeBus`. Both lanes are QuickJS guests that run the TypeScript model code. | `native/datastore/include/nodetool/datastore/datastore.h:44-49`, `:86-92`, `:143-148` |
| Write module | Procedures `migrate`, `save`, `load`, `settings.list`, `settings.update`, `settings.toolRules`, `settings.setToolRule`. `save` calls the same `documents.procedures.save` as the server. | `native/graph-runner/guest/modules/documents/manifest.json`, `native/graph-runner/guest/modules/documents/entry.mjs:64-92` |
| Read module | `documents.load` plus `get`, `getMany`, `list` for ten row kinds (31 procedures). | `native/rows/src/generated/reads_module.h:19-49` |
| `ChangeBus` | In-process, thread-safe. Event fields: `kind`, `id`, `projectId`, `change`, `revision`, `writerInstanceId`, `schemaVersion`, `ownerId`. No sequence numbers. | `native/datastore/include/nodetool/datastore/change_bus.h:14-23`, `:29-43` |
| `Documents` | `load`, `create`, `save`, `remove`, `watch`, `grants`, `setProject`, `instanceId`, `shutdown`. `SaveRequest` carries `mutationId`, `base` and an `editingInstance` override. | `native/documents/include/nodetool/documents/documents.h:48-55`, `:138-154` |
| `LocalDocuments` | Calls write procedures `load`, `save`, `create`, `remove`. `create` and `remove` return `Unsupported` when the module lacks them. The write lane publishes `editingInstance` as the event writer. | `native/documents/src/local.cpp:249`, `:366`, `:397`, `:451`, `native/datastore/src/datastore.cpp:319` |
| `Rows` | `get`, `getMany`, `list`, `listPage`, `loadDocument`, `watch`. Read only. Results are JSON `Bytes`. | `native/rows/include/nodetool/rows/rows.h:77-94` |
| `Settings` | `list`, `update`, `alwaysAllowed`, `setToolRule`. Local backend is `settings::module(ModuleCall)`. | `native/settings/include/nodetool/settings/settings.h:24-58` |
| `Secrets` | `list`, `set`, `remove`, `check`, `source`. Local backend reads `SecretItems`. The default is `keychainItems()`, service `ai.nodetool.provider`. | `native/secrets/include/nodetool/secrets/secrets.h:30-56`, `native/secrets/src/secrets.cpp:25`, `:53-65` |
| Secret storage | macOS: Keychain generic password. Windows: Credential Manager `CRED_TYPE_GENERIC`. Linux: libsecret. Value limit 2560 bytes. No DPAPI call in the tree. | `native/account/src/keychain_mac.cpp:143-204`, `native/account/src/keychain_win.cpp:63-96`, `native/account/src/keychain_linux.cpp:64-114`, `native/account/include/nodetool/account/keychain_store.h:29` |
| `MediaStore` | Leases and byte readers only. No write, upload or import. | `native/media-store/include/nodetool/media/media.h:116-131` |
| `ServerSession` | tRPC over HTTP: `GET /trpc/<proc>?input=` and `POST /trpc/<proc>`. `Transport` is abstract and injectable. The change feed is a separate WebSocket on `/ws` with no sequence numbers. | `native/server-session/src/session.cpp:804-810`, `native/server-session/include/nodetool/session/transport.h:59-75`, `native/server-session/src/change_feed.cpp:93`, `:858-881` |
| `nodetool_net` | libcurl. No Unix socket or named pipe support. | `native/net/CMakeLists.txt:19` |
| `nodetool_protocol` | Generated DTOs, `nlohmann::json` codecs and strict validators for ten domains, plus `refsOf`. No MsgPack codec. | `native/protocol/README.md:38-49`, `native/protocol/include/nodetool/protocol/validation.h`, `native/protocol/include/nodetool/protocol/refs.h` |
| `TimelineHost` | Wraps `AppHost`. Adds the remote change client and the local autosave folder name. | `native/timeline/src/server/TimelineHost.h:58-62`, `:68-136`, `native/timeline/src/server/TimelineHost.cpp:54-67` |
| Graph runner guest | `openModelRepository` opens its own SQLite handle from `--models-db`, runs its own DDL, takes no lock and applies none of the server save rules. It exposes 57 model methods. | `native/graph-runner/guest/host/models.mjs:23-36`, `:69-107`, `native/graph-runner/guest/host/models-documents.mjs:1-4`, `:225-244` |
| Save rules | One TypeScript function for the server and the write lane. | `packages/document-services/src/save.ts:113-198`, `packages/document-services/src/save-rules.ts:73-129` |
| Save contract table | `DOCUMENT_SAVE_CONTRACT` runs against any `ContractHost`. | `packages/document-services/src/contract.ts:52`, `:419` |
| Node server | Takes `writer.lock` as `nodetool-server` before it opens SQLite. Writes `server.instance.json` under `server.instance.lock`. | `packages/websocket/src/server.ts:1498-1533`, `packages/websocket/src/lib/server-instance.ts:149-156`, `:495` |
| Bundled-server leases | The timeline keeps its bundled Node server alive with one `QLockFile` per joined process. | `native/timeline/src/server/BundledServer.cpp:193-212` |

### 2.2 Findings that change the brief

**F1. The local backends run JavaScript.** G2 names `nodetool_datastore` and
the local backends of documents and rows as C++ pieces to link. Their write and
read paths execute QuickJS bytecode (`datastore.h:44-49`, `:86-92`). Linking
them puts JavaScript in the daemon. The JavaScript-free pieces are
`WriterLock`, `ChangeBus`, `nodetool_protocol`, the keychain stores and the
timeline validator (`native/documents/src/validation.cpp:95-101`). D11 and Q1
resolve this.

**F2. The schema is not owned by Drizzle migrations.** SQLite migrations are a
TypeScript array (`packages/models/src/migrations/versions.ts:1245`, newest
`20261210_000001` at `:6121`). Applied versions are rows in
`_nodetool_migrations` (`packages/models/src/migrations/state.ts:27`,
`runner.ts:105`). The only Drizzle folder is for Postgres. Section 8 uses the
real mechanism.

**F3. Nothing refuses a database that is too new.** `MigrationRunner.migrate`
ignores applied versions it does not know (`packages/models/src/migrations/runner.ts:315-385`).
`gr::SqliteSchemaGuard` implements the check
(`native/graph-runner/include/nodetool/sqlite_schema_guard.h:23-48`) and no
host sets it.

**F4. The graph runner already breaks G1.** Its guest opens the database
beside a `Datastore` that holds the lock (2.1, graph runner row).

**F5. Three call sites reach past the interfaces.**

| Site | Use |
|---|---|
| `native/timeline/src/server/TimelineList/TimelineListController.cpp:299-313`, `:595`, `:672-674` | `datastore()->hasWriteProcedure`, `callWrite("projects.create")`, `callWrite("timeline.update")`. Each use null-checks `datastore()`. |
| `native/document-editor/src/host/DocumentEditorHost.cpp:864` | Opens its own `Datastore` and calls `callRead("versions.list")`. |
| `native/app-host/src/app_host.cpp:698` | The default `resolveAsset` asks the store for `hasReadProcedure("assets.get")`. |

**F6. Entity writes exist only against a server.** `EntityLibrary` refuses
without one (`native/timeline/src/entities/EntityLibrary.cpp:415`). It needs
`assets.update` with `expected_metadata` (`:444-482`), `projects.assignDocument`
(`:488-490`) and an upload (`:534`, `:562`). No local procedure covers them.

**F7. Local apps do not share a data folder today.** The timeline's local mode
uses `AppLocalDataLocation` (`native/timeline/src/app/startup/LocalDatastoreStartup.cpp:69`).
The account helper uses `NodeTool/native` under the generic data location
(`native/account-helper/README.md`, "Shared data directory"). Node uses
`~/.local/share/nodetool` or `%APPDATA%\nodetool` (`packages/config/src/paths.ts:54-68`).
See Q2.

## 3. The seam

**D1. The daemon plugs in as client-side implementations of the existing
service interfaces, composed inside `AppHost::openLocal`.** `HostMode` stays
`Local`.

| Candidate | Verdict | Reason |
|---|---|---|
| Remote mode over a new `Transport` | Rejected | The server backends speak tRPC as HTTP requests with URL-encoded input (`session.cpp:804-810`), so the daemon would have to imitate an HTTP server. The change feed does not go through `Transport` (`change_feed.cpp:93`). About 40 `isLocal()` branches would take server paths that assume a Node server, for example `EntityLibrary.cpp:143-165` and `BundledServer.cpp:219`. Hello, grants and leases have no place in it. |
| Third `HostMode` | Rejected | Every `isLocal()` and `isRemote()` branch in app code would need a third case. That breaks G9. |
| Client-side implementations of `Documents`, `Rows`, `Settings`, `Secrets` | Chosen | The four interfaces are abstract and already have three backends each. App code holds them by `shared_ptr` and cannot tell backends apart. `mode()` stays `Local`, which is true: there is no Node server. |

What `openLocal` builds in daemon mode:

| Service | In-process today | Daemon mode |
|---|---|---|
| Foundation | `Datastore::open` (`app_host.cpp:554`) | `daemon::Client::connect` (new) |
| `documents()` | `documents::local::open` (`:588`) | `daemon::openDocuments(client, grants)` |
| `rows()` | `rows::local::open` (`:595`) | `daemon::openRows(client, grants)` |
| `settings()` | `settings::module(writeCaller())` (`:882`) | `settings::module(client->moduleCall())`. `ModuleCall` is already the seam (`settings.h:38`, `:46`). |
| `secrets()` | `LazyKeychainSecrets` (`:895`) | `daemon::openSecrets(client, checker)` |
| `media()` | `media::local::open` (`:873`) | Unchanged. Media decode and file reads stay in the app (G3). The resolver reads rows through `rows()`. |
| `datastore()` | The `Datastore` | `nullptr` |
| `holdsWriterLock()` | `true` | `false`. The daemon holds it. |

Selection is a field on `LocalOptions`, so callers do not change:

```cpp
enum class LocalOwner : std::uint8_t { Auto, InProcess, Daemon };
// LocalOptions additions
LocalOwner owner = LocalOwner::Auto;
std::filesystem::path appManifest;   // empty: trusted first-party client
```

`Auto` reads `NODETOOL_DAEMON` (`1` daemon, `0` in process). The default for an
unset variable is in process until S6 and daemon after it.

**D2. The daemon and a local Node server exclude each other through
`writer.lock`, with no second lock.** Both take the same lock before they open
SQLite (`server.ts:1498-1533`). The loser reads the holder's `appName`
from the lock file:

| Holder | Daemon start result | Client result |
|---|---|---|
| `nodetool-daemon` | Exit 0. Another daemon won the race. | Connect to it. |
| `nodetool-server` | Exit 4. | `Errc::ServerOwnsFolder` (`native/core/include/nodetool/core/result.h:21-25`). `Error.subject` holds `baseUrl` from `server.instance.json`. The app opens remote mode against that server, as it does today. |
| Any other app | Exit 4. | `Errc::Busy` with the holder name, formatted by `formatWriterLockError` (`app_host.h:91`). |

A Node server that starts while the daemon runs gets its existing lock error
and names `nodetool-daemon` as the holder. The daemon does not hand the folder
over while clients are connected.

## 4. Wire protocol

### 4.1 Transport

| Platform | Endpoint | Protection |
|---|---|---|
| macOS, Linux | Unix stream socket `<rt>/nodetool-daemon/<key>.sock` | `<rt>/nodetool-daemon` has mode `0700`. The client refuses a folder that is a symlink, has another owner or has another mode. |
| Windows | `\\.\pipe\nodetool-daemon-<key>`, byte mode, overlapped | DACL grants `GENERIC_ALL` to the current user's SID only. `PIPE_REJECT_REMOTE_CLIENTS`. `FILE_FLAG_FIRST_PIPE_INSTANCE` on the first instance. The client opens with `SECURITY_SQOS_PRESENT \| SECURITY_IDENTIFICATION`. |

`<rt>` is `$XDG_RUNTIME_DIR` on Linux (fallback `/tmp/nodetool-<uid>`) and the
per-user temporary folder from `confstr(_CS_DARWIN_USER_TEMP_DIR)` on macOS.
The data folder is not used, because `sun_path` holds 104 bytes on macOS.
`<key>` is the first 16 hex characters of SHA-256 over the canonical data
folder path. On Windows the user's SID string and a newline come before the
path.

One connection per client process and data folder. All services and the graph
runner share it.

### 4.2 Framing

**D3. A frame is a little-endian length prefix, a small JSON header and an
optional opaque payload.**

| Offset | Size | Field | Rule |
|---|---|---|---|
| 0 | 4 | `frameLen` | `u32` LE. Bytes after this field. Minimum 8. |
| 4 | 1 | `type` | See below. |
| 5 | 1 | `flags` | 0 in version 1. A receiver rejects other values. |
| 6 | 2 | reserved | 0. |
| 8 | 4 | `headerLen` | `u32` LE. |
| 12 | `headerLen` | header | One UTF-8 JSON object. |
| 12 + `headerLen` | `frameLen - 8 - headerLen` | payload | Opaque bytes. Its meaning comes from the method. |

| `type` | Name | Direction |
|---|---|---|
| 1 | `hello` | client to daemon |
| 2 | `welcome` | daemon to client |
| 3 | `request` | client to daemon |
| 4 | `response` | daemon to client |
| 5 | `event` | daemon to client |
| 6 | `cancel` | client to daemon |
| 7 | `goodbye` | both |

Limits: `headerLen` at most 1 MiB. Payload at most `limits.maxPayloadBytes`
from `welcome`, default 64 MiB. Before `welcome`, `frameLen` is at most 64 KiB.
A frame that breaks a limit or does not parse is a `protocol` error. The daemon
sends `goodbye` and closes the connection.

**D4. Headers are JSON. Bodies travel as raw payload bytes.**

| Option | Verdict | Reason |
|---|---|---|
| JSON envelope with the body inside | Rejected | A 5 MB document would be escaped or parsed again at each hop. The review measured about 68 ms for one such pass (`architecture-review.md`, F7). |
| MsgPack | Rejected | `nodetool_protocol` has no MsgPack codec. The validators take `nlohmann::json`. The interfaces already carry JSON `Bytes` (`documents.h:43`, `rows.h:77-94`). MsgPack would add a conversion on both sides and remove none. |
| JSON header plus raw payload | Chosen | Headers stay under 1 KB and can be read in a log and written by hand in a harness. A document body, a row page or a list result passes through as the bytes the backend produced. The daemon parses a body once, in the validator. |

Typed fields in a header use the names of the `nodetool_protocol` DTOs. Payload
bytes for rows and documents are the JSON those DTOs decode
(`native/rows/include/nodetool/rows/typed.h:20-44`).

### 4.3 Handshake, session and capabilities

The client sends `hello` first. The daemon answers `welcome` or `goodbye`.

`hello` header:

| Field | Type | Meaning |
|---|---|---|
| `protocol` | `{min, max}` | Wire versions the client speaks. Version 1 is this page. |
| `client` | `{name, version, pid}` | Diagnostics and the upgrade rule (6.5). |
| `instance` | 32 hex | The client's editing instance. It becomes `writerInstance` on events from this client's writes. |
| `userId` | string | Owner id. `"1"` in local mode (`app_host.h:50`). |
| `app` | `{kind: "trusted", name}` or `{kind: "mini", id, manifestPath, manifestHash}` | Identity (5.3). |
| `projectId` | string, optional | Session project. Same meaning as `setProject`. |
| `want` | string[] | Capabilities the client needs. A missing one fails the handshake. |

`welcome` header:

| Field | Type | Meaning |
|---|---|---|
| `protocol` | number | Highest version in both ranges. |
| `daemon` | `{version, pid, instanceId}` | `instanceId` is the feed epoch (4.6). |
| `session` | number | Session id for logs. |
| `schemaVersion` | string | Latest applied migration. |
| `capabilities` | string[] | Everything this daemon serves. |
| `grants` | object | The effective grant set (5.1). |
| `limits` | `{maxPayloadBytes, maxInflight, eventQueue}` | Defaults 64 MiB, 64, 1024. |
| `idleTimeoutMs` | number | Information only. |

Capabilities group the methods of section 7. A daemon lists a capability only
when every method in it has a backend.

| Capability | Methods |
|---|---|
| `documents.core.v1` | `documents.load`, `documents.save` |
| `documents.lifecycle.v1` | `documents.create`, `documents.remove`, `documents.rename`, `documents.versions`, `projects.assignDocument` |
| `rows.read.v1` | `rows.get`, `rows.getMany`, `rows.list`, `rows.loadDocument` |
| `rows.write.v1` | `projects.*`, `threads.*`, `messages.create`, `workflows.*` writes, `entities.*` writes |
| `settings.v1` | `settings.*` |
| `secrets.v1` | `secrets.*` |
| `assets.write.v1` | `assets.updateMetadata`, `assets.import`, `assets.replaceBytes` |
| `changes.v1` | `changes.subscribe`, `changes.unsubscribe`, events |

There is no authentication step. The transport admits only the same user (G4),
and identity is a declaration (5.3).

### 4.4 Requests and responses

`request` header:

| Field | Type | Meaning |
|---|---|---|
| `id` | number | Unique per connection, starts at 1, increases. |
| `method` | string | Section 7. |
| `priority` | 0, 1 or 2 | `Interactive`, `Default`, `Background` (`result.h:92`). Default 1. |
| `params` | object | Typed per method. |

`response` header: `{id, ok: true, result}` or `{id, ok: false, error}`.
`error` is `{code, message, retryable, data}`. A method states whether its
request or response carries a payload.

### 4.5 Errors

| `code` | `Errc` in the client | `retryable` | `data` | Meaning |
|---|---|---|---|---|
| `grant_denied` | `NotGranted` | no | `{grant, scope}` | The session's grants do not cover the operation. |
| `conflict` | `Conflict` | no | `{currentUpdatedAt}`, copied to `Error.subject` | Stale base revision, or an asset metadata compare that failed. |
| `validation` | `Invalid` | no | `{issues, unknownFields}` | Strict schema failure, malformed `mutationId`, empty base, schema version above what the daemon writes. `unknownFields` fills `Error.unknownFields`. |
| `schema_downgrade` | `SchemaMismatch` | no | `{stored, sent}` | A save with a document schema version below the stored one (`save-rules.ts:85-110`). |
| `attach_denied` | `NotGranted` | no | `{refs}` | The save attaches an asset the owner cannot read (`packages/document-services/src/refs.ts:705-723`). |
| `not_found` | `NotFound` | no | | The row is gone or belongs to another owner. |
| `in_use` | `Conflict` | no | `{referencedBy}` | `projects.assignDocument` on a document that others reference. |
| `schema_too_new` | `SchemaMismatch` | no | `{database, daemon}` | Sent in `goodbye`. See 8. |
| `shutting_down` | `Offline` | yes | `{reason}` | The daemon drains. The client reconnects (4.10). |
| `busy` | `Busy` | yes | | SQLite stayed busy past its timeout. |
| `too_large` | `Invalid` | no | `{limit}` | Payload above `maxPayloadBytes`. |
| `unsupported` | `Unsupported` | no | `{capability}` | Unknown method, or a capability this daemon lacks. |
| `cancelled` | `Cancelled` | no | | Removed from the queue after `cancel`. |
| `manifest_mismatch` | `Invalid` | yes | `{daemonHash}` | The manifest on disk does not match `manifestHash`. The client reads it again. |
| `incompatible` | `Unsupported` | no | `{daemon: {min, max}}` | No common protocol version. Sent in `goodbye`. |
| `protocol` | `Internal` | no | | Bad frame. The connection closes. |
| `corrupt` | `Corrupt` | no | | A stored row does not decode. |
| `internal` | `Internal` | no | | Anything else. |

### 4.6 Change feed

The daemon numbers every `ChangeBus` event with a `u64` `seq`, starting at 1
for each daemon run. `daemon.instanceId` is the epoch. The daemon keeps the
last 4096 events in a ring.

| Message | Header |
|---|---|
| `changes.subscribe` request | `{kinds: string[], projectId?, id?, since?: {epoch, seq}}` |
| Its response | `{sub, epoch, seq, resync}`. `seq` is the newest sequence number at subscribe time. |
| `changes.unsubscribe` request | `{sub}` |
| `event` frame | `{sub, seq, prev, event}` |

`event` is `{kind, id, projectId, change, revision: {updatedAt, schemaVersion}, writerInstance, ownerId}`,
the fields of `datastore::ChangeEvent` (`change_bus.h:14-23`). `change` is
`created`, `updated`, `deleted` or `resync`. `prev` is the `seq` of the
previous event sent on this subscription, or the `seq` of the subscribe
response for the first one.

| Case | Behaviour |
|---|---|
| Normal | The client checks `prev` against the last `seq` it saw on the subscription. |
| `since` in the ring and same epoch | The daemon replays the missed events. `resync` is `false`. |
| `since` too old or another epoch | `resync` is `true`. The client delivers one kind-wide `Resync` to each watcher, the same event the interfaces define today (`documents.h:26`, `rows.h:31`). |
| `prev` does not match | The client subscribes again with `since`. |
| Outbound queue above `limits.eventQueue` | The daemon drops this subscription's queued events and sends one `event` with `change: "resync"` and an empty `id`. |
| Grants shrink | The daemon closes subscriptions the new grants do not cover with an `event` whose `change` is `revoked`. |

The daemon sends an event only when the session may read the resource (5.1).
Echo detection does not change: `writerInstance` equals the client's own
`instanceId()` for its own writes (`documents.h:33`). The daemon sets
`SaveRequest.editingInstance` to the connection's `instance`, and the write
path already publishes that value (`datastore.cpp:319`).

### 4.7 Cancellation, timeouts and back-pressure

| Topic | Rule |
|---|---|
| Cancel | `cancel` header is `{id}`. A queued request leaves the queue and answers `cancelled`. A request that already runs is not interrupted and answers its real outcome. This matches the `Documents` contract: a cancelled save can still commit (`documents.h:135-137`). |
| Abandoned `Op` | The client sends `cancel` when the caller drops or stops the `Op`. |
| Timeouts | The client owns deadlines: 30 s by default, 60 s for `documents.save` and `assets.import`. On expiry it completes the `Op` with `Timeout` and sends `cancel`. The daemon sets no request deadline of its own. |
| Request back-pressure | At `limits.maxInflight` unanswered requests on a connection, the daemon stops reading that connection. The client holds further requests in a priority queue. |
| Event back-pressure | Bounded queue per connection. Overflow becomes a resync (4.6). A client that stops reading cannot block the daemon or other clients. |

### 4.8 Large payloads

**D5. Bytes that are not a document or a row page move by file handoff, never
through the socket.** Both processes run as the same user on one machine, so
the daemon can read any file the client can.

| Step | Rule |
|---|---|
| A file that exists | `assets.import {path, move: false}`. The daemon copies it into asset storage. It uses a copy-on-write clone where the file system has one. |
| Bytes in memory | The client writes them to `<dataDir>/daemon/staging/<32 hex>` and calls `assets.import {path, move: true}`. The daemon renames the file. |
| Cleanup | The daemon deletes staging files older than one hour at start and every hour. |

Chunked streaming was rejected. It needs flow control, partial-upload state
and a second copy of every byte, and it gains nothing on one machine. Asset
reads do not use the daemon at all. The app's local `MediaStore` opens the
files (D1).

### 4.9 Concurrency and ordering

Requests can be pipelined. Responses can arrive in any order.

| Guarantee | Statement |
|---|---|
| Writes | The daemon runs one write at a time, by priority and then by arrival. |
| Per document | Two writes to the same `(kind, id)` from one connection run in the order sent, whatever their priority. |
| Read after write | A read sent after the client received a write's response sees that write. A read pipelined before the response has no such guarantee. |
| Response before event | On the writer's connection, the response to a write is sent before the event for it. |
| Events | Events on one subscription arrive in `seq` order. |
| Across clients | Last writer by base revision. The second save with a stale base gets `conflict`. |

### 4.10 Reconnect

| Situation | Client behaviour |
|---|---|
| EOF or error before `welcome` | Restart discovery (6.2). |
| EOF after `welcome` | Reconnect with backoff 50 ms to 2 s. Run discovery, so a new daemon starts when the old one is gone. |
| In-flight reads | Sent again. |
| In-flight `documents.save` | Sent again with the same `mutationId`. A save that committed returns from `document_mutations` with `replayed: true` (`save.ts:260-291`). |
| In-flight `settings.update`, `secrets.set`, `secrets.remove`, `assets.updateMetadata`, `documents.remove` | Sent again. They are idempotent. `not_found` on a repeated `documents.remove` is success. A `conflict` on a repeated `assets.updateMetadata` is reported, and the caller's existing retry loop reads the row again (`EntityLibrary.cpp:444-482`). |
| Other in-flight writes | Complete with `Offline`. The outcome is unknown, as the interface already states. |
| Subscriptions | Subscribe again with `since`. A new epoch gives `resync`. |
| `goodbye {reason: "upgrade"}` | Wait 500 ms, then reconnect, unless this client asked for the upgrade (6.5). |

### 4.11 A full session

A trusted editor connects, saves with a stale base, subscribes, receives an
event and disconnects. `C` is the client, `D` the daemon.

Byte level, the `cancel` frame for request 7. Its header is the 8 bytes
`{"id":7}`:

```text
10 00 00 00   frameLen = 16
06            type = cancel
00            flags
00 00         reserved
08 00 00 00   headerLen = 8
7b 22 69 64 22 3a 37 7d   {"id":7}
```

The session, one frame per block, header shown as JSON:

```text
C  hello
{"protocol":{"min":1,"max":1},
 "client":{"name":"nodetool-timeline","version":"0.9.0","pid":4211},
 "instance":"5b1e0c9a7d2f4e6a8c3b1d0f9e8a7b6c","userId":"1",
 "app":{"kind":"trusted","name":"nodetool-timeline"},
 "want":["documents.core.v1","rows.read.v1","changes.v1"]}

D  welcome
{"protocol":1,
 "daemon":{"version":"0.9.0","pid":4188,"instanceId":"c0ffee00c0ffee00c0ffee00c0ffee00"},
 "session":3,"schemaVersion":"20261210_000001",
 "capabilities":["documents.core.v1","rows.read.v1","settings.v1","secrets.v1","changes.v1"],
 "grants":{"trusted":true},
 "limits":{"maxPayloadBytes":67108864,"maxInflight":64,"eventQueue":1024},
 "idleTimeoutMs":30000}

C  request, payload = 18,204 bytes, the timeline save input as JSON
{"id":1,"method":"documents.save","priority":0,
 "params":{"kind":"timeline","id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8",
           "mutationId":"0a1b2c3d4e5f60718293a4b5c6d7e8f9",
           "base":{"updatedAt":"2026-12-05T10:00:00.000Z","schemaVersion":7}}}

D  response
{"id":1,"ok":false,
 "error":{"code":"conflict","message":"The document changed since it was loaded.",
          "retryable":false,"data":{"currentUpdatedAt":"2026-12-05T10:00:04.512Z"}}}

C  request
{"id":2,"method":"changes.subscribe",
 "params":{"kinds":["timeline"],"id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8"}}

D  response
{"id":2,"ok":true,"result":{"sub":1,"epoch":"c0ffee00c0ffee00c0ffee00c0ffee00","seq":41,"resync":false}}

D  event, another app saved the timeline
{"sub":1,"seq":42,"prev":41,
 "event":{"kind":"timeline","id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8","projectId":"personal:1",
          "change":"updated","revision":{"updatedAt":"2026-12-05T10:00:09.870Z","schemaVersion":7},
          "writerInstance":"77aa77aa77aa77aa77aa77aa77aa77aa","ownerId":"1"}}

C  goodbye
{"reason":"client_exit"}
```

The client then closes the socket. That releases its lease (6.3).

## 5. Grants

### 5.1 Vocabulary

A grant is a verb on a resource type with a scope. Everything is off unless
the manifest turns it on.

| Grant | Scope | Operations it covers |
|---|---|---|
| `projects` | `"*"`, `"session"`, or a list of project ids | Limits every grant below to these projects. `"session"` is the project of `hello.projectId` or the last `session.setProject`. |
| `documents.read` | Document kinds | `documents.load`, `rows.loadDocument`, `documents.versions`, row reads and events of that kind |
| `documents.write` | Document kinds | `documents.save`, `documents.create`, `documents.remove`, `documents.rename`, `projects.assignDocument` for that kind |
| `rows.read` | Row kinds | `rows.get`, `rows.getMany`, `rows.list` and events of that kind |
| `rows.write` | `project`, `thread`, `message`, `workflow`, `entity` | The matching write methods |
| `assets.write` | `import`, `metadata`, `bytes` | `assets.import`, `assets.updateMetadata`, `assets.replaceBytes` |
| `settings.read` | Key patterns | `settings.list` (filtered), `settings.toolRules` under key `tool_rules` |
| `settings.write` | Key patterns | `settings.update`, `settings.setToolRule` |
| `secrets.read` | Exact names | `secrets.get`, and `secrets.list` filtered to these names |
| `secrets.write` | Exact names | `secrets.set`, `secrets.remove` |

Document kinds are `workflow`, `script`, `storyboard`, `image_document`,
`timeline` (`documents.h:19`). Row kinds are the twelve of `rows::Kind`
(`rows.h:19-22`). A key pattern is an exact key or a prefix that ends in `*`.
Secret names take no pattern.

The grant set maps onto the structs the interfaces already return:
`DocumentGrants{ownerId, projectId, readDocuments, writeDocuments}`
(`documents.h:66-71`) and `RowGrants{ownerId, projectId, readRows, readDocuments}`
(`rows.h:59`). `Documents::grants()` and `Rows::grants()` report the session's
set.

### 5.2 Manifest

Grants live under `capabilities.data` in the app's `manifest.json`
(full plan, section 10). No app manifest exists yet (`mvp.md:30`). This design
defines only this key.

```json
{
  "id": "product-shot-studio",
  "capabilities": {
    "data": {
      "projects": "session",
      "documents": { "read": ["timeline", "workflow"], "write": ["workflow"] },
      "rows": { "read": ["asset", "job", "project"], "write": [] },
      "assets": { "write": ["import", "metadata"] },
      "settings": { "read": ["theme", "app.product-shot-studio.*"],
                    "write": ["app.product-shot-studio.*"] },
      "secrets": { "read": ["FAL_API_KEY"], "write": [] }
    }
  }
}
```

### 5.3 Identity

| Client | `hello.app` | What the daemon does |
|---|---|---|
| Timeline, node editor, game editor, CLI harness | `{kind: "trusted", name}` | Grants everything. `welcome.grants` is `{trusted: true}`. |
| Mini app | `{kind: "mini", id, manifestPath, manifestHash}` | Reads `manifestPath` itself, computes SHA-256, compares it with `manifestHash`, and builds the grant set from the file. A mismatch answers `manifest_mismatch`. A manifest that does not parse answers `validation`. |

The daemon takes grants from the file, not from the client's message, so a
bug in the app host cannot widen them. The declaration itself is not verified.
A process of the same user can declare `trusted`, and the same user can read
the database file anyway (G4, G5). The daemon logs the peer PID from
`LOCAL_PEERPID`, `SO_PEERCRED` or `GetNamedPipeClientProcessId` for
diagnostics. The mini app host is the one program that builds a `mini` hello,
and its `LocalOptions.appManifest` is the only input.

### 5.4 Enforcement

| Check | Where | When |
|---|---|---|
| Method, verb, kind, setting key, secret name | Dispatcher, before the request is queued | Every request |
| Project scope | Inside the operation, on the loaded row, in the same transaction as a write | Every request that names a row |
| List results | The daemon adds the project filter to the query | `rows.list`, `rows.getMany` drop rows outside the scope |
| Events | Before an event is queued for a subscription | Every event |

Each request copies the session's grant set when it is dispatched. A request
in flight finishes under the set it started with.

### 5.5 Manifest changes

The mini app host sends `session.updateManifest {manifestHash}` after it
reloads an app. The daemon reads the file again and swaps the session's grant
set between requests. Subscriptions the new set does not cover are closed
(4.6). The daemon does not watch files. A connection that never sends the
method keeps the grants it started with until it disconnects.

### 5.6 No approval prompt

**D6. The manifest alone applies grants. The user does not approve them.** A
prompt would not protect anything, because the same user's processes can open
the database file without the daemon. It would need UI in a headless process
that owns no window, or a round trip through whichever app happens to be
connected. Prompts for every agent-built app would also teach the user to
accept without reading. The review point already exists: an app is plain text
in Git, and its capability list shows in a diff (full plan, section 12). The
app host can show that list when it installs an app, and that needs nothing
from the daemon.

## 6. Process lifecycle

### 6.1 Files

| File | Owner | Content |
|---|---|---|
| `<dataDir>/writer.lock` | Lock holder | The one OS lock. The daemon takes it with `appName` `nodetool-daemon` (`writer_lock.h:33-34`). |
| `<dataDir>/daemon.json` | Daemon | The discovery record. Mode `0600`, written to a temporary file and renamed. |
| `<dataDir>/daemon/staging/` | Clients write, daemon consumes | Upload handoff (4.8). |
| `<dataDir>/logs/daemon.log` | Daemon | Rotated at 10 MiB, two files kept. |
| Socket or pipe | Daemon | 4.1. |

`daemon.json`:

```json
{
  "record": 1,
  "pid": 4188,
  "startedAtMs": 1796464800000,
  "instanceId": "c0ffee00c0ffee00c0ffee00c0ffee00",
  "endpoint": "/var/folders/ab/x1/T/nodetool-daemon/3fa9c1d2e4b5a697.sock",
  "protocol": { "min": 1, "max": 1 },
  "daemonVersion": "0.9.0",
  "dataDir": "/Users/me/Library/Application Support/NodeTool/native",
  "database": "/Users/me/Library/Application Support/NodeTool/native/nodetool.sqlite3"
}
```

**D7. `writer.lock` is the discovery lock.** A separate `daemon.lock` would let
a daemon and a Node server each hold "their" lock on one folder. One lock gives
one owner among daemon, server, CLI and in-process apps.

### 6.2 Start

Client, in `daemon::Client::connect`:

1. Read `daemon.json`. If it exists, connect to `endpoint` and send `hello`.
   Check that `welcome.daemon.instanceId` equals the record's. On success, stop.
2. Otherwise start the daemon binary, detached:
   `nodetool-daemon serve --data-dir <dir>`. The binary is `NODETOOL_DAEMON_PATH`,
   or the file beside the app executable, or `Contents/Helpers/` in a macOS
   bundle.
3. Repeat step 1 every 25 ms, growing to 200 ms, until `startTimeoutMs` (10 s).
4. If the daemon process exited with code 4 or 5, stop and report (D2, 8).

Daemon:

1. Check the schema (8). Run the migrator when the database is behind.
2. Acquire `writer.lock`. `Busy` ends the process with the codes of D2.
3. Remove a leftover socket file. Only the lock holder does this.
4. Open SQLite. Sweep the staging folder.
5. Listen on the endpoint.
6. Write `daemon.json`.
7. Start the idle timer.

The start race: N clients start N daemons. One acquires the lock. The others
exit 0. All clients reach step 1 with the winner's record.

Detached means `setsid` after a double fork with stdio on `/dev/null` on
POSIX, and `CreateProcessW` with `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`
and no inherited handles on Windows. A crash or exit of the app that started
the daemon does not end it.

### 6.3 Leases and idle exit

**D8. A lease is an open connection.** The OS closes the socket or pipe when a
client exits or crashes, so the daemon needs no heartbeat and no lease files.

The daemon exits when it has had zero connections for `idleTimeoutMs`
(default 30 s, `--idle-timeout-ms`, 0 disables). The accept loop and the timer
run on one thread, so the decision cannot race an accept:

1. Close the listener. A client in the backlog sees EOF before `welcome` and
   runs discovery again.
2. Delete `daemon.json`.
3. Drain the lanes. Checkpoint the WAL. Close SQLite.
4. Release `writer.lock`. Exit 0.

The 30 s also cover an app that starts another app and exits.

### 6.4 Crash and stale state

| Event | Recovery |
|---|---|
| Daemon crash | The OS frees `writer.lock` and closes every connection. Clients run 4.10. The first one starts a new daemon. SQLite replays the WAL on open. The new `instanceId` makes every subscription resync. |
| Crash during a save, before COMMIT | The transaction never happened. The client's retry applies it. |
| Crash after COMMIT, before the response | The retry finds the `mutationId` and replays (`save.ts:129`, `:168-171`). |
| Crash after COMMIT, before project file and reference set | The replay runs phase 3 again (`save.ts:260-291`). If the client is gone too, the next save of that document repairs it. A Node server crash behaves the same today. |
| Stale `daemon.json` | The connect fails and the client starts a daemon. The new daemon overwrites the record in step 6. A client never deletes it. |
| Stale socket file | Removed in step 3 by the lock holder. |
| Stale pipe name | Windows removes a pipe with its last handle. |
| Client crash | Its connection closes. Its queued requests are dropped. A write that runs completes. |
| Staging files of a dead client | Swept after one hour. |

### 6.5 Upgrade

| Case | Behaviour |
|---|---|
| Protocol ranges overlap | The client uses the running daemon, whatever its version. |
| No overlap | `goodbye {code: "incompatible"}`. The client reports `Unsupported`. |
| The client ships a newer daemon than the one running | The client sends `daemon.retire {reason: "upgrade"}`. The daemon answers new requests with `shutting_down`, finishes work in flight, sends `goodbye {reason: "upgrade"}` to every client and exits as in 6.3. The upgrading client starts its daemon at once. Other clients wait 500 ms first (4.10), so the new binary wins the start. |
| The client ships an older daemon | It never retires the running one. |
| The new daemon migrates the schema | Older clients keep working. They never see the schema, only the wire. |
| An older daemon starts on a newer database | Exit 5, `schema_too_new` (8). |

## 7. Method catalogue

Every method can answer `grant_denied`, `validation`, `unsupported`,
`shutting_down`, `cancelled`, `busy` and `internal`. The tables list the
others. "Lane" is a procedure of the existing QuickJS modules. "None" means no
local backend exists and the daemon's C++ store adds it (D11).

Server procedures marked `?` are unverified names.

### 7.1 Documents

| Method | Params | Payload | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|---|
| `documents.load` | `{kind, id}` | Response: the kind's response JSON | `{revision}` | `not_found`, `corrupt` | `documents.read` | `LocalDocuments::load`, write procedure `load` (`local.cpp:366`) | `<router>.get` (`native/documents/src/server.cpp:373`) |
| `documents.save` | `{kind, id, mutationId, base}` | Request: the kind's save input | `{revision, projectId, replayed}` | `conflict`, `not_found`, `schema_downgrade`, `attach_denied`, `too_large` | `documents.write` | `LocalDocuments::save`, procedure `save` (`local.cpp:249`) | `<router>.update` (`server.cpp:606`) |
| `documents.create` | `{kind, projectId?}` | Request: create input. Response: the new document | `{id, revision}` | | `documents.write` | Procedure `create` when the module has it (`local.cpp:397`). The shipped manifest does not list it. | `<router>.create` (`server.cpp:408`) |
| `documents.remove` | `{kind, id}` | | `{}` | `not_found` | `documents.write` | Procedure `remove`, same condition (`local.cpp:451`) | `<router>.delete` (`server.cpp:433`) |
| `documents.rename` | `{kind, id, name}` | | `{revision}` | `not_found` | `documents.write` | Procedure `timeline.update` when present (`TimelineListController.cpp:672`) | `<router>.update` |
| `documents.versions` | `{kind, id}` | Response: version list JSON | `{}` | `not_found` | `documents.read` | Read procedure `versions.list` (`DocumentEditorHost.cpp:864`), not in the generated list | `?` |

`<router>` is `workflows`, `scripts`, `storyboards`, `sketch` or `timeline`
(`native/documents/src/documents.cpp:27-35`). The daemon sets `editingInstance`
from the connection. A client cannot send it.

### 7.2 Rows

| Method | Params | Payload | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|---|
| `rows.get` | `{kind, id}` | Response: row JSON or `null` | `{}` | | `rows.read` | `<prefix>.get` (`native/rows/src/local.cpp:225`) | `<router>.get` (`native/rows/src/server.cpp:338-341`) |
| `rows.getMany` | `{kind, ids}` | Response: JSON array | `{}` | | `rows.read` | `<prefix>.getMany` (`local.cpp:243`) | Parallel `<router>.get` (`server.cpp:390`) |
| `rows.list` | `{kind, projectId?, cursor?, limit?, query?}` | Response: page JSON | `{nextCursor, hasMore}` | | `rows.read` | `<prefix>.list` (`local.cpp:259`) | `<router>.list` (`server.cpp:442`, `:466`) |
| `rows.loadDocument` | `{kind, id}` | Response: document JSON | `{}` | `not_found` | `documents.read` | `documents.load` (`local.cpp:314`) | `<docRouter>.get` (`server.cpp:494-495`) |

Prefixes are in `native/rows/src/rows.cpp:28-41`. `Entity` and `Setting` have
none, so `rows.get` for them is `unsupported` until the C++ store serves them.

### 7.3 Settings

| Method | Params | Result | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|
| `settings.list` | `{}` | Payload: settings JSON, filtered by `settings.read` | `settings.read` | Procedure `settings.list` (`native/settings/src/settings.cpp:96-111`) | `settings.list` |
| `settings.update` | `{values: {key: value}}` | `{}` | `settings.write` on every key | `settings.update` | `settings.update` |
| `settings.toolRules` | `{}` | `{alwaysAllowed: string[]}` | `settings.read` on `tool_rules` | `settings.toolRules` | `settings.toolPermissions.list` |
| `settings.setToolRule` | `{tool, rule}` | `{alwaysAllowed: string[]}` | `settings.write` on `tool_rules` | `settings.setToolRule` | `settings.toolPermissions.set` |

The names equal the module procedures, so `settings::module` runs over the
client's `moduleCall()` with no new backend (D1). A write to a host-configured
key keeps its `Unauthorized` answer (`native/settings/README.md`).

### 7.4 Secrets

| Method | Params | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|
| `secrets.list` | `{}` | `{secrets: [{name, configured}]}`, filtered | | Any `secrets.read` | A read of `nodetool_secrets` (D9) | `settings.secrets.list` |
| `secrets.get` | `{name}` | `{value}` or `{value: null}` | | `secrets.read` on `name` | Decrypt the row (D9) | None. A server never returns a value. |
| `secrets.set` | `{name, value}` | `{}` | `validation` for an empty value | `secrets.write` | Encrypt and upsert the row (D9) | `settings.secrets.upsert` |
| `secrets.remove` | `{name}` | `{}` | | `secrets.write` | Delete the row (D9) | `settings.secrets.delete` |

`Secrets::check` has no daemon method. The vendor check is a provider call, so
it stays in the app (G3): the client backend reads the value with
`secrets.get` and runs the app's `SecretChecker` (`secrets.h:56`).
`Secrets::source()` returns a `SecretSource` whose `read` calls `secrets.get`
and waits. Secret values travel in the header and are never logged.

**D9. Secrets live in the `nodetool_secrets` table, encrypted as the Node
server encrypts them.** The shared folder is Node's (section 13, Q2), so the
daemon and the Node server must read the same rows.

| Part | Rule | Evidence |
|---|---|---|
| Table | `nodetool_secrets` in the folder's SQLite database | `packages/models-core/src/schema/secrets.ts:4`, `packages/models-core/src/sqlite-baseline.ts:87` |
| Master key | `SECRETS_MASTER_KEY` when set, otherwise the OS store entry with service `nodetool` and account `secrets_master_key`. No generated fallback key. | `packages/security/src/master-key.ts:8-9`, `:23-24`, `:77` |
| Cipher | AES-256-GCM. The key is PBKDF2-SHA256 of the master key, salt `user_id` as UTF-8, 100000 iterations, 32 bytes. The stored value is base64 of IV (12 bytes), ciphertext, tag (16 bytes). | `packages/security-core/src/index.ts:22-25`, `:46-80` |
| C++ crypto | CommonCrypto and Security on macOS, BCrypt on Windows, OpenSSL on Linux. A parity test decrypts values that `packages/security-core` encrypted, and the reverse. | New, in `native/secrets` |
| Keychain use | Only the master key. The daemon reads it once at start through `account::KeychainStore`. | `native/account/src/keychain_mac.cpp` |

The native apps today store each provider key as its own OS store entry under
service `ai.nodetool.provider` (`native/secrets/README.md`, `secrets.cpp:53-65`).
That store differs from Node's. At its first start on a folder, the daemon
imports each such entry into `nodetool_secrets` when the table has no row of
that name, then deletes the entry. `secrets.list` is a read of the table, so it
knows every name after a restart. See Q3.

### 7.5 Assets

| Method | Params | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|
| `assets.updateMetadata` | `{id, expectedMetadata, metadata, name?, parentId?}` | Payload: the updated asset row | `conflict` when stored metadata differs from `expectedMetadata`, `not_found` | `assets.write: metadata` | None (F6) | `assets.update` with `expected_metadata` (`packages/websocket/src/trpc/routers/assets.ts:1556`, `:823-838`, `packages/models/src/asset.ts:157`) |
| `assets.import` | `{path, move, name, contentType, projectId?, parentId?, metadata?, workflowId?, jobId?}` | Payload: the new asset row | `not_found` for the path, `too_large` | `assets.write: import` | None (F6) | `POST /api/assets` multipart (`packages/websocket/src/http-api.ts:1149`, `:1531`) |
| `assets.replaceBytes` | `{id, path, move}` | Payload: the asset row | `not_found` | `assets.write: bytes` | None. Guest method `updateAssetBytes` (`models.mjs:25`). | `?` |

`expectedMetadata` is compared as the server compares it, in the same
transaction as the update. The asset file layout the daemon writes must equal
the server's. That layout is unverified here and is part of S5.

### 7.6 Projects and other row writes

| Method | Params | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|
| `projects.assignDocument` | `{projectId, type, ref}` | `{}` | `not_found`, `in_use` | `documents.write` on the kind, or `rows.write: entity` for `type: "entity"` | None (F6) | `projects.assignDocument` (`packages/websocket/src/trpc/routers/projects.ts:752-780`, `packages/models/src/project-membership.ts:277`) |
| `projects.create` | `{name, ...}` | Payload: project row | | `rows.write: project` | Procedure `projects.create` when present (`TimelineListController.cpp:595`). Not in the shipped manifest. | `projects.create` `?` |
| `projects.update`, `projects.remove` | `{id, patch}`, `{id}` | Payload: row, `{}` | `not_found` | `rows.write: project` | None | `?` |
| `threads.create`, `threads.update`, `threads.remove` | Row input | Payload: row | `not_found` | `rows.write: thread` | None. Guest methods (`models.mjs:27`). | `?` |
| `messages.create` | Row input | Payload: row | | `rows.write: message` | None. Guest methods `createMessage`, `createHostMessage`. | `?` |
| `workflows.create`, `workflows.remove` | Row input | Payload: row | `not_found` | `rows.write: workflow` | None. Guest methods. A graph edit is `documents.save` with kind `workflow`. | `workflows.create`, `workflows.delete` |
| `entities.upsert`, `entities.update`, `entities.remove` | Entity input | Payload: asset row | `not_found`, `conflict` | `rows.write: entity` | None. Guest methods (`models-documents.mjs:382-433`). | `assets.update` with the entity marker |

### 7.7 Change feed, session and daemon

| Method | Params | Result | Grant |
|---|---|---|---|
| `changes.subscribe` | 4.6 | 4.6 | Read grant on every kind named |
| `changes.unsubscribe` | `{sub}` | `{}` | None |
| `session.setProject` | `{projectId}` | `{grants}` | Project in scope |
| `session.updateManifest` | `{manifestHash}` | `{grants}` | Mini sessions only |
| `daemon.status` | `{}` | `{version, pid, uptimeMs, schemaVersion, seq, connections: [{session, app, pid, sinceMs}]}` | None |
| `daemon.retire` | `{reason}` | `{}` | Trusted |

`Documents::watch` and `Rows::watch` map to `changes.subscribe`. The client
keeps one subscription per `(kinds, projectId, id)` filter and fans events out
to local watchers through each watcher's `Receiver`.

## 8. Schema ownership

The TypeScript migrations own the schema (F2). The daemon checks and never
edits it.

**D10. The daemon opens a database only at exactly the schema version it was
built for.**

| Piece | Design |
|---|---|
| Expected version | A generated header holds the newest version string and the full list, from `packages/models/src/migrations/versions.ts`. A `--check` mode fails CI on drift, as `generate-protocol-cpp.ts --check` does. |
| Check | Before the lock: open read-only, read `version` from `_nodetool_migrations` (`runner.ts:105`, `:151-153`). The logic is the existing `gr::SqliteSchemaGuard` (`sqlite_schema_guard.h:23-48`), moved or linked. |
| Fresh or behind | Run the migrator, then check again. |
| Equal | Open. |
| Ahead, or an applied version the daemon does not know | Exit 5. A client that reaches a daemon in this state before it exits gets `goodbye {code: "schema_too_new"}`. The client reports `SchemaMismatch` with both versions and the text "Update this app". |
| Migrator | `Datastore::migrateDatabase` (`datastore.h:156-162`), which takes the lock itself, runs the guest `migrate` procedure and exits. From S9 it runs in a separate `nodetool-migrate` process, so the daemon holds no QuickJS runtime. |
| Version order | Versions are `YYYYMMDD_NNNNNN` strings. Byte order is time order. |

Version strings compare exactly because the C++ store's SQL is written against
one schema. A daemon one migration behind would write rows the newer schema
may reject.

## 9. Save rules

### 9.1 What the daemon enforces

All rules of `documents.procedures.save`. A daemon that enforced fewer would
make a local save differ from a server save, which is the defect
`host-interface-native.md:54-55` describes for the guest.

| Rule | TypeScript source | C++ today |
|---|---|---|
| Strict schema, `UNKNOWN_FIELDS` | `packages/document-services/src/module.ts:128`, `:174-180` | Generated strict validators for all five kinds (`native/protocol/README.md:38-49`). Wired for timelines only (`native/documents/src/validation.cpp:95-113`). |
| `mutationId` shape, idempotent replay | `save.ts:113-119`, `:129`, `:168-171`, `:194-198`, `packages/models/src/document-mutations.ts:17-19` | Shape check only (`documents.h:111-117`) |
| Base revision compare | `save.ts:133-139`, `:179` | None |
| Document schema version | `save-rules.ts:85-110` | None |
| `source` protection | `packages/document-services/src/document-kinds.ts:233-235` | None |
| Last writer, revision to keep | `save-rules.ts:73-129`, `document-kinds.ts:279-291`, `:471-479` | None |
| Attach | `refs.ts:705-723`, `save.ts:184` | `refsOf` only (`native/protocol/include/nodetool/protocol/refs.h`) |
| Snapshots | `save.ts:185-193`, `document-kinds.ts:51-53` | None |
| `publishSave`, reference set | `refs.ts:315-330`, `save.ts:359` | None |
| Project file write | `save.ts`, phase 3 | None |

### 9.2 What ships first

**D11. The daemon ships first on the existing lanes and moves to a C++ store
one method at a time.** The daemon routes each method through a table to one
of two backends:

| Backend | Content | Life |
|---|---|---|
| Lane backend | `Datastore`, `LocalDocuments`, `LocalRows`, `settings::module`, as `openLocal` composes them today | S1 to S9 |
| C++ store | SQL in C++ on one write connection and a pool of read connections | S5 onward |

The lane backend runs the same TypeScript function as the server, so S1 has
every save rule with no parity risk. It also puts QuickJS in the daemon until
S9, which G2 forbids as an end state (F1, Q1). The gain is immediate even so:
one copy of the guest heaps for all apps, where the review counted 130 to
160 MB per app (`architecture-review.md`, F2).

Port order: new methods with no lane procedure first (S5), then reads, then
settings, then `documents.save` kind by kind with `timeline` first because its
validator is already wired.

### 9.3 Parity oracle

The pattern is the markdown-blocks oracle (`native/document-editor/CMakeLists.txt:233-241`)
and the protocol parity CLI (`native/protocol/tests/protocol_parity_cli.cpp`):
Node drives a C++ binary and compares.

| Part | Design |
|---|---|
| Driver | A Node test implements `ContractHost` (`contract.ts:52`) over the daemon's socket. About 100 lines of framing, test only. |
| Cases | `DOCUMENT_SAVE_CONTRACT` (`contract.ts:419`), the table the server router already runs. Plus the 5 MB timeline fixture of the review. |
| Reference | The same cases against the Node host of `packages/document-services/src/node-host.ts`. |
| Comparison | Replies and refusals field by field. Then a dump of the rows each case touched, with ids and timestamps normalized: the document row, `document_mutations`, snapshots, the reference set, and the project file's bytes. |
| Gate | A kind's `documents.save` moves to the C++ store only when its cases match. The CTest target fails when Node is present and the comparison ran zero cases. |
| Drift | The oracle runs in CI on every change under `packages/document-services/src`, `packages/models/src` and `native/daemon`. |

The same driver compares `rows.*` results between the read module and the C++
store before reads move.

## 10. Graph runner

Today the guest builds 57 model methods on a private SQLite handle (F4). The
context already accepts a replacement set: `modelInterfaces` overrides the
built-in ones (`native/graph-runner/guest/host/context.mjs:101`, `:148`).

| Piece | Design |
|---|---|
| Host side | `HostOptions` gains `modelCall`: `function<Op<Bytes>(std::string method, std::string paramsJson, Bytes payload)>`. The app passes `client->modelCall()`. The run uses the app's connection and so the app's grants. |
| Guest side | A new `models-daemon.mjs` returns the names of `MODEL_METHODS` (`models.mjs:23-36`). Each is a thin call through one host function, `__host.models.call`. |
| Mapping | `getTimelineSequence` becomes `documents.load`. `updateTimelineSequence` becomes `documents.save` with a fresh `mutationId` and the caller's `baseUpdatedAt`. `upsertEntity` becomes `entities.upsert`. `createAsset` becomes a staging write plus `assets.import`. Reads become `rows.*`. The full table is part of S7. |
| Effect | Guest writes get the server's save rules, which closes `host-interface-native.md` F3. |
| SQLite grant | With `modelCall` set, the host issues no `SqliteGrant` for the models database, and `--models-db` is refused. `openModelRepository` and its DDL (`models.mjs:69-107`) are deleted in S10. The `better-sqlite3` shim stays for user databases that nodes open. |
| Response shapes | The adapter reshapes daemon results to the shapes `models-documents.mjs` returns (`:36-60`). The guest's existing model tests run against a daemon fixture to prove it. |

## 11. Threads and ownership

Per `native/AGENTS.md` rules 9 to 16. Both libraries are Qt-free.

### 11.1 Daemon

| Thread | Owns | Touches |
|---|---|---|
| IO thread | Listener, every `Connection` (`unique_ptr` in a map), sessions, subscriptions, the event ring, the idle timer | Sockets and pipes, frame parse, dispatch, grant checks |
| Write thread | The SQLite write connection, or the `WriteLane` in the lane backend | One write at a time |
| Read threads (2 to 4) | One read-only SQLite connection each, WAL mode | Reads |
| Secrets thread | The `SecretItems` | Keychain calls, which can block |

| Object | Owner | Destroyed |
|---|---|---|
| `Connection` | IO thread's map | On EOF or error, on the IO thread |
| `Session` and its `shared_ptr<const GrantSet>` | `Connection` | With the connection. The grant set is shared because requests in flight on a lane keep the set they started with after a manifest swap. |
| Request job | The lane queue, by value | After its reply is posted |
| Socket and pipe handles | RAII `Endpoint`, created at the call site (rule 6) | Destructor |
| `WriterLock` | Held until every SQLite handle is closed (`datastore.h:55-57`) | Last, at exit |

Handoffs: IO to lane through the lane queue. Lane to IO through a mutex-guarded
reply queue plus a wake-up (pipe on POSIX, completion port post on Windows).
`ChangeBus` to IO through a `Receiver` that posts to the same queue
(`change_bus.h:36-39`). A reply carries a connection id, never a pointer. The
IO thread looks the id up and drops the reply when the connection is gone
(rule 12). No global mutable state.

### 11.2 Client library

| Class | Affinity |
|---|---|
| `daemon::Client` | Thread-safe. One mutex guards the pending map, the outbound queue and the subscription table. Held by `shared_ptr` because four service facades and the graph runner share one connection, as they share one `ServerSession` in remote mode (`app_host.h:83-86`). |
| IO thread | Owned by `Client`. Reads frames, completes `Completion<T>`, posts events. Joined in `Client::shutdown`. |
| `DaemonDocuments`, `DaemonRows`, `DaemonSecrets` | Thread-safe, stateless beyond the `Client` and the watcher table. |

Results complete on the IO thread, and callers receive them through
`Op::then` on their own `Receiver`, as with every other backend. Events reach a
watcher only through its `Receiver`. `shutdown(deadline)` fails every pending
`Op` with `Cancelled`, closes the socket and joins the thread. Callbacks hold a
`weak_ptr` to the client state (rule 12), as `Datastore::writeCaller` does
(`datastore.h:187-189`). All targets pass ASan, UBSan and TSan (rule 15).

## 12. Integration plan

Layout:

| Path | Target | Content |
|---|---|---|
| `native/daemon/wire/` | `nodetool_daemon_wire` | Frame codec, message structs, error codes, endpoint and record paths. Depends on `nodetool_core` and `nlohmann_json`. |
| `native/daemon/client/` | `nodetool_daemon_client` | `Client`, discovery and start, the three service backends, `moduleCall`, `modelCall` |
| `native/daemon/server/` | `nodetool-daemon` | Listener per platform, dispatcher, sessions and grants, backend table, lifecycle. Subcommands `serve`, `call`, `watch`, `status`, `stop`. |
| `native/daemon/tests/` | CTest | Below |

Harness: `nodetool-daemon call --data-dir <dir>` reads one request header per
line on stdin, with an optional `@file` payload, and prints response headers.
`watch` prints events. Both start the daemon on demand and connect as a
trusted client. Every test below runs headless through the client library or
this CLI.

Files that no step may change: `native/documents/include/`, `native/rows/include/`,
`native/settings/include/`, `native/secrets/include/`, `native/media-store/`,
`native/server-session/`, `native/net/`, every QML file, and app code that
calls `AppHost` accessors, such as `AutosaveController`.

| Step | Ships | Files that change | Tests |
|---|---|---|---|
| S1. Two apps, one folder (macOS, Linux) | Wire version 1. Daemon on the lane backend with `documents.core.v1`, `rows.read.v1`, `settings.v1`, `changes.v1`. Trusted sessions only. Lifecycle of section 6 without upgrade. Opt in with `NODETOOL_DAEMON=1`. | New: `native/daemon/**`. Changed: `native/app-host/src/app_host.cpp` (`openLocal` branch, resolver reads `rows()` only, F5), `native/app-host/include/nodetool/app_host/app_host.h` (`LocalOwner`), `native/app-host/CMakeLists.txt`, `scripts/test-affected-native.mjs`, `.github/workflows/native-timeline.yml`, `native/AGENTS.md`. | `tst_daemon_wire`: frame round trip, each limit, malformed frames. `tst_daemon_loopback`: every S1 method against a temporary folder. `tst_daemon_two_clients`: two clients save two documents, then the same document, and the second gets `conflict`. Events reach the other client with the writer's instance. `tst_daemon_lifecycle`: 8 clients start at once and one daemon runs. Idle exit. A stale record. A Node-held lock gives `ServerOwnsFolder`. `tst_daemon_crash`: kill the daemon at a save hook before COMMIT and after it, then retry with the same `mutationId`. `tst_app_host`: the existing local cases run again with `LocalOwner::Daemon`. |
| S2. Windows pipe | `listener_win.cpp`, client pipe transport, detached start on Windows | `native/daemon/**` only | `tst_daemon_pipe_win`: the DACL holds one SID. A second first-instance create fails. A remote-client open is rejected. Overlapped read and write of a 64 MiB payload. Every S1 suite on Windows CI. |
| S3. Secrets | `secrets.v1` with `keychainItems()`. `daemon::openSecrets`. | `native/daemon/**`, `native/app-host/src/app_host.cpp` (secrets branch) | Loopback with an injected in-memory `SecretItems`. A value set by one client is read by another. No value appears in the log. The 2560-byte limit. |
| S4. Manifest grants | `mini` sessions, grant set, enforcement, `session.updateManifest` | `native/daemon/**`, `app_host.h` (`appManifest`) | `tst_daemon_grants`: one case per row of 5.1, allowed and denied. Project scope on get, list and events. A manifest swap revokes a subscription. A hash mismatch. A request in flight keeps its old grants. The audit asserts that every method in the catalogue has a grant rule and that it inspected more than zero methods. |
| S5. C++ store and the gap operations | Schema guard (D10). `documents.lifecycle.v1`, `assets.write.v1`, `projects.*` in C++. `AppHost::call(method, json)` and `AppHost::supports(method)`, which route to the `Datastore` in process and to the wire in daemon mode. | `native/daemon/**`, `app_host.{h,cpp}`, `TimelineListController.cpp:299-313`, `:595`, `:672-674` (use `AppHost::call`), `EntityLibrary.cpp` (local branch replaces the refusal at `:415`), `native/document-editor/src/host/DocumentEditorHost.cpp` (use the daemon for `versions.list`), new generator script for the schema header | Oracle runs for `assets.updateMetadata`, `projects.assignDocument` and `assets.import` against a Node server on a copy of the folder. Metadata compare under two racing clients: one wins and one gets `conflict`. Import with `move` true and false. Staging sweep. A database one migration ahead is refused with exit 5. |
| S6. Daemon by default | `Auto` means daemon. Upgrade and `daemon.retire`. Shared data folder (Q2). | `app_host.cpp` (default), `native/timeline/src/app/startup/LocalDatastoreStartup.cpp:69` | Version skew: an old client with a new daemon, and the reverse. Retire with a save in flight. Two real apps headless on one folder. |
| S7. Graph runner through the daemon | `rows.write.v1`, entity methods, `modelCall`, `models-daemon.mjs` | `native/daemon/**`, `native/graph-runner/include/nodetool/graph_runner.h` (`HostOptions`), `native/graph-runner/guest/host/context.mjs`, new `models-daemon.mjs`, the app code that builds `HostOptions` | The guest model tests against a daemon fixture. A workflow run that saves a timeline gets `conflict` on a stale base. A run under a mini session is denied a kind outside its grants. |
| S8. Port reads, settings and saves | The C++ store serves `rows.*`, `settings.*`, then `documents.save` per kind | `native/daemon/**` | The oracle of 9.3 per method and per kind. The 5 MB timeline save against the targets of `architecture-review.md`, track F. |
| S9. No JavaScript in the daemon | Remove the lane backend. Add `nodetool-migrate`. | `native/daemon/**`. `native/datastore` stays for the migrator and for in-process tests. | The daemon binary links no QuickJS symbol, checked with `nm` in CI. A fresh folder is migrated by the helper. |
| S10. Remove the old paths | Delete `openModelRepository`, the timeline's in-process local mode default, `LocalOwner::InProcess` outside tests, and the timeline's bundled Node server (`BundledServer`, `scripts/stage-server.sh` packaging) | `native/graph-runner/guest/host/models.mjs`, `models-documents.mjs`, `app_host.cpp`, `native/timeline/src/server/BundledServer.{h,cpp}` and its callers | Existing suites. |

## 13. Decisions after review

| Question | Decision |
|---|---|
| Q1. QuickJS inside the daemon from S1 until S9 | Accepted. The lane backend runs the TypeScript save rules in one process, the daemon. No JavaScript runs in the apps or travels on the wire. S9 stays the target. |
| Q2. The shared folder | Node's default data folder. Studio, Electron and native apps see the same data. `writer.lock` lets the Node server or the daemon own the folder, one at a time (D2). |
| Q3. Keychain items written by the timeline | The daemon reads them: the master key, and once the per-key entries for the import of D9. A signed build with the `ai.nodetool.native` access group confirms it before S3. |
| Q4. Secret names after a restart | Resolved by D9. The names come from `nodetool_secrets`. |
| Q5. The bundled Node server | The timeline's bundled Node server is removed (S10). The daemon replaces it as the owner of local data. |
