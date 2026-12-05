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
checked says "unverified". Section 14 maps the findings of the external review,
which has its own F codes, to the sections that resolve them.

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
host sets it. It compares only the newest version (section 8).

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

**F8. The document editor has no entry point that opens a database.** Its only
executable is `nodetool-document-editor-preview`, which opens Markdown files
(`native/document-editor/preview/main.cpp:92-112`). `openLocalDocumentServices`
has callers only in tests. It opens its own `Datastore` when none is supplied
(`native/document-editor/src/host/DocumentEditorHost.cpp:220-240`), so it takes
`writer.lock` beside any other app.

**F9. `NODETOOL_DAEMON` alone selects nothing in the timeline.** Local startup
needs `NODETOOL_LOCAL_DATASTORE`, `--local-datastore`, `--data-dir` or
`--local-db` (`LocalDatastoreStartup.cpp:25-52`). A failed local open prints
the message and exits 1 (`native/timeline/src/main.cpp:787-793`). No app code
handles `Errc::ServerOwnsFolder`.

**F10. The write lane authorizes project folders once, at start.** The guest
captures `grants.folders` when the module loads and refuses a project folder
outside them (`native/graph-runner/guest/modules/documents/entry.mjs:30-31`,
`:43`). `AppHost` passes `LocalOptions.projectFolders`, or the data folder when
the list is empty (`native/app-host/src/app_host.cpp:547-550`). The file write
runs after COMMIT and its failure is caught
(`packages/document-services/src/save.ts:321-338`), so a save can succeed while
the project file stays unchanged.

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
unset variable is in process until S6 and daemon after it. In daemon mode
`LocalOptions.projectFolders` feeds only the app's media roots
(`app_host.cpp:607`, `:642`). The daemon finds project folders itself (D13).

Two editor factories sit above `openLocal` and change in S1 (F8, F9):

| Factory | Change |
|---|---|
| `nt::app::takeLocalDatastoreArgs` and `openLocalDatastoreHost` (`LocalDatastoreStartup.cpp:23-90`) | `NODETOOL_DAEMON=1` sets `enabled`. `--local-db` and `--data-dir` reach the client as the canonical database path (4.1). `LocalDatastoreOpenResult` carries the `Error` (code and subject), not only text. |
| `native/timeline/src/main.cpp:787-793` | On `ServerOwnsFolder` with a base URL, the app opens remote mode against that URL. Every other error prints the code and the message and exits 1. |
| `openLocalDocumentServices` (`DocumentEditorHost.cpp:220-240`) | `LocalDocumentHostOptions` gains `owner`. In daemon mode the factory builds `documents`, `rows` and `settings` from `daemon::Client` and opens no `Datastore`. `DocumentHostServices` gains a `versions` call that replaces the direct `callRead("versions.list")` (`:864`). |
| `nodetool-document-editor-preview` (`preview/main.cpp`) | Gains `--data-dir <dir> --document <kind>:<id>`, which opens the document through `openLocalDocumentServices`. This is the document editor's database entry point (F8). |

**D2. The daemon and a local Node server exclude each other through
`writer.lock`, with no second lock.** Both take the same lock before they open
SQLite (`server.ts:1498-1533`). The loser reads the holder's `appName` from the
lock file and reports it through the launch result (6.2):

| Holder | Launch result | Client result |
|---|---|---|
| `nodetool-daemon`, same database | `lost_race` | Connect to it. Start again when it is gone (6.2). |
| `nodetool-daemon`, another database in the folder | `other_database` | `Errc::Busy`. `Error.subject` holds that database path. |
| `nodetool-server` with a published record | `server_owns` with `baseUrl` | `Errc::ServerOwnsFolder`. `Error.subject` holds `baseUrl` from `server.instance.json`. |
| `nodetool-server` with no record | `server_owns`, no `baseUrl` | `Errc::ServerOwnsFolder` with an empty subject and the text "A NodeTool server owns this folder and does not publish its address". Node publishes no record with auth enforced or without file storage (`server-instance.ts:253-261`). |
| Any other app | `busy` | `Errc::Busy` with the holder name, formatted by `formatWriterLockError` (`app_host.h:91`). |

Node writes its record after its migration (`server.ts:1601-1602`), so the
daemon reads `server.instance.json` again for up to 2 s before it reports a
missing `baseUrl`. The lock file gets its holder text after the lock is taken
(`writer_lock.cpp:319-327`), so a loser that reads an empty holder reads again
for up to 250 ms.

A Node server that starts while the daemon runs gets its existing lock error
and names `nodetool-daemon` as the holder. The daemon does not hand the folder
over while clients are connected.

## 4. Wire protocol

### 4.1 Transport

| Platform | Endpoint | Protection |
|---|---|---|
| macOS, Linux | Unix stream socket `<rt>/nodetool-daemon/<key>.sock` | `<rt>/nodetool-daemon` has mode `0700`. The client refuses a folder that is a symlink, has another owner or has another mode. After `connect` it checks the peer uid with `getpeereid` or `SO_PEERCRED`. |
| Windows | `\\.\pipe\nodetool-daemon-<key>`, byte mode, overlapped | DACL grants `GENERIC_ALL` to the current user's SID only. `PIPE_REJECT_REMOTE_CLIENTS`. `FILE_FLAG_FIRST_PIPE_INSTANCE` on the first instance. The daemon keeps one free listening instance. |

`<rt>` is `$XDG_RUNTIME_DIR` on Linux (fallback `/tmp/nodetool-<uid>`) and the
per-user temporary folder from `confstr(_CS_DARWIN_USER_TEMP_DIR)` on macOS.
The data folder is not used, because `sun_path` holds 104 bytes on macOS.

The identity of a daemon is its canonical database path, the path
`canonicalDatabasePath` returns (`native/datastore/src/datastore.cpp:1055`).
`<key>` is the first 16 hex characters of SHA-256 over that path. On Windows
the user's SID string and a newline come before the path. The client computes
the endpoint from the database it wants. It never takes an endpoint from a
file, so a copied `daemon.json` cannot send it to another daemon.

`writer.lock` covers a folder, not a file, so one folder serves one database at
a time. `--local-db backup.sqlite` beside a served `nodetool.sqlite3` gets
`other_database` (D2).

Windows client rules before `hello`:

1. Open the computed pipe name with `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`.
2. On `ERROR_PIPE_BUSY`, call `WaitNamedPipeW` for up to 2 s and open again.
3. Read the pipe's owner with `GetSecurityInfo(OWNER_SECURITY_INFORMATION)`.
   Close the handle when the owner is not the current user's SID.

One connection per client process and database. All services and the graph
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
| 8 | 4 | `headerLen` | `u32` LE. At most `frameLen - 8`. |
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
| 8 | `retire` | client to daemon, also before `hello` (6.5) |

The frame layout and types 1, 2, 7 and 8 never change between wire versions.

A receiver checks a frame in this order and allocates nothing before step 3:

1. `frameLen` is at least 8 and at most the hard bound. The bound is 64 KiB
   before `welcome`. After it the bound is 8 + 1 MiB + `limits.maxPayloadBytes`
   (default 64 MiB).
2. `headerLen` is at most `frameLen - 8` and at most 1 MiB. The check runs
   before any subtraction.
3. `type` is known, `flags` and reserved are 0, and the header parses as one
   JSON object.

| Failure | Class | Outcome |
|---|---|---|
| Any check above fails, or EOF arrives inside a frame | Transport violation | `goodbye {code: "protocol"}` and the connection closes. The client completes the request it was sending with `Internal` and does not send it again. |
| A request payload is above the method's own limit and inside the frame bound | Method refusal | `too_large` response with `{limit}`. The session stays open. |
| A response payload would be above `maxPayloadBytes` | Method refusal | `too_large` in place of the result. |

The client library checks a payload against `maxPayloadBytes` before it sends
and fails the `Op` with `too_large` locally. A daemon therefore sees an
oversized frame only from a broken client.

**D4. Headers are JSON. Bodies travel as raw payload bytes.**

| Option | Verdict | Reason |
|---|---|---|
| JSON envelope with the body inside | Rejected | A 5 MB document would be escaped or parsed again at each hop. The review measured about 68 ms for one such pass (`architecture-review.md`, F7). |
| MsgPack | Rejected | `nodetool_protocol` has no MsgPack codec. The validators take `nlohmann::json`. The interfaces already carry JSON `Bytes` (`documents.h:43`, `rows.h:77-94`). MsgPack would add a conversion on both sides and remove none. |
| JSON header plus raw payload | Chosen | Headers stay under 1 KB and can be read in a log and written by hand in a test tool. A document body, a row page or a list result passes through as the bytes the backend produced. The daemon parses a body once, in the validator. |

Typed fields in a header use the names of the `nodetool_protocol` DTOs. Payload
bytes for rows and documents are the JSON those DTOs decode
(`native/rows/include/nodetool/rows/typed.h:20-44`).

### 4.3 Handshake, session and capabilities

The client sends `hello` first. The daemon answers `welcome` or `goodbye`.

`hello` header:

| Field | Type | Meaning |
|---|---|---|
| `protocol` | `{min, max}` | Wire versions the client speaks. Version 1 is this page. |
| `client` | `{name, version, pid, daemonVersion}` | Diagnostics. `daemonVersion` is the daemon binary this client ships (6.5). |
| `database` | string | The canonical database path the client wants. The daemon answers `goodbye {code: "wrong_database"}` when it serves another one. |
| `instance` | 32 hex | The connection's editing instance. It is the default `writerInstance` of this client's writes (4.6). |
| `userId` | string | Owner id. `"1"` in local mode (`app_host.h:50`). |
| `app` | `{kind: "trusted", name}` or `{kind: "mini", id, manifestPath, manifestHash}` | Identity (5.3). |
| `projectId` | string, optional | Session project. Same meaning as `setProject`. |
| `want` | string[] | Capabilities the client needs. A missing one fails the handshake. |

`welcome` header:

| Field | Type | Meaning |
|---|---|---|
| `protocol` | number | Highest version in both ranges. |
| `daemon` | `{version, pid, instanceId}` | `instanceId` is the feed epoch (4.6). |
| `database`, `dataDir` | string | What this daemon serves. The client compares both with its own paths and closes on a difference, before it sends a request. |
| `session` | number | Session id for logs. |
| `schemaVersion` | string | Latest applied migration. |
| `capabilities` | string[] | Everything this daemon serves. |
| `grants` | object | The effective grant set (5.1). |
| `limits` | object | 4.7. |
| `idleTimeoutMs` | number | Information only. |

Capabilities group the methods of section 7. A daemon lists a capability only
when every method in it has a backend.

| Capability | Methods | First step |
|---|---|---|
| `documents.core.v1` | `documents.load`, `documents.save` | S1 |
| `documents.versions.v1` | `documents.versions` | S1, when the read module has `versions.list` |
| `rows.read.v1` | `rows.get`, `rows.getMany`, `rows.list`, `rows.loadDocument` | S1 |
| `settings.v1` | `settings.*` | S1 |
| `changes.v1` | `changes.subscribe`, `changes.unsubscribe`, events | S1 |
| `secrets.v1` | `secrets.*` | S3 |
| `documents.lifecycle.v1` | `documents.create`, `documents.remove`, `documents.rename`, `projects.assignDocument` | S5 |
| `projects.write.v1` | `projects.create`, `projects.update`, `projects.remove` | S5 |
| `assets.write.v1` | `assets.stage`, `assets.import`, `assets.updateMetadata`, `assets.replaceBytes` | S5 |
| `rows.write.v1` | `threads.*`, `messages.create`, `workflows.*` writes, `entities.*` writes | S7 |

Project writes have their own capability because the timeline enables Create
Project from it (`TimelineListController.cpp:309-314`), and S5 ships them
before the other row writes. `AppHost::supports(method)` answers from this
list.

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
| `unauthorized` | `Unauthorized` | no | `{key}` | A write to a host-configured setting (`native/settings/README.md:47`). |
| `conflict` | `Conflict` | no | `{currentUpdatedAt}`, copied to `Error.subject` | Stale base revision, or an asset metadata compare that failed. |
| `validation` | `Invalid` | no | `{issues, unknownFields}` | Strict schema failure, malformed `mutationId`, empty base, schema version above what the daemon writes. `unknownFields` fills `Error.unknownFields`. |
| `schema_downgrade` | `SchemaMismatch` | no | `{stored, sent}` | A save with a document schema version below the stored one (`save-rules.ts:102-108`). |
| `attach_denied` | `NotGranted` | no | `{refs}` | The save attaches an asset the owner cannot read (`packages/document-services/src/refs.ts:705-723`). |
| `not_found` | `NotFound` | no | | The row is gone or belongs to another owner. |
| `in_use` | `Conflict` | no | `{referencedBy}` or `{path}` | `projects.assignDocument` on a document that others reference, or an import whose target name is taken. |
| `schema_too_new` | `SchemaMismatch` | no | `{database, daemon}` | Sent in `goodbye` and in the launch result. See 8. |
| `wrong_database` | `Invalid` | no | `{database}` | Sent in `goodbye`. The daemon serves another database (4.3). |
| `shutting_down` | `Offline` | yes | `{reason}` | The daemon drains. The client reconnects (4.10). |
| `busy` | `Busy` | yes | | SQLite stayed busy past its timeout. |
| `too_large` | `Invalid` | no | `{limit}` | Method refusal of 4.2. |
| `unsupported` | `Unsupported` | no | `{capability}` | Unknown method, or a capability this daemon lacks. |
| `cancelled` | `Cancelled` | no | | Removed from the queue after `cancel`. |
| `manifest_mismatch` | `Invalid` | yes | `{daemonHash}` | The manifest on disk does not match `manifestHash`. The client reads it again. |
| `incompatible` | `Unsupported` | no | `{daemon: {min, max}}` | No common protocol version. Sent in `goodbye`. |
| `protocol` | `Internal` | no | | Transport violation of 4.2. The connection closes. |
| `corrupt` | `Corrupt` | no | | A stored row does not decode. |
| `internal` | `Internal` | no | | Anything else. |

The lane backend must keep the service's error. Today the write lane maps the
guest's code string to an `Errc` and drops `data` except
`currentUpdatedAt` (`datastore.cpp:67-76`, `:534-545`), so a schema downgrade
and the unknown-field paths cannot reach a client. S1 adds a lane call that
returns the guest's code and its `data` object unchanged, and the daemon maps
the service code to the table above. The code strings the guest emits for each
refusal are unverified. `tst_daemon_refusals` lists them.

### 4.6 Change feed

The daemon numbers every change event with a `u64` `seq`, starting at 1 for
each daemon run. `daemon.instanceId` is the epoch. The daemon keeps the last
4096 events in a ring. The IO thread owns the ring and the subscriptions, so
it registers a subscription and copies its replay out of the ring in one step.
No event can fall between replay and live delivery.

A cursor is `{epoch, seq}`. The client keeps two values for each subscription:

| Value | Meaning | Moves when |
|---|---|---|
| Applied cursor | Every matching event up to it reached the watchers | The client delivers an event or a mark |
| Replay head | The newest `seq` at subscribe time | Never. It is information only. |

Only the applied cursor is ever sent as `since`.

| Message | Header |
|---|---|
| `changes.subscribe` request | `{kinds: string[], projectId?, id?, since?: {epoch, seq}}` |
| Its response | `{sub, epoch, head, resync}` |
| `changes.unsubscribe` request | `{sub}` |
| `event` frame | `{sub, seq, prev, event}` |

`event` is `{kind, id, projectId, change, revision: {updatedAt, schemaVersion}, writerInstance, ownerId}`,
the fields of `datastore::ChangeEvent` (`change_bus.h:14-23`). `change` is
`created`, `updated`, `deleted`, `resync` or `revoked`. An `event` frame with
`event: null` is a mark. It carries no change and moves the applied cursor to
its `seq`. `prev` is the `seq` of the previous frame sent on this subscription.
For the first frame it is `since.seq`, or `head` when the request had no
`since`.

| Case | Behaviour |
|---|---|
| Normal | The client checks `prev` against its applied cursor, delivers the event, then moves the cursor to `seq`. |
| `since` in the ring and same epoch | The daemon sends the matching events after `since.seq`, then a mark at `head`. `resync` is `false`. A replay from 40 with head 45 starts with `prev: 40`. |
| Disconnect inside a replay | The applied cursor holds the last delivered `seq`. The next subscribe replays from there. |
| `since` too old or another epoch | `resync` is `true`. The client delivers one kind-wide `Resync` to each watcher, the same event the interfaces define today (`documents.h:26`, `rows.h:31`), and sets the applied cursor to `head`. |
| `prev` does not match | The client subscribes again with its applied cursor. |
| Quiet subscription | The daemon sends a mark when the head is 1024 or more ahead of the last frame it sent. The cursor then stays inside the ring. |
| Outbound queue above `limits.eventQueue` | The daemon drops this subscription's queued events and sends one frame with `change: "resync"`, an empty `id` and `seq` set to the head at that moment. That `seq` is the new baseline. The receiver ignores `prev` on this frame. |
| Grants or session project change | 5.5. |

A watch that starts after a load must not lose the commits between the two.
`Documents::watch` takes no cursor, and its header may not change (section 12).
The client library closes the gap itself:

| Step | Rule |
|---|---|
| Read | Every `documents.load` and `rows.*` response carries `cursor`. The daemon reads the head before it dispatches the read, so the cursor is never ahead of the data. |
| Remember | The client keeps the cursor of the last load for each `(kind, id)`, 256 entries. |
| Watch one id | The subscribe request sends that cursor as `since`. A replayed event can repeat a change the load already holds. A watcher compares `revision.updatedAt`, as it does today. |
| Watch with no remembered cursor | The client delivers one `Resync` to the new watcher after the subscribe response. The watcher reloads. |

Writer identity has two levels:

| Field | Source | Use |
|---|---|---|
| `hello.instance` | One per connection | `Documents::instanceId()`. Default writer of every write. |
| `documents.save` param `editingInstance` | `SaveRequest.editingInstance` (`documents.h:138-154`) | One per editor window. The document editor creates one for each controller (`DocumentSyncController.cpp:11`) and sends it (`DocumentEditorHost.cpp:1241`). |

The daemon passes `editingInstance` to the save unchanged, so the revision rule
of `save-rules.ts:117-129` still sees two windows as two writers. The event's
`writerInstance` is that value. Window B does not suppress window A's event,
because the editor compares against its own controller's id
(`DocumentEditorHost.cpp:1170-1177`). For a write with no `editingInstance`,
the daemon stamps the event with `hello.instance`. That includes settings
writes, which the lane stamps with the datastore's instance today
(`datastore.cpp:292-309`). The daemon sends an event only when the session may
read the resource (5.1).

### 4.7 Cancellation, timeouts and back-pressure

`welcome.limits`:

| Field | Default | Meaning |
|---|---|---|
| `maxPayloadBytes` | 64 MiB | Largest payload in either direction |
| `maxRequests` | 64 | Request ids one connection can have open |
| `maxInboundBytes` | 96 MiB | Sum of request payload bytes of the open ids |
| `maxOutboundBytes` | 96 MiB | Response and event bytes the daemon queues for one connection |
| `eventQueue` | 1024 | Events queued for one connection |

| Topic | Rule |
|---|---|
| Request credits | A request id is open from the request frame until its response arrives or the connection closes. A timed-out request keeps its id open. The client holds further requests in a priority queue. A request above the remaining byte credit waits until it fits or until no other id is open. |
| Control frames | The daemon never stops reading a connection. `cancel`, `goodbye` and `retire` cost no credit, so they always arrive. A client that exceeds its credits commits a transport violation. |
| Cancel | `cancel` header is `{id}`. A request still in the scheduler (D12) leaves it and answers `cancelled`. A request that already runs is not interrupted and answers its real outcome. This matches the `Documents` contract: a cancelled save can still commit (`documents.h:135-137`), and the lane never interrupts a started write (`datastore.cpp:551-554`). |
| Abandoned `Op` | The client sends `cancel` when the caller drops or stops the `Op`. |
| Timeouts | The client owns deadlines: 30 s by default, 60 s for `documents.save` and `assets.import`. On expiry it completes the `Op` with `Timeout` and sends `cancel`. The daemon sets no request deadline of its own. |
| Outbound bytes | The daemon starts a read for a connection only while that connection's queued bytes are below `maxOutboundBytes`. Writes always start, because their responses carry no large payload. |
| All clients | Above 512 MiB of queued bytes in total, the daemon starts no read for the connection with the largest queue. |
| Stalled reader | A connection that accepts no byte for 30 s with data queued is closed. Its queue is freed. |
| Events | Bounded queue per connection. Overflow becomes a resync (4.6). A client that stops reading cannot block the daemon or other clients. |

### 4.8 Large payloads

**D5. Bytes that are not a document or a row page move by file handoff, never
through the socket.** Both processes run as the same user on one machine, so
the daemon can read any file the client can.

| Step | Rule |
|---|---|
| Stage | `assets.stage {name, contentType, projectId?}` returns `{handle, assetId, path}`. The daemon makes the staging file in the file system of the target: `.nodetool/staging/` of the project folder, or the staging folder of asset storage. It writes a journal entry `<handle>.json` with the asset id, the target path and the state `staged`. |
| Fill | For bytes in memory, the client writes them to `path`. For a file that exists, the client passes `source` to the import and the daemon copies it into the staging file. It uses a copy-on-write clone where the file system has one. The daemon never moves or changes a file it did not issue. |
| Publish | `assets.import {handle, source?, ...}` links the staging file to its target name and fails when the name exists (`in_use`). The copy is always inside one file system, so a project folder on another volume works. Then the journal state becomes `published`. `packages/asset-services/src/project-asset.ts:212-219` is the precedent. |
| Commit | The daemon writes the asset row with the staged `assetId`, then deletes the journal entry and the staging name. |
| Retry | An import whose `assetId` row exists returns that row with `replayed: true`. The caller can always identify its result by `handle`. |
| Crash before publish | At start the daemon deletes the staging file and the journal entry. |
| Crash after publish, before commit | At start the daemon finds a `published` entry with no row. It removes the target only when the file still has the staging name as a second link, the test `packages/asset-services/src/legacy-asset-move.ts:40-43` uses. Then it deletes the entry. |
| Crash after commit | The row exists. The daemon deletes the entry and the staging name. |
| Sweep | A handle lives while its connection is open. The daemon removes the handles of a closed connection that reached no import, and every entry of an earlier daemon run after the recovery above. No rule deletes by age. |

Chunked streaming was rejected. It needs flow control, partial-upload state
and a second copy of every byte, and it gains nothing on one machine. Asset
reads do not use the daemon at all. The app's local `MediaStore` opens the
files (D1).

### 4.9 Concurrency and ordering

Requests can be pipelined. Responses can arrive in any order.

**D12. One write scheduler on the IO thread orders every write before it
reaches a backend.** The write lane alone cannot give the guarantees below. It
takes the next job by priority (`datastore.cpp:617-622`), and it publishes a
change before it completes the operation (`datastore.cpp:524-530`).

| Rule | Statement |
|---|---|
| Identity | Each accepted write gets a `writeSeq` and a conflict key: `(kind, id)` for a document, `setting`, `secret:<name>`, `asset:<id>`, `project:<id>`. |
| One at a time | The scheduler releases one write to one backend and waits for its completion. The lane backend and the C++ store share this one token, so two backends never write at once. The lane's own queue never holds more than one job. |
| Same key | A write waits for every earlier write with its key, whatever its priority. |
| Other keys | Priority first, then `writeSeq`. |
| Events of a write | The lane posts a write's events before its completion. Only one write runs, so every event that arrives while write W runs belongs to W. The IO thread holds them, queues W's response, then numbers and queues the events. The C++ store returns its events with the result. |
| Stamp | The IO thread sets `writerInstance` on W's events (4.6). |

| Guarantee | Statement |
|---|---|
| Writes | One write at a time, in scheduler order. |
| Per key | Two writes to the same key run in the order the daemon accepted them, across connections and priorities. |
| Read after write | A read sent after the client received a write's response sees that write. A read pipelined before the response has no such guarantee. |
| Response before event | On every connection, the response to a write is queued before the events of that write. |
| Events | Events on one subscription arrive in `seq` order. |
| Across clients | Last writer by base revision. The second save with a stale base gets `conflict`. |

### 4.10 Reconnect

The client sends an operation again by itself only when the daemon can tell a
repeat from a new operation, or when a precondition makes the repeat harmless.

| Situation | Client behaviour |
|---|---|
| EOF or error before `welcome` | Restart discovery (6.2). |
| EOF after `welcome` | Reconnect with backoff 50 ms to 2 s. Run discovery, so a new daemon starts when the old one is gone. |
| In-flight reads | Sent again. |
| In-flight `documents.save` | Sent again with the same `mutationId`, until the `Op`'s 60 s deadline. A save that committed returns from `document_mutations` with `replayed: true` (`save.ts:260-291`). The record lasts for 32 results per document and 24 hours (`packages/models/src/document-mutations.ts:17-19`). Past that, the repeat fails the base compare and answers `conflict`, because the first delivery changed the revision. It never writes twice and never replaces a newer save. |
| In-flight `assets.updateMetadata` | Sent again. `expectedMetadata` is its precondition. A `conflict` on the repeat is reported, and the caller's retry loop reads the row again (`EntityLibrary.cpp:444-482`). |
| In-flight `assets.import`, `assets.replaceBytes` | Sent again. The staged `assetId` identifies the first delivery (4.8). |
| Every other in-flight write | Completes with `Offline` and the subject `outcome_unknown`. The client does not send it again. This covers `settings.update`, `settings.setToolRule`, `secrets.set`, `secrets.remove`, `documents.create`, `documents.remove`, `documents.rename` and every row write. A repeat could replace a value another client wrote in between (`packages/document-services/src/settings-module.ts:153`, `packages/models/src/secret.ts:139`). The caller reads the value and decides. |
| Subscriptions | Subscribe again with the applied cursor. A new epoch gives `resync`. |
| `goodbye {reason: "upgrade"}` | 6.5. |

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
 "client":{"name":"nodetool-timeline","version":"0.9.0","pid":4211,"daemonVersion":"0.9.0"},
 "database":"/Users/me/.local/share/nodetool/nodetool.sqlite3",
 "instance":"5b1e0c9a7d2f4e6a8c3b1d0f9e8a7b6c","userId":"1",
 "app":{"kind":"trusted","name":"nodetool-timeline"},
 "want":["documents.core.v1","rows.read.v1","changes.v1"]}

D  welcome
{"protocol":1,
 "daemon":{"version":"0.9.0","pid":4188,"instanceId":"c0ffee00c0ffee00c0ffee00c0ffee00"},
 "database":"/Users/me/.local/share/nodetool/nodetool.sqlite3",
 "dataDir":"/Users/me/.local/share/nodetool",
 "session":3,"schemaVersion":"20261210_000001",
 "capabilities":["documents.core.v1","rows.read.v1","settings.v1","changes.v1"],
 "grants":{"trusted":true},
 "limits":{"maxPayloadBytes":67108864,"maxRequests":64,"maxInboundBytes":100663296,
           "maxOutboundBytes":100663296,"eventQueue":1024},
 "idleTimeoutMs":30000}

C  request, payload = 18,204 bytes, the timeline save input as JSON
{"id":1,"method":"documents.save","priority":0,
 "params":{"kind":"timeline","id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8",
           "mutationId":"0a1b2c3d4e5f60718293a4b5c6d7e8f9",
           "editingInstance":"1d2c3b4a5f6e79808f9eadbccbdae9f8",
           "base":{"updatedAt":"2026-12-05T10:00:00.000Z","schemaVersion":7}}}

D  response
{"id":1,"ok":false,
 "error":{"code":"conflict","message":"The document changed since it was loaded.",
          "retryable":false,"data":{"currentUpdatedAt":"2026-12-05T10:00:04.512Z"}}}

C  request
{"id":2,"method":"changes.subscribe",
 "params":{"kinds":["timeline"],"id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8",
           "since":{"epoch":"c0ffee00c0ffee00c0ffee00c0ffee00","seq":41}}}

D  response
{"id":2,"ok":true,"result":{"sub":1,"epoch":"c0ffee00c0ffee00c0ffee00c0ffee00","head":41,"resync":false}}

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
| `documents.read` | Document kinds | `documents.load`, `rows.loadDocument`, `documents.versions`, every row read of that kind, and its events |
| `documents.write` | Document kinds | `documents.save`, `documents.create`, `documents.remove`, `documents.rename`, `projects.assignDocument` for that kind |
| `rows.read` | Row kinds that are not document kinds | `rows.get`, `rows.getMany`, `rows.list` and events of that kind |
| `rows.write` | `project`, `thread`, `message`, `workflow`, `entity` | The matching write methods |
| `assets.write` | `import`, `metadata`, `bytes` | `assets.stage` and `assets.import`, `assets.updateMetadata`, `assets.replaceBytes` |
| `settings.read` | Key patterns | `settings.list` (filtered), `settings.toolRules` under key `tool_rules` |
| `settings.write` | Key patterns | `settings.update`, `settings.setToolRule` |
| `secrets.read` | Exact names | `secrets.get`, and `secrets.list` filtered to these names |
| `secrets.write` | Exact names | `secrets.set`, `secrets.remove` |

A row read of a document kind returns the whole document. `timelines.get`
returns the full timeline (`packages/document-services/src/reads/timelines.ts:19-27`),
and `documents.load` in the read module calls the same getter
(`native/graph-runner/guest/modules/reads/entry.mjs:59-65`). So `rows.read`
never names a document kind, and only `documents.read` opens one.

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

A request gets an immutable `Scope` when the daemon accepts it:
`{ownerId, projects}`, where `projects` is every project or a set of ids. The
daemon passes it into the operation as the `scope` input. A check in the
dispatcher alone cannot hold the project grant: `messages.list` authorizes by
the thread's owner and pages by thread id
(`packages/document-services/src/reads/messages.ts:32-45`), and the save
procedure owns its transaction (`packages/document-services/src/module.ts:339`).

| Check | Where | When |
|---|---|---|
| Method, verb, kind, setting key, secret name | Dispatcher, before the request enters the scheduler | Every request |
| Project of one row | Inside the operation, on the loaded row, in the same transaction as a write | Every request that names a row |
| Lists | The operation adds the project filter to its query, before the page limit | `rows.list`, `rows.getMany` |
| Moves | The operation checks the stored project and the target project | `documents.save` that changes the project, `projects.assignDocument` |
| Events | Before an event is queued for a subscription | Every event |

An operation that does not take `scope` yet answers `grant_denied` to a session
whose `projects` is not `"*"`. Trusted sessions are not affected. The S4 audit
lists every operation and fails on one with no scope rule. Which read and
write procedures need the new input is unverified beyond the two cited above.

A request finishes under the scope it was accepted with.

### 5.5 Manifest and project changes

The mini app host sends `session.updateManifest {manifestHash}` after it
reloads an app, and `session.setProject` when the user changes the project.
The daemon does not watch files. A connection that never sends
`session.updateManifest` keeps the grants it started with until it
disconnects.

On either method the daemon does four things between two requests:

1. It swaps the session's grant set.
2. It removes the queued events of this connection that the new set does not
   cover.
3. It closes each subscription the new set does not cover with one frame
   whose `change` is `revoked`.
4. It checks each request still in the scheduler against the new set and
   answers `grant_denied` where it fails.

A response to a request that already ran is delivered. It was authorized when
the daemon accepted it.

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
| `<dbDir>/writer.lock` | Lock holder | The one OS lock. The daemon takes it with `appName` `nodetool-daemon` (`writer_lock.h:33-34`). `<dbDir>` is the folder of the canonical database. |
| `<dbDir>/daemon.json` | Daemon | Diagnostics and the holder's database. No client takes an endpoint from it (4.1). |
| Staging folders and journals | Daemon | Upload handoff (4.8). |
| `<dbDir>/logs/daemon.log` | Daemon | Rotated at 10 MiB, two files kept. |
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
  "dataDir": "/Users/me/.local/share/nodetool",
  "database": "/Users/me/.local/share/nodetool/nodetool.sqlite3"
}
```

The daemon writes the record to a temporary file and renames it. On POSIX the
file has mode `0600`. On Windows the daemon opens it with
`FILE_FLAG_OPEN_REPARSE_POINT` and refuses a reparse point, as `WriterLock`
does (`writer_lock.cpp:261-263`). It replaces the file with a retry on a
sharing violation, the method of `packages/websocket/src/lib/server-instance.ts:95`.
A reader opens it with all three share modes, so a reader that holds the old
record does not block the replacement. The file inherits the ACL of the data
folder under `%APPDATA%`. A reader refuses a record whose owner is not the
current user.

**D7. `writer.lock` is the discovery lock.** A separate `daemon.lock` would let
a daemon and a Node server each hold "their" lock on one folder. One lock gives
one owner among daemon, server, CLI and in-process apps.

### 6.2 Start

Client, in `daemon::Client::connect`:

1. Resolve the canonical database path and compute the endpoint (4.1).
2. Connect and send `hello`. Check `welcome.database` and `welcome.dataDir`.
   On success, stop.
3. Otherwise start the daemon binary, detached, with a status channel:
   `nodetool-daemon serve --database <canonical path> --status <channel>`. The
   binary is `NODETOOL_DAEMON_PATH`, or the file beside the app executable, or
   `Contents/Helpers/` in a macOS bundle.
4. Read one launch result from the status channel.
5. Act on the result (table below). The whole procedure ends after
   `startTimeoutMs` (10 s) or five launches, whichever comes first.

The exit status of a detached daemon does not reach the launcher after a
double fork, so the result travels on the status channel: one JSON line, then
the daemon closes the channel. On POSIX the channel is an inherited pipe
descriptor. On Windows it is a named pipe the client creates with a random
128-bit name, because the second launch path below inherits no handle.

| Launch result | Fields | Client action |
|---|---|---|
| `serving` | `instanceId` | Step 2. |
| `lost_race` | Holder `instanceId` | Step 2, every 25 ms growing to 200 ms, for 2 s. If no connect succeeds, step 3. A daemon in its idle drain still holds the lock, and its contender exits with this result. The new launch starts when the old daemon is gone. |
| `other_database`, `server_owns`, `busy` | D2 | Report (D2). |
| `schema_too_new`, `migration_failed` | 8 | Report (8). |
| Channel closed with no line | | The daemon died. Step 3. |

Daemon:

1. Resolve the canonical database. Acquire `writer.lock` in its folder. A held
   lock ends the process with a result of D2.
2. Keep that one lock object until step 9 of the exit (6.3). No later step
   acquires or releases it.
3. Check the schema under the lock (8). When the database is behind, run the
   migration with the held lock, then check again.
4. Run the recovery passes: the import journal (4.8).
5. Start the backends with the held lock: the lanes, and from S3 the C++
   store.
6. Remove a leftover socket file. Only the lock holder does this.
7. Listen on the endpoint.
8. Write `daemon.json` and send `serving` on the status channel.
9. Start the idle timer.

Step 3 and step 5 need a lock handoff that the datastore does not have.
`Datastore::open` acquires the lock itself (`datastore.cpp:1061`), and
`Datastore::migrateDatabase` acquires and releases it (`datastore.cpp:1127`,
`:1141`). Called in sequence they free the folder between the steps, and
another process can migrate the database after the check. S1 adds two
overloads that take a `std::shared_ptr<WriterLock>`:
`Datastore::open(options, lock)` and `Datastore::migrateDatabase(options, lock)`.
The migrate lane borrows the lock and returns it when its worker has ended.
The existing overloads stay for in-process mode.

The start race: N clients start N daemons. One acquires the lock and reports
`serving`. The others report `lost_race`. All clients reach step 2.

Detached start:

| Platform | Method |
|---|---|
| POSIX | `setsid` after a double fork, stdio on `/dev/null`. The status descriptor is the only inherited one. |
| Windows, first path | `CreateProcessW` with `DETACHED_PROCESS \| CREATE_NEW_PROCESS_GROUP \| CREATE_BREAKAWAY_FROM_JOB` and no inherited handles. |
| Windows, parent in a job that forbids breakaway | `CreateProcessW` fails with `ERROR_ACCESS_DENIED`. The client then starts the daemon through `Win32_Process.Create`, so the daemon is not a child of the app and is outside its job. A kill-on-close job would otherwise end the daemon with its first launcher while a second app holds a lease (`native/timeline/scripts/scratch-job.cpp:119-124` builds such a job). That this path leaves the job on every supported Windows version is unverified. `tst_daemon_pipe_win` proves it. |

A crash or exit of the app that started the daemon does not end it.

### 6.3 Leases and idle exit

**D8. A lease is an open connection.** The OS closes the socket or pipe when a
client exits or crashes, so the daemon needs no heartbeat and no lease files.

The daemon exits when it has had zero connections for `idleTimeoutMs`
(default 30 s, `--idle-timeout-ms`, 0 disables). The accept loop and the timer
run on one thread, so the decision cannot race an accept:

1. Close the listener. A client in the backlog sees EOF before `welcome` and
   runs discovery again.
2. Delete `daemon.json`.
3. Stop the scheduler. It accepts no write.
4. Wait for the write that runs, with no cancel request, for up to 60 s.
5. Close every connection in two stages (11.1).
6. Shut the backends down. Checkpoint the WAL. Close SQLite.
7. Keep every buffer, the worker state and the lock object alive until the
   worker threads have ended.
8. If a worker is still alive at the deadline, skip the checkpoint and end the
   process. The OS frees the lock with the process, and SQLite replays the WAL
   on the next open.
9. Release `writer.lock`. Exit 0.

Step 4 is not `WriteLane::shutdown`. That call requests cancellation and can
return at its deadline with the worker alive (`datastore.cpp:766-775`).

The 30 s also cover an app that starts another app and exits.

### 6.4 Crash and stale state

| Event | Recovery |
|---|---|
| Daemon crash | The OS frees `writer.lock` and closes every connection. Clients run 4.10. The first one starts a new daemon. SQLite replays the WAL on open. The new `instanceId` makes every subscription resync. |
| Crash during a save, before COMMIT | The transaction never happened. The client's retry applies it. |
| Crash after COMMIT, before the response | The retry finds the `mutationId` and replays (`save.ts:129`, `:168-171`). |
| Crash after COMMIT, before project file and reference set | A replay with the same `mutationId` runs phase 3 again with the stored former file location (`save.ts:194-197`, `:267-281`). Only that replay repairs the save. A later save of the same document passes its own `previousFile` (`save.ts:212`), and a metadata-only save can skip the reference set. If the first client never returns, a file at the former location of a moved document and a stale reference set stay. A Node server crash leaves the same state today. Q6 asks for a start-time repair. |
| Stale `daemon.json` | The new daemon overwrites it in step 8. A client never deletes it and never trusts it. |
| Stale socket file | Removed in step 6 by the lock holder. |
| Stale pipe name | Windows removes a pipe with its last handle. |
| Client crash | Its connection closes. Its queued requests are dropped. A write that runs completes. Its staging handles are removed (4.8). |

### 6.5 Upgrade

`retire` is a frame, not a method, so a client the daemon refuses at `hello`
can still send it. Its header is `{reason, successorVersion}`. Its layout is
fixed for all wire versions (4.2). Any process of the same user can send it
(G4).

| Case | Behaviour |
|---|---|
| Protocol ranges overlap and the running daemon is not older than `client.daemonVersion` | The client uses the running daemon. |
| The client ships a newer daemon | The client sends `retire {reason: "upgrade", successorVersion}`. It works before or after `hello`. |
| No overlap and the client's daemon is not newer | `goodbye {code: "incompatible"}`. The client reports `Unsupported`. |
| Retiring daemon | It answers new requests with `shutting_down`, finishes the work in flight, sends `goodbye {reason: "upgrade", successorVersion}` to every client and exits as in 6.3. |
| Upgrading client | It runs 6.2 from step 3 when the old daemon's endpoint closes. |
| Other clients | After the `goodbye` they only try to connect for 5 s. They start no daemon in that time, so the new binary takes the lock. After 5 s they run 6.2 in full. |
| An older daemon wins the lock anyway | The data stays correct, because any daemon that opens the database passed the schema check. The upgrading client retires it once more. After two attempts it uses the running daemon when the protocol ranges overlap, and reports `Unsupported` when they do not. |
| The new daemon migrates the schema | Older clients keep working. They never see the schema, only the wire. |
| An older daemon starts on a newer database | Launch result `schema_too_new` (8). |

## 7. Method catalogue

Every method can answer `grant_denied`, `validation`, `unsupported`,
`shutting_down`, `cancelled`, `busy` and `internal`. The tables list the
others. "Lane" is a procedure of the existing QuickJS modules. "None" means no
local backend exists and the daemon's C++ store adds it (D11).

Server procedures marked `?` are unverified names.

### 7.1 Documents

| Method | Params | Payload | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|---|
| `documents.load` | `{kind, id}` | Response: the kind's response JSON | `{revision, cursor}` | `not_found`, `corrupt` | `documents.read` | `LocalDocuments::load`, write procedure `load` (`local.cpp:366`) | `<router>.get` (`native/documents/src/server.cpp:373`) |
| `documents.save` | `{kind, id, mutationId, base, editingInstance?}` | Request: the kind's save input | `{revision, projectId, replayed}` | `conflict`, `not_found`, `schema_downgrade`, `attach_denied`, `too_large` | `documents.write` | `LocalDocuments::save`, procedure `save` (`local.cpp:249`) | `<router>.update` (`server.cpp:606`) |
| `documents.create` | `{kind, projectId?}` | Request: create input. Response: the new document | `{id, revision}` | | `documents.write` | Procedure `create` when the module has it (`local.cpp:397`). The shipped manifest does not list it. | `<router>.create` (`server.cpp:408`) |
| `documents.remove` | `{kind, id}` | | `{}` | `not_found` | `documents.write` | Procedure `remove`, same condition (`local.cpp:451`) | `<router>.delete` (`server.cpp:433`) |
| `documents.rename` | `{kind, id, name}` | | `{revision}` | `not_found` | `documents.write` | Procedure `timeline.update` when present (`TimelineListController.cpp:672`) | `<router>.update` |
| `documents.versions` | `{kind, id}` | Response: version list JSON | `{}` | `not_found` | `documents.read` | Read procedure `versions.list` (`DocumentEditorHost.cpp:864`), not in the generated list | `?` |

`<router>` is `workflows`, `scripts`, `storyboards`, `sketch` or `timeline`
(`native/documents/src/documents.cpp:27-35`). `editingInstance` is 32 hex and
defaults to `hello.instance` (4.6).

A replayed save publishes its `updated` event again, as the server does
(`save.ts:267-281` runs phase 3 with `publish: true`, and the save contract
expects the notification at `packages/document-services/src/contract.ts:340`).
The native change builder drops it today (`datastore.cpp:324`). S1 removes
that line. A watcher that already holds the revision ignores the repeat.

### 7.2 Rows

| Method | Params | Payload | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|---|
| `rows.get` | `{kind, id}` | Response: row JSON or `null` | `{}` | | `rows.read` | `<prefix>.get` (`native/rows/src/local.cpp:225`) | `<router>.get` (`native/rows/src/server.cpp:338-341`) |
| `rows.getMany` | `{kind, ids}` | Response: JSON array | `{}` | | `rows.read` | `<prefix>.getMany` (`local.cpp:243`) | Parallel `<router>.get` (`server.cpp:390`) |
| `rows.list` | `{kind, projectId?, cursor?, limit?, query?}` | Response: page JSON | `{nextCursor, hasMore}` | | `rows.read` | `<prefix>.list` (`local.cpp:259`) | `<router>.list` (`server.cpp:442`, `:466`) |
| `rows.loadDocument` | `{kind, id}` | Response: document JSON | `{}` | `not_found` | `documents.read` | `documents.load` (`local.cpp:314`) | `<docRouter>.get` (`server.cpp:494-495`) |

Prefixes are in `native/rows/src/rows.cpp:28-41`. `Entity` and `Setting` have
none, so `rows.get` for them is `unsupported` until the C++ store serves them.

Every result also carries `cursor` (4.6).

### 7.3 Settings

| Method | Params | Result | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|
| `settings.list` | `{}` | Payload: settings JSON, filtered by `settings.read` | `settings.read` | Procedure `settings.list` (`native/settings/src/settings.cpp:96-99`) | `settings.list` |
| `settings.update` | `{settings: {key: value}}` | `{}` | `settings.write` on every key | `settings.update` (`settings.cpp:100-104`) | `settings.update` |
| `settings.toolRules` | `{}` | `{alwaysAllow: string[]}` | `settings.read` on `tool_rules` | `settings.toolRules` (`settings.cpp:105-108`) | `settings.toolPermissions.list` |
| `settings.setToolRule` | `{name, rule}` | `{alwaysAllow: string[]}` | `settings.write` on `tool_rules` | `settings.setToolRule` (`settings.cpp:109-114`) | `settings.toolPermissions.set` |

The method names, the field names `settings`, `name` and `alwaysAllow`, and
the result shapes equal what `settings::module` sends and decodes
(`settings.cpp:67-73`). It runs over the client's `moduleCall()` with no new
backend and no adapter (D1). A write to a host-configured key answers
`unauthorized` (4.5).

### 7.4 Secrets

| Method | Params | Result | Errors | Grant | Backend | Server procedure |
|---|---|---|---|---|---|---|
| `secrets.list` | `{}` | `{secrets: [{name, configured}]}`, filtered | | Any `secrets.read` | A read of `nodetool_secrets` | `settings.secrets.list` |
| `secrets.get` | `{name}` | `{value}` or `{value: null}` | `corrupt` when neither format decrypts | `secrets.read` on `name` | Decrypt the row | None. A server never returns a value. |
| `secrets.set` | `{name, value}` | `{}` | `validation` for an empty value | `secrets.write` | Encrypt and upsert the row | `settings.secrets.upsert` (`packages/websocket/src/trpc/routers/settings.ts:191`) |
| `secrets.remove` | `{name}` | `{}` | | `secrets.write` | Delete the row | `settings.secrets.delete` |

`Secrets::check` has no daemon method. The vendor check is a provider call, so
it stays in the app (G3): the client backend reads the value with
`secrets.get` and runs the app's `SecretChecker` (`secrets.h:56`).
`Secrets::source()` returns a `SecretSource` whose `read` calls `secrets.get`
and waits. Secret values travel in the header and are never logged.

**D9. Secrets live in the `nodetool_secrets` table. The daemon writes the
format Node writes and reads both formats Node reads.** The shared folder is
Node's (section 13, Q2), so each side must read the rows of the other.

| Part | Rule | Evidence |
|---|---|---|
| Table | `nodetool_secrets` in the folder's SQLite database | `packages/models-core/src/schema/secrets.ts:4`, `packages/models-core/src/sqlite-baseline.ts:87` |
| Write format | Fernet. Key: PBKDF2-SHA256 over the UTF-8 bytes of the master key string, salt `user_id` as UTF-8, 100000 iterations, 32 bytes. The first 16 bytes sign with HMAC-SHA256, the last 16 encrypt with AES-128-CBC and PKCS7 padding. Token: version byte `0x80`, 8-byte big-endian Unix time, 16-byte IV, ciphertext, 32-byte HMAC, as URL-safe base64 with padding. | `packages/models/src/secret.ts:81-82`, `packages/security-core/src/index.ts:203-253` |
| Read formats | AES-256-GCM first, then Fernet, the order of `Secret.getDecryptedValue`. AES-256-GCM: the same PBKDF2 to one 32-byte key. The stored value is base64 of IV (12 bytes), ciphertext, tag (16 bytes). | `packages/models/src/secret.ts:176-191`, `packages/security-core/src/index.ts:22-25`, `:46-80` |
| Master key source | `SECRETS_MASTER_KEY` when set. Otherwise the OS store entry with service `nodetool` and account `secrets_master_key`. | `packages/security/src/master-key.ts:23-24`, `:205-241` |
| First use | When neither source has a key, the daemon generates 32 random bytes as base64 and stores them in the OS store. If the store refuses, the operation fails and no secret is written. A key that is not stored would make every row unreadable after a restart. | `packages/security/src/master-key.ts:243-257`, `packages/security-core/src/index.ts:32-34` |
| First use by two daemons | The master key belongs to the user, not to a folder. The daemon holds `<rt>/nodetool-daemon/master-key.lock` while it reads, generates and stores, then reads the entry back and uses the stored value. Node does not take this lock. | New |
| OS store lookup | macOS: the daemon queries the generic password without `kSecUseDataProtectionKeychain` and without an access group. The native query adds both in an entitled build (`native/account/src/keychain_mac.cpp:83-93`) and would then read another store than Node. Windows: Credential Manager. The exact item Node's keytar writes on each platform is unverified. The S3 test with a Node-written key settles it. | `native/account/src/keychain_mac.cpp:83-93` |
| C++ crypto | CommonCrypto and Security on macOS, BCrypt on Windows, OpenSSL on Linux. | New, in `native/secrets` |
| When the key loads | At the first secret operation, once. The daemon caches it for the run. | |

The native apps' per-key OS store entries under service
`ai.nodetool.provider` (`native/secrets/README.md`) are not read and not
imported (section 13). A user enters those keys once again. The 2560-byte
value limit of those entries (`keychain_store.h:29`) does not apply to a row.
`secrets.list` is a read of the table, so it knows every name after a restart.

No lane procedure covers secrets, and the Node model code needs keytar, which
the QuickJS guest does not have. S3 therefore brings the first table of the
C++ store: SQL on `nodetool_secrets` on the store's own connections, with
writes under the scheduler (D12).

### 7.5 Assets

| Method | Params | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|
| `assets.updateMetadata` | `{id, expectedMetadata, metadata, name?, parentId?}` | Payload: the updated asset row | `conflict` when stored metadata differs from `expectedMetadata`, `not_found` | `assets.write: metadata` | None (F6) | `assets.update` with `expected_metadata` (`packages/websocket/src/trpc/routers/assets.ts:1556`, `:823-838`, `packages/models/src/asset.ts:157`) |
| `assets.stage` | `{name, contentType, projectId?}` | `{handle, assetId, path}` | `not_found` for the project | `assets.write: import` or `bytes` | None | None |
| `assets.import` | `{handle, source?, parentId?, metadata?, workflowId?, jobId?}` | Payload: the new asset row. `{replayed}` | `not_found` for `source` or the handle, `too_large`, `in_use` | `assets.write: import` | None (F6) | `POST /api/assets` multipart (`packages/websocket/src/http-api.ts:1149`, `:1531`) |
| `assets.replaceBytes` | `{id, handle, source?}` | Payload: the asset row | `not_found` | `assets.write: bytes` | None. Guest method `updateAssetBytes` (`models.mjs:25`). | `?` |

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
| `projects.relocate`, `projects.restoreDocumentFile` | Unverified | Unverified | | `rows.write: project` | None. The timeline calls them on the bundled server over HTTP (`native/timeline/src/server/projectfolder/ProjectFolderState.cpp:62-75`, `:269`, `:285`). | Same names |

### 7.7 Change feed and session

| Method | Params | Result | Grant |
|---|---|---|---|
| `changes.subscribe` | 4.6 | 4.6 | Read grant on every kind named |
| `changes.unsubscribe` | `{sub}` | `{}` | None |
| `session.setProject` | `{projectId}` | `{grants}` | Project in scope |
| `session.updateManifest` | `{manifestHash}` | `{grants}` | Mini sessions only |
| `daemon.status` | `{}` | `{version, pid, uptimeMs, schemaVersion, head, queuedBytes, connections: [{session, app, pid, sinceMs}]}` | None |

Retirement is the `retire` frame (6.5), not a method.

`Documents::watch` and `Rows::watch` map to `changes.subscribe`. The client
keeps one subscription per `(kinds, projectId, id)` filter and fans events out
to local watchers through each watcher's `Receiver`.

## 8. Schema ownership

The TypeScript migrations own the schema (F2). The daemon checks and never
edits it.

**D10. The daemon opens a database only when its applied migrations are
exactly the list the daemon was built for.** The check runs in S1, under the
lock the daemon already holds (6.2, steps 1 to 3).

| Piece | Design |
|---|---|
| Expected list | A generated header holds every version string in order, from `packages/models/src/migrations/versions.ts`. A `--check` mode fails CI on drift, as `generate-protocol-cpp.ts --check` does. |
| Check | Read every `version` from `_nodetool_migrations` (`runner.ts:105`, `:151-153`) and compare the set with the list. `gr::SqliteSchemaGuard` is not enough: it compares only the highest version (`native/graph-runner/src/host/sqlite_schema_guard.cpp:138-139`, `:155`), so an unknown earlier migration passes. The daemon has its own check in `native/daemon/server/`. |
| No tracking table, or known versions with some missing | Run the migration with the held lock (6.2), then check again. A second failure is `migration_failed`. |
| Equal | Open. |
| Any applied version the daemon does not know | Launch result `schema_too_new` and exit 5. The client reports `SchemaMismatch` with both newest versions and the text "Update this app". No connection is ever accepted in this state. |
| Migrator | `Datastore::migrateDatabase(options, lock)` runs the guest `migrate` procedure on a lane that borrows the held lock. From S9 the daemon passes the lock to a `nodetool-migrate` child process through an inherited handle and waits for it, so the daemon holds no QuickJS runtime. Whether an inherited `flock` or `LockFileEx` handle keeps ownership across that handoff on each platform is unverified and is an S9 test. |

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
| C++ store | SQL in C++ on one write connection and a pool of read connections | S3 onward, `nodetool_secrets` first |

Both backends write under the one scheduler of D12, so the lane's connection
and the store's write connection never write at once.

The lane backend runs the same TypeScript function as the server, so S1 has
every save rule with no parity risk. It also puts QuickJS in the daemon until
S9, which G2 forbids as an end state (F1, Q1). The gain is immediate even so:
one copy of the guest heaps for all apps, where the review counted 130 to
160 MB per app (`architecture-review.md`, F2).

Port order: secrets (S3), then new methods with no lane procedure (S5), then
reads, then settings, then `documents.save` kind by kind with `timeline` first
because its validator is already wired.

**D13. The daemon authorizes a project folder by its workspace row, as the
server's resolver does.** A second editor's project folder is then known with
no message from any client.

| Part | Rule |
|---|---|
| Source | The project's workspace row of the session owner, read at each save (`entry.mjs:36-45`). The row is the authorization. |
| Guest change | The write lane option `folders` gains the value `rows`. With it the resolver skips the `granted(path)` test (`entry.mjs:31`, `:43`). In-process mode keeps the list. |
| Mini sessions | The manifest's `projects` scope limits which project a session writes (5.4). The folder follows the project. |
| File failures | A phase 3 failure reaches `afterCommitFailed` (`save.ts:331`). The daemon logs it with the document id and counts it in `daemon.status`. The save still answers success, as on the server. |

That the Node server applies no folder list of its own is taken from the
comment at `entry.mjs:33-34` and is unverified in `@nodetool-ai/execution`.

### 9.3 Parity oracle

The pattern is the markdown-blocks oracle (`native/document-editor/CMakeLists.txt:233-241`)
and the protocol parity CLI (`native/protocol/tests/protocol_parity_cli.cpp`):
Node drives a C++ binary and compares.

| Part | Design |
|---|---|
| Driver | A Node test implements the whole `ContractHost` (`contract.ts:52-66`) over the daemon's socket: `create`, `save`, `saveAndCrash`, `remove`, `row`, `file`, `snapshots`, `notifications`. |
| Fault hook | `saveAndCrash` needs a process that dies after COMMIT. A daemon built with `NODETOOL_DAEMON_TEST_HOOKS` accepts `test.crashAfterCommit {mutationId}` and exits at that point of the next matching save. Release builds do not contain the method. |
| Inspection | `row` and `snapshots` read the database file read-only after the daemon answered. `file` reads the project folder. |
| Observer | `notifications` counts the `updated` events a second connection receives through `changes.subscribe`. That feed is the observer the oracle compares with the router's notifications. |
| Cases | `DOCUMENT_SAVE_CONTRACT` (`contract.ts:419`), the table the server router already runs. Plus the 5 MB timeline fixture of the review. |
| Reference | The router contract host (`packages/websocket/tests/document-save-contract-host.ts:112`). `packages/document-services/src/node-host.ts` supplies save hooks only and cannot be the reference. |
| Kinds | The contract has seven kinds (`packages/protocol/src/closure.ts:15-23`). The daemon serves five. The driver holds an explicit skip list, `application` and `jsscript`, each with its reason. |
| Comparison | Replies and refusals field by field. Then a dump of the rows each case touched, with ids and timestamps normalized: the document row, `document_mutations`, snapshots, the reference set, and the project file's bytes. |
| Gate | A kind's `documents.save` moves to the C++ store only when the run executed exactly the case names the contract lists for that kind and all matched. The CTest target compares the executed names with the expected set and fails on a missing case, an extra skip or zero cases. |
| Drift | The oracle runs in CI on every change under `packages/document-services/src`, `packages/models/src` and `native/daemon`. |

The same driver compares `rows.*` results between the read module and the C++
store before reads move.

## 10. Graph runner

Today the guest builds 57 model methods on a private SQLite handle (F4). The
context accepts replacement methods through `modelInterfaces`, but it builds
the local repository first: `createGuestModels` runs before the spread
(`native/graph-runner/guest/host/context.mjs:146-148`). An override alone
leaves the private handle open. The runner's SQLite grant covers a whole
directory (`native/graph-runner/include/nodetool/graph_runner.h:102-106`), and
`--models-db` only names a file in the context options
(`native/graph-runner/src/main.cpp:414-418`).

| Piece | Design | Step |
|---|---|---|
| Managed database exclusion | The host's SQLite shim refuses to open the canonical database of a data folder whose `writer.lock` another process holds, and its `-wal` and `-shm` files, whatever directory grant covers them. | S1 |
| Effect before S7 | With `NODETOOL_DAEMON=1`, a workflow run in the app has no model methods until S7. This is a stated limit of the opt-in period. | S1 |
| Host side | `HostOptions` gains `modelCall`: `function<Op<Bytes>(std::string method, std::string paramsJson, Bytes payload)>`. The app passes `client->modelCall()`. The run uses the app's connection and so the app's grants. | S7 |
| Guest side | With `modelCall` set, the context passes a daemon model service as `modelServices`, so `createGuestModels` never runs and no repository exists. A new `models-daemon.mjs` returns the names of `MODEL_METHODS` (`models.mjs:23-36`). Each is a thin call through one host function, `__host.models.call`. | S7 |
| Asset paths | `localPath` returns null without a repository (`context.mjs:849-851`). The host supplies `__host.assets.localPath(uri)` and the byte reads from the app's `MediaStore` leases. | S7 |
| Mapping | `getTimelineSequence` becomes `documents.load`. `updateTimelineSequence` becomes `documents.save` with a fresh `mutationId` and the caller's `baseUpdatedAt`. `upsertEntity` becomes `entities.upsert`. `createAsset` becomes `assets.stage` plus `assets.import`. Reads become `rows.*`. The full table is part of S7. | S7 |
| Effect | Guest writes get the server's save rules, which closes `host-interface-native.md` F3. | S7 |
| Standalone runner | `nodetool-graph-runner` gains `--data-dir`, which connects through the client library. `--models-db` stays for a private database file. The runner takes `writer.lock` beside that file for the run, and the exclusion above refuses a file another owner serves. | S7 |
| Removal | `openModelRepository` and its DDL (`models.mjs:69-107`) are deleted in S10. The `better-sqlite3` shim stays for user databases that nodes open. | S10 |
| Response shapes | The adapter reshapes daemon results to the shapes `models-documents.mjs` returns (`:36-60`). The guest's existing model tests run against a daemon fixture to prove it, through the embedded runner and the standalone one. | S7 |

## 11. Threads and ownership

Per `native/AGENTS.md` rules 9 to 16. Both libraries are Qt-free.

### 11.1 Daemon

| Thread | Owns | Touches |
|---|---|---|
| IO thread | Listener, every `Connection` (`unique_ptr` in a map), sessions, subscriptions, the event ring, the write scheduler (D12), the byte budgets, the idle timer | Sockets and pipes, frame parse, dispatch, grant checks |
| Write thread | The SQLite write connection of the C++ store. The `WriteLane` has its own worker. The scheduler lets one of the two write at a time. | One write at a time |
| Read threads (2 to 4) | One read-only SQLite connection each, WAL mode | Reads, including `nodetool_secrets` |
| Key loader | Nothing after it ends | One blocking OS store call at the first secret operation (D9). The key is immutable after the load. |

| Object | Owner | Destroyed |
|---|---|---|
| `Connection` | IO thread's map | In two stages, on the IO thread. Stage 1: mark it closing, cancel its pending I/O (`CancelIoEx` on Windows) and drop it from dispatch. Stage 2: destroy it when the last pending completion has arrived, the aborted ones included. |
| `IoOp` (buffer and `OVERLAPPED`) | The pending operation | Only in its own completion handler. A `Connection` never frees the storage of an operation the kernel still owns. `native/media-store/src/media.cpp:235-245` shows the wait on one such operation. |
| `Session` and its `shared_ptr<const GrantSet>` | `Connection` | With the connection. The grant set is shared because a request that runs keeps the set it started with after a manifest swap. |
| Request job | The scheduler, then one backend queue, by value | After its reply is posted |
| Socket and pipe handles | RAII `Endpoint`, created at the call site (rule 6) | Destructor |
| `WriterLock` | One `shared_ptr`, acquired in start step 1 and passed to the migration and the backends (6.2) | Last, after every SQLite handle is closed and every worker has ended (`datastore.h:55-57`, 6.3) |

Handoffs: IO to backend through the scheduler. Backend to IO through a
mutex-guarded reply queue plus a wake-up (pipe on POSIX, completion port post
on Windows). `ChangeBus` to IO through a `Receiver` that posts to the same
queue (`change_bus.h:36-39`). A reply carries a connection id and a `writeSeq`,
never a pointer. The IO thread looks the id up and drops the reply when the
connection is gone (rule 12). No global mutable state.

### 11.2 Client library

| Class | Affinity |
|---|---|
| `daemon::Client` | Thread-safe. One mutex guards the pending map, the outbound queue, the credit counters and the subscription table. Held by `shared_ptr` because the service facades and the graph runner share one connection, as they share one `ServerSession` in remote mode (`app_host.h:83-86`). |
| IO thread | Owned by `Client`. Reads frames, completes `Completion<T>`, posts events. |
| `DaemonDocuments`, `DaemonRows`, `DaemonSecrets` | Thread-safe, stateless beyond the `Client`, the watcher table and the remembered cursors (4.6). |

Results complete on the IO thread, and callers receive them through
`Op::then` on their own `Receiver`, as with every other backend. Events reach a
watcher only through its `Receiver`. Callbacks hold a `weak_ptr` to the client
state (rule 12), as `Datastore::writeCaller` does (`datastore.h:187-189`).

`Op::forward` can run its function inline on the completing thread
(`native/core/include/nodetool/core/result.h:298-305`), so a completion can
call back into the client. Three rules follow:

| Rule | Statement |
|---|---|
| No completion under the mutex | The client moves the completions it must finish out of the pending map while it holds the mutex, unlocks, then completes them. This holds for responses, for timeouts and for `shutdown`. |
| `shutdown` on another thread | It fails every pending `Op` with `Cancelled` by the rule above, closes the socket and joins the IO thread before the deadline. |
| `shutdown` on the IO thread | It requests the stop and returns without a join, as `ServerSession` does (`native/server-session/src/session.cpp:1373-1378`). The loop ends after the callback returns. The thread holds the client state by `shared_ptr`, so the state outlives the caller's reference. |

All targets pass ASan, UBSan and TSan (rule 15).

## 12. Integration plan

Layout:

| Path | Target | Content |
|---|---|---|
| `native/daemon/wire/` | `nodetool_daemon_wire` | Frame codec, message structs, error codes, endpoint and record paths. Depends on `nodetool_core` and `nlohmann_json`. |
| `native/daemon/client/` | `nodetool_daemon_client` | `Client`, discovery and start, the three service backends, `moduleCall`, `modelCall` |
| `native/daemon/server/` | `nodetool-daemon` | Listener per platform, dispatcher, scheduler, sessions and grants, schema check, backend table, lifecycle. Subcommands `serve`, `call`, `watch`, `status`, `stop`. |
| `native/daemon/tests/` | CTest | Below |

Test tool: `nodetool-daemon call --database <path>` reads one request header
per line on stdin, with an optional `@file` payload, and prints response
headers. `watch` prints events. Both start the daemon on demand and connect as
a trusted client. Every test below runs headless through the client library,
this CLI or an editor's own executable.

Files that no step may change: `native/documents/include/`, `native/rows/include/`,
`native/settings/include/`, `native/secrets/include/`, `native/media-store/`,
`native/server-session/`, `native/net/`, every QML file, and app code that
calls `AppHost` accessors, such as `AutosaveController`.

Steps ship in the order of the table. S7 ships before S6, because the app's
graph runner must reach its models through the daemon before daemon mode is
the default (section 10).

**S1 delivers this: two independently launched real editors, the timeline and
the document editor, write one folder through their normal entry points.**
`tst_daemon_two_editors` is the acceptance test:

1. Build a database with the migrator and seed it: two projects, each with a
   workspace row that names a folder outside the data folder, one document in
   each project, and the project files on disk.
2. Start `nodetool-timeline` and `nodetool-document-editor-preview` as two
   processes on that data folder, with `NODETOOL_DAEMON=1` and no module or
   daemon path override. Each goes through its own `main` and its factory
   (section 3).
3. Assert that one `nodetool-daemon` runs and that neither editor holds
   `writer.lock`.
4. Both editors load the same document, so both hold the same base revision.
5. Editor A saves. Assert one commit: a new revision in the row and one
   `document_mutations` row.
6. Editor B saves from the same base. Assert `conflict` with A's
   `currentUpdatedAt`, and no second commit.
7. Assert that B received one `updated` event for that document with A's
   editing instance as `writerInstance` and A's revision.
8. Each editor saves the document of its own project. Compare the bytes of
   both project files on disk with the expected serialization.

How the test triggers a load and a save inside each editor is unverified. S1
names the existing headless command path of each editor or adds one. Which
document kind both editors save is unverified. If none exists, steps 4 to 7
use two processes of one editor, and step 8 still uses both editors.

| Step | Ships | Files that change | Tests |
|---|---|---|---|
| S1. Two editors, one folder (macOS, Linux) | Wire version 1. Daemon on the lane backend with `documents.core.v1`, `documents.versions.v1`, `rows.read.v1`, `settings.v1`, `changes.v1`. Trusted sessions only. Lifecycle of section 6 without `retire`. Schema check under the held lock (D10). Write scheduler (D12). Project folders from workspace rows (D13). Managed database exclusion (section 10). Both editor factories and the document editor's entry point (section 3). The daemon and the module bytecode in the macOS package. Opt in with `NODETOOL_DAEMON=1`. | New: `native/daemon/**`, a generator script for the migration list header. Changed: `native/app-host/src/app_host.cpp` (`openLocal` branch, resolver reads `rows()` only, F5), `native/app-host/include/nodetool/app_host/app_host.h` (`LocalOwner`), `native/app-host/CMakeLists.txt`, `native/app-host/tests/tst_app_host.cpp`, `native/datastore/include/nodetool/datastore/datastore.h` and `native/datastore/src/datastore.cpp` (lock overloads, lane call that keeps the error code and data, `folders: rows`, replay event at `:324`), `native/datastore/CMakeLists.txt` (module generation leaves the `BUILD_TESTING` block at `:42`), `native/graph-runner/guest/modules/documents/entry.mjs`, the graph runner's SQLite shim (its file is unverified), `native/timeline/src/app/startup/LocalDatastoreStartup.{h,cpp}`, `native/timeline/src/main.cpp`, `native/document-editor/src/host/DocumentEditorHost.{h,cpp}`, `native/document-editor/preview/main.cpp`, `native/document-editor/CMakeLists.txt`, `native/timeline/scripts/package-macos.sh`, `native/timeline/scripts/check-package-macos.sh`, `.github/workflows/native-timeline-release.yml`, `scripts/test-affected-native.mjs`, `.github/workflows/native-timeline.yml`, `native/AGENTS.md`. | `tst_daemon_two_editors`: above. `tst_daemon_wire`: frame round trip, every bound at its limit and one past it in both directions, `headerLen` above `frameLen - 8`, a prefix delivered one byte at a time, two frames in one read, EOF inside a frame. `tst_daemon_loopback`: every S1 method, and the tool rules through `settings::module`. `tst_daemon_refusals`: schema downgrade, unknown-field paths and a host-configured setting, each through the public facade. `tst_daemon_order`: writes of mixed priority to one document keep their order, and a second subscribed client sees response before event on the writer's connection. `tst_daemon_feed`: a commit between load and watch arrives, a disconnect in the middle of a replay loses nothing, the baseline after an overflow, two windows of one process edit one document and each sees the other's event. `tst_daemon_backpressure`: one stalled reader with one active writer, a `cancel` at the credit limit, a timed-out id stays counted. `tst_daemon_lifecycle`: 8 clients start at once and one daemon runs. Concurrent starts on a fresh, a behind and an incompatible database. Idle exit. A start during the idle drain. A copy of folder A's live record in folder B. Two database filenames in one folder. A Node-held lock with and without a record. `tst_daemon_crash`: kill the daemon before COMMIT and after it, then retry with the same `mutationId`. A lost reply with client B's write between A's two deliveries, for a save and for a setting. A crash after COMMIT whose client never returns leaves the state 6.4 names, and a replay repairs it. `tst_daemon_client`: a callback that calls the client, `shutdown` from an IO-thread callback, deadlines, the last client leaves during a write, all under the rule 15 sanitizers. `tst_app_host`: `localOpenServesAllServices` (`:75`) and `writerLockContentionFailsFast` (`:106`) split by mode. In process they keep their assertions. In daemon mode `holdsWriterLock()` is false, the second open succeeds, both hosts reach one daemon instance, and the lock is free after the idle exit. Installed-app smoke test: two processes of the packaged macOS app share one folder with no development path set. |
| S2. Windows pipe | `listener_win.cpp`, client pipe transport with the owner check, both detached start paths, the two-stage connection close, the record rules of 6.1, the daemon and modules in the Windows package | `native/daemon/**`, `native/timeline/scripts/package-windows.sh` (it copies only the timeline executable today, `:6`), `.github/workflows/native-timeline-release.yml` | `tst_daemon_pipe_win`: the DACL holds one SID. A second first-instance create fails. A remote-client open is rejected. The client refuses a pipe whose owner is another SID. This case needs a second local account on the CI runner, which is unverified. `ERROR_PIPE_BUSY` waits and connects. A reader that holds the old record open does not block its replacement. The launcher exits while a second client is attached and the daemon stays, from a parent in a kill-on-close job. A disconnect during a 64 MiB transfer frees nothing early, under ASan. Every S1 suite on Windows CI, and the installed-app smoke test on the Windows package. |
| S3. Secrets | `secrets.v1` on `nodetool_secrets` (D9): the first table of the C++ store, Fernet and AES-256-GCM in `native/secrets`, the master key load and first-use creation. `daemon::openSecrets`. | `native/daemon/**`, `native/secrets/src/**` (new crypto files), `native/account/src/keychain_mac.cpp` (lookup without access group), `native/app-host/src/app_host.cpp` (secrets branch) | Parity with `packages/security-core`: C++ decrypts Node's Fernet and AES-256-GCM values, and Node decrypts C++ Fernet values. A row that `Secret.upsert` wrote is read by the daemon. A row the daemon wrote is read by `Secret.getDecryptedValue`. A first launch with no key creates and stores one, and a restart reads the same rows. A store that refuses the key fails `secrets.set` and writes no row. Two daemons on two folders at first use end with one key. A signed macOS build reads the master key Node stored. A value set by one client is read by another. No value appears in the log. `tst_daemon_order` again with both backends. |
| S4. Manifest grants | `mini` sessions, grant set, `scope` in the operations, `session.updateManifest` | `native/daemon/**`, `app_host.h` (`appManifest`), `packages/document-services/src/reads/*.ts` and `packages/document-services/src/module.ts` (`scope` input), the guest module entries under `native/graph-runner/guest/modules/` | `tst_daemon_grants`: one case per row of 5.1, allowed and denied. Project scope on get, on a list page that would otherwise fill with rows of another project, on a move in both directions, and on events. `rows.get` of a timeline is denied without `documents.read`. A manifest swap and a project change each remove queued events, revoke a subscription and deny a queued request. A hash mismatch. The audit asserts that every method in the catalogue has a grant rule and a scope rule, and that it inspected more than zero methods. |
| S5. C++ store and the gap operations | `documents.lifecycle.v1`, `assets.write.v1`, `projects.write.v1` in C++. `AppHost::call(method, json)` and `AppHost::supports(method)`, which route to the `Datastore` in process and to the wire in daemon mode. | `native/daemon/**`, `app_host.{h,cpp}`, `TimelineListController.cpp:299-313`, `:595`, `:672-674` (use `AppHost::call` and `supports`), `EntityLibrary.cpp` (local branch replaces the refusal at `:415`) | Oracle runs for `assets.updateMetadata`, `projects.assignDocument` and `assets.import` against a Node server on a copy of the folder. Metadata compare under two racing clients: one wins and one gets `conflict`. Import into a project folder on another volume. An import whose target name exists gets `in_use`. The daemon dies between file publication and the row, and between the row and the journal delete, and the next start leaves one file with one row or neither. A repeated import returns the first row. An S5 client finds `projects.create` on a daemon with no `rows.write.v1`. |
| S7. Graph runner through the daemon | `rows.write.v1`, entity methods, `modelCall`, `models-daemon.mjs`, `__host.assets.localPath`, `--data-dir` on the standalone runner | `native/daemon/**`, `native/graph-runner/include/nodetool/graph_runner.h` (`HostOptions`), `native/graph-runner/guest/host/context.mjs`, new `models-daemon.mjs`, `native/graph-runner/src/main.cpp`, the app code that builds `HostOptions` | The guest model tests against a daemon fixture, embedded and standalone. A workflow run that saves a timeline gets `conflict` on a stale base. A run under a mini session is denied a kind outside its grants. `--models-db` on a served database is refused. An asset node reads bytes through the media service. |
| S6. Daemon by default | `Auto` means daemon. The `retire` frame and the upgrade handoff (6.5). Shared data folder (Q2). | `app_host.cpp` (default), `native/timeline/src/app/startup/LocalDatastoreStartup.cpp:69`, `native/daemon/**` | Version skew: an old client with a new daemon, and the reverse. `retire` before `hello` from a client with no common protocol version. Retire with a save in flight. A third client starts no daemon during the 5 s wait. `tst_daemon_two_editors` with no environment variable set. |
| S8. Port reads, settings and saves | The C++ store serves `rows.*`, `settings.*`, then `documents.save` per kind | `native/daemon/**` | The oracle of 9.3 per method and per kind. The 5 MB timeline save against the targets of `architecture-review.md`, track F. |
| S9. No JavaScript in the daemon | Remove the lane backend. Add `nodetool-migrate` with the lock handoff of section 8, and add it to both packages. | `native/daemon/**`, the packaging scripts. `native/datastore` stays for the migrator and for in-process tests. | The daemon binary links no QuickJS symbol, checked with `nm` in CI. A fresh folder is migrated by the helper while the daemon holds the lock. The installed-app smoke test on a fresh folder. |
| S10. Remove the old paths | Port the project-folder transfer to daemon methods (7.6). Then delete `openModelRepository`, the timeline's in-process local mode default, `LocalOwner::InProcess` outside tests, and the timeline's bundled Node server (`BundledServer`, `scripts/stage-server.sh` packaging). | `native/graph-runner/guest/host/models.mjs`, `models-documents.mjs`, `app_host.cpp`, `native/timeline/src/server/BundledServer.{h,cpp}` and its callers, `native/timeline/src/server/projectfolder/ProjectFolderState.cpp`, `native/timeline/scripts/package-*-with-server.sh`, `.github/workflows/native-timeline-release.yml` (`:129`, `:162` call the `with-server` scripts) | Existing suites. A project-folder transfer with no Node process. The release archive contains no Node server, asserted on the unpacked package. The installed-app smoke test. |

## 13. Decisions after review

| Question | Decision |
|---|---|
| Q1. QuickJS inside the daemon from S1 until S9 | Accepted. The lane backend runs the TypeScript save rules in one process, the daemon. No JavaScript runs in the apps or travels on the wire. S9 stays the target. |
| Q2. The shared folder | Node's default data folder. Studio, Electron and native apps see the same data. `writer.lock` lets the Node server or the daemon own the folder, one at a time (D2). |
| Q3. Keychain items written by the timeline | The daemon reads the master key. A signed build with the `ai.nodetool.native` access group confirms it before S3. |
| Q4. Secret names after a restart | Resolved by D9. The names come from `nodetool_secrets`. |
| Q5. The bundled Node server | The timeline's bundled Node server is removed (S10). The daemon replaces it as the owner of local data. |

Open:

| Question | Options |
|---|---|
| Q6. Repair after a crash between COMMIT and phase 3 when the client never returns (6.4) | Keep the server's behaviour, which this design does. Or let the daemon run phase 3 again at start for the `document_mutations` rows recorded since the previous start. The second option needs one new write procedure and no schema change, and it makes the daemon differ from the Node server. |

## 14. Review dispositions

The external review of this design has findings F1 to F23. Its codes are not
the F codes of section 2.2.

| Review finding | Decision | Where |
|---|---|---|
| F1. Lock ownership from schema check to service start | Fixed | 6.2, 8, 11.1, S1 |
| F2. Discovery attaches to the wrong database | Fixed | 4.1, 4.3, 6.1, 6.2, D2 |
| F3. Opt-in and tests miss the editor entry points | Fixed | 2.2 (F8, F9), 3, S1 |
| F4. A save can leave the project file unchanged | Fixed | 2.2 (F10), D13, S1 acceptance test |
| F5. Reconnect can undo a newer write | Fixed | 4.10, `tst_daemon_crash` |
| F6. Start on demand can time out, and upgrade has no handoff | Fixed | D2, 6.2, 6.5 |
| F7. Cursor gap at first watch and in replay | Fixed | 4.6, 11.2 |
| F8. Response and write ordering | Fixed | D12, 11.1 |
| F9. One writer identity per process | Fixed | 4.6, 7.1 |
| F10. Back-pressure blocks cancel, replies unbounded | Fixed | 4.7 |
| F11. Settings and error contracts do not round-trip | Fixed | 4.5, 7.3 |
| F12. Project grants need more than the dispatcher | Fixed | 5.1, 5.4, 5.5, S4 |
| F13. Secret store incompatible with Node | Fixed | D9, S3 |
| F14. Windows client does not verify the server | Fixed | 4.1, 6.1, S2 |
| F15. Windows process and I/O lifetimes | Fixed | 6.2, 11.1, S2 |
| F16. Client shutdown re-entry and self-join, daemon drain | Fixed | 6.3, 11.2 |
| F17. A later save does not repair a crash after commit | Fixed by a narrower guarantee. Q6 holds the alternative. | 6.4 |
| F18. Graph runner stays a second owner | Fixed | 10, step order S7 before S6 |
| F19. Parity gate cannot prove the cutover | Fixed | 7.1, 9.3 |
| F20. File handoff has no recoverable boundary | Fixed | 4.8, 7.5, S5 |
| F21. Packaging and server removal lack an installed-app test | Fixed | 7.6, S1, S2, S9, S10 |
| F22. Two outcomes for an oversized payload | Fixed | 4.2 |
| F23. Capability advertisement for project creation | Fixed | 4.3, S5 |
