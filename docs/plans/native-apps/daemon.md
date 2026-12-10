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
checked says "unverified". Section 14 maps the findings of two external reviews,
which have their own F and G codes, to the sections that resolve them.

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
| Write module | Procedures `migrate`, `save`, `load`, `settings.list`, `settings.update`, `settings.toolRules`, `settings.setToolRule`. `save` calls the same `documents.procedures.save` as the server. The in-process backends run three reads on this lane: `load` (`native/documents/src/local.cpp:366`), `settings.list` and `settings.toolRules` (`native/app-host/src/app_host.cpp:882`). | `native/graph-runner/guest/modules/documents/manifest.json`, `native/graph-runner/guest/modules/documents/entry.mjs:64-92` |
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
| `TimelineHost` | Wraps `AppHost`. Adds the remote change client and the local autosave folder name. | `native/timeline/src/server/TimelineHost.h:64`, `:73-127`, `native/timeline/src/server/TimelineHost.cpp:54-67` |
| Graph runner guest | `openModelRepository` opens its own SQLite handle from `--models-db`, runs its own DDL, takes no lock and applies none of the server save rules. It exposes 57 model methods. | `native/graph-runner/guest/host/models.mjs:23-36`, `:69-107`, `native/graph-runner/guest/host/models-documents.mjs:1-4`, `:225-244` |
| Save rules | One TypeScript function for the server and the write lane. | `packages/document-services/src/save.ts:113-198`, `packages/document-services/src/save-rules.ts:73-129` |
| Save contract table | `DOCUMENT_SAVE_CONTRACT` runs against any `ContractHost`. | `packages/document-services/src/contract.ts:52`, `:419` |
| Node server | Takes `writer.lock` as `nodetool-server` before it opens SQLite. Writes `server.instance.json` under `server.instance.lock`. | `packages/websocket/src/server.ts:1498-1535`, `packages/websocket/src/lib/server-instance.ts:149-158`, `:495` |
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
| `native/app-host/src/app_host.cpp:698` | The default `resolveAsset` asks the store for `hasReadProcedure("assets.get")`. It already reads through `rows()` when `datastore()` is null, so daemon mode needs no change here. |

**F6. Entity writes exist only against a server.** `EntityLibrary` refuses
without one (`native/timeline/src/entities/EntityLibrary.cpp:415`). It needs
`assets.update` with `expected_metadata` (`:444-482`), `projects.assignDocument`
(`:488-490`) and an upload (`:534`, `:562`). No local procedure covers them.

**F7. Local apps do not share a data folder today.** The timeline's local mode
uses `AppLocalDataLocation` (`native/timeline/src/app/startup/LocalDatastoreStartup.cpp:69`).
The account helper uses `NodeTool/native` under the generic data location
(`native/account-helper/README.md`, "Shared data directory"). Node uses
`~/.local/share/nodetool` or `%APPDATA%\nodetool` (`packages/config/src/paths.ts:54-71`).
See Q2.

**F8. The document editor has no entry point that opens a database.** Its only
executable is `nodetool-document-editor-preview`. It is a GUI program that
opens Markdown files (`native/document-editor/preview/main.cpp:92-112`), it
does not link `nodetool_document_editor_host`, and CMake defines it only when
`native/document-editor` is the top-level project
(`native/document-editor/CMakeLists.txt:196-219`). `openLocalDocumentServices`
has callers only in tests. It opens its own `Datastore` when none is supplied
(`native/document-editor/src/host/DocumentEditorHost.cpp:220-240`), so it takes
`writer.lock` beside any other app. The host builds a valid save body only for
the `script` kind (`DocumentEditorHost.cpp:1050-1080`).

**F9. `NODETOOL_DAEMON` alone selects nothing in the timeline.** Local startup
needs `NODETOOL_LOCAL_DATASTORE`, `--local-datastore`, `--data-dir` or
`--local-db` (`LocalDatastoreStartup.cpp:25-52`). A failed local open prints
the message and exits 1 (`native/timeline/src/main.cpp:787-793`). No app code
handles `Errc::ServerOwnsFolder`. The headless `--save` mode runs before local
startup and needs `--server URL --timeline ID`
(`native/timeline/src/main.cpp:715-723`, `native/timeline/src/server/SaveCli.cpp:79-83`).

**F10. The write lane authorizes project folders once, at start, in two
places.** The guest captures `grants.folders` when the module loads and refuses
a project folder outside them
(`native/graph-runner/guest/modules/documents/entry.mjs:30-31`, `:43`). The
C++ host copies the same list into `HostOptions::writeRoots` at load
(`native/graph-runner/src/module_runtime.cpp:285-291`), and the `files` and
`folders` capabilities build their root set from it once
(`native/graph-runner/src/host/files.cpp:970-975`, `native/graph-runner/src/host/folders.cpp:101-104`).
Every later operation outside those roots fails with `EACCES`
(`native/graph-runner/src/host/paths.cpp:352-393`). `AppHost` passes
`LocalOptions.projectFolders`, or the data folder when the list is empty
(`native/app-host/src/app_host.cpp:547-550`). The file write runs after COMMIT
and its failure is caught (`packages/document-services/src/save.ts:321-338`),
so a save can succeed while the project file stays unchanged. D13 replaces the
fixed list.

**F11. A save answers before its work ends.** The write module sets
`answerAtCommit` (`entry.mjs:134`). The guest then ends the call at COMMIT and
runs phase 3 afterwards: the project file, the reference set and both prune
passes (`packages/service-module/src/guest.ts:124-134`, `save.ts:321-378`). It
signals `settled` when that work is done. The lane completes the job at the end
of the call (`native/datastore/src/datastore.cpp:521-530`), while
`ModuleRuntime::pump` still runs (`module_runtime.cpp:410-439`). A phase 3
failure reaches only stderr (`entry.mjs:142-144`, `module_runtime.cpp:300-305`).
D12 waits for `settled`.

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
| `settings()` | `settings::module(writeCaller())` (`:882`) | `settings::module(client->moduleCall())`. `ModuleCall` is already the seam (`settings.h:38`, `:46`). 7.3 defines the frames so that `moduleCall()` passes bytes through in both directions. |
| `secrets()` | `LazyKeychainSecrets` (`:895`) | `daemon::openSecrets(client, knownSecretNames, checker)`. The names are the list `openLocal` builds today (`:888`), so `list()` still shows a provider key that has no row. |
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

Two editor factories and two headless entry points sit above `openLocal` and
change in S1 (F8, F9):

| Entry | Change |
|---|---|
| `nt::app::takeLocalDatastoreArgs` and `openLocalDatastoreHost` (`LocalDatastoreStartup.cpp:23-90`) | `NODETOOL_DAEMON=1` sets `enabled`. `--local-db` and `--data-dir` reach the client as the database path (4.1). `LocalDatastoreOpenResult` carries the `Error` (code and subject), not only text. |
| `native/timeline/src/main.cpp:787-793` | On `ServerOwnsFolder` with a base URL, the app opens remote mode against that URL with `RemoteOptions.expectedInstance` set to the lock holder's `instanceId` (`app_host.h:77`, D2). Every other error prints the code and the message and exits 1. |
| `nodetool-timeline --save` (`main.cpp:715-723`, `SaveCli.cpp`) | The mode is registered for the stage after `takeLocalDatastoreArgs`. With a local configuration and `--timeline ID` it loads and saves through `openLocalDatastoreHost` and `documents()`. Its options stay: `--wait-before-save FILE` holds the process between load and save, and `--save-report FILE` writes the result or the error code as JSON. How much of the edit path depends on `serverSaveTarget()` is unverified beyond `SaveCli.cpp:79-83`. |
| `openLocalDocumentServices` (`DocumentEditorHost.cpp:220-240`) | `LocalDocumentHostOptions` gains `owner`. In daemon mode the factory builds `documents`, `rows` and `settings` from `daemon::Client` and opens no `Datastore`. `DocumentHostServices` gains a `versions` call that replaces the direct `callRead("versions.list")` (`:864`). |
| `nodetool-document-editor-preview` (`preview/main.cpp`, `CMakeLists.txt:196-219`) | The target is built in every configuration and links `nodetool_document_editor_host`. With `--data-dir <dir> --document script:<id>` it opens the document through `openLocalDocumentServices`. With `--save-markdown FILE` it runs headless under `QCoreApplication`: load, optional `--wait-before-save FILE`, one save through `DocumentSyncController`, `--save-report FILE`, exit. Only the `script` kind is accepted (F8). |

**D2. The daemon and a local Node server exclude each other through
`writer.lock`, with no second lock.** Both take the same lock before they open
SQLite (`server.ts:1498-1535`). The loser reads the holder record from the lock
file and reports it through the launch result (6.2).

The lock file is the one source for this decision. Today it holds `pid`,
`acquiredAtMs`, `instanceId` and `appName` (`writer_lock.cpp:37-52`), and a
loser gets only a prose message (`writer_lock.cpp:288-290`, `:325-328`). S1
changes both:

| Change | Rule |
|---|---|
| Holder record | The daemon adds `database`, the file name of the database it serves, and `draining`, which it sets at step 1 of its exit (6.3). Both fields are additive. That the Node reader ignores unknown fields is unverified (`packages/config/src/writer-lock.ts:177`). |
| Holder API | `WriterLock::acquire` gains an overload that returns the holder as a struct, `LockHolder{pid, instanceId, appName, database, draining}`, when the lock is held. The existing overload keeps its message. |

| Holder | Launch result | Client result |
|---|---|---|
| `nodetool-daemon`, same database (4.1) | `lost_race` with `instanceId` and `draining` | Connect to it. Start again when it is gone (6.2). |
| `nodetool-daemon`, another `database` | `other_database` | `Errc::Busy`. `Error.subject` holds that database path. |
| `nodetool-server` with a record that matches | `server_owns` with `baseUrl` and `instanceId` | `Errc::ServerOwnsFolder`. `Error.subject` holds `baseUrl`. |
| `nodetool-server` with no matching record | `server_owns`, no `baseUrl` | `Errc::ServerOwnsFolder` with an empty subject and the text "A NodeTool server owns this folder and does not publish its address". Node publishes no record with auth enforced or without file storage (`server-instance.ts:253-261`). |
| Any other app | `busy` | `Errc::Busy` with the holder name, formatted by `formatWriterLockError` (`app_host.h:91`). |

A `server.instance.json` record matches only when its `instanceId` equals the
lock holder's `instanceId` and its `dbPath` is the requested database (4.1). A
record of a crashed server, or of a server on another database, fails that
test and is ignored. The Node server passes one `instanceId` to its lock
(`server.ts:1506`). That it publishes the same value in its record is
unverified (`server-instance.ts:289`), and `tst_daemon_lifecycle` checks it
against a real server. The app proves the server with the existing
`expectedInstance` check when it connects.

Node writes its record after its migration (`server.ts:1601-1620`), so the
daemon reads `server.instance.json` again for up to 2 s before it reports a
missing `baseUrl`. The lock file gets its holder text after the lock is taken
(`writer_lock.cpp:333` on POSIX, `:296` on Windows), so a loser that reads an
empty holder reads again for up to 250 ms.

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

`writer.lock` covers a folder, not a file, so one folder serves one database at
a time. The endpoint therefore names the folder, not the database path.
`canonicalDatabasePath` cannot be the key: it uses `weakly_canonical`
(`native/datastore/src/datastore.cpp:41-50`), which keeps the caller's
spelling for a file that does not exist yet. `nodetool.sqlite3` and
`Nodetool.sqlite3` in a fresh folder on a case-insensitive volume would give
two endpoints for one lock.

| Value | Rule |
|---|---|
| Folder identity | The client creates `<dbDir>` when it is missing, opens it and reads its file identity: `st_dev` and `st_ino` on POSIX, the volume serial number and the file index from `GetFileInformationByHandle` on Windows. |
| `<key>` | The first 16 hex characters of SHA-256 over the two numbers as decimal text with a newline between them. On Windows the user's SID string and a newline come first. |
| Same database | Two paths name one database when their folders have one identity and their file names are equal. The name compare folds case on Windows, folds case on macOS when `pathconf(_PC_CASE_SENSITIVE)` reports 0 for the folder, and is exact on Linux. `hello.database`, the lock record's `database` and `server.instance.json`'s `dbPath` all use this test. |

The client computes the endpoint from the folder of the database it wants. It
never takes an endpoint from a file, so a copied `daemon.json` cannot send it
to another daemon. `--local-db backup.sqlite` beside a served
`nodetool.sqlite3` reaches the same endpoint and gets `wrong_database`, which
the client reports as `other_database` (D2).

The input of `<key>` on POSIX is exactly the bytes `"<st_dev>\n<st_ino>"`:
the two numbers as decimal text with one newline between them and no newline
at the end (Q10).

A name compare that folds case folds Unicode case, not only ASCII, because
`Ä.sqlite3` and `ä.sqlite3` are one file on a case-insensitive volume. On
macOS the compare is `CFStringCompare` with `kCFCompareCaseInsensitive`. On
other platforms it folds the simple case of the Latin, Greek and Cyrillic
letters (Q9).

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

When one read holds valid frames and then a bad frame, the decoder returns
only the error. The valid frames of that read are not handled, and the
connection closes (Q12).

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

A `goodbye` that carries an error has flat fields:
`{reason?, code?, message?, retryable?, data?}`. It has no nested `error`
object (Q8). `welcome.schemaVersion`, a `revision`, a revision's
`schemaVersion` and an event's `projectId` may be `null` (Q11).

`hello` header:

| Field | Type | Meaning |
|---|---|---|
| `protocol` | `{min, max}` | Wire versions the client speaks. Version 1 is this page. |
| `client` | `{name, version, pid, daemonVersion}` | Diagnostics. `daemonVersion` is the daemon binary this client ships (6.5). |
| `database` | string | The database path the client wants. The daemon answers `goodbye {code: "wrong_database"}` when it serves another one by the test of 4.1. |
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
| `documents.versions.v2` | `documents.version`, `documents.createVersion`, `documents.renameVersion`, `documents.deleteVersion`, `documents.restoreVersion` | Q25, gap C4 |
| `rows.read.v1` | `rows.get`, `rows.getMany`, `rows.list`, `rows.loadDocument` | S1 |
| `rows.generic.v1` | `rows.put`, `rows.patch`, filtered and ordered `rows.list`, and transactional `rows.batch` for descriptor-backed kinds | Planned at [sidecar T2](sidecar.md#42-generic-row-operations-in-the-daemon-gap-c14) |
| `settings.v1` | `settings.*` | S1 |
| `changes.v1` | `changes.subscribe`, `changes.unsubscribe`, events | S1 |
| `secrets.v1` | `secrets.*` | S3 |
| `documents.lifecycle.v1` | `documents.create`, `documents.remove`, `documents.rename`, `projects.assignDocument` | S5 |
| `projects.write.v1` | `projects.create`, `projects.update`, `projects.remove` | S5 |
| `assets.write.v1` | `assets.stage`, `assets.import`, `assets.updateMetadata`, `assets.replaceBytes` | S5 |
| `assets.text.v1` | `assets.writeText` and the six version methods of 7.8 | Q25 |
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
| `unavailable` | `Offline` | no | | The OS store gave no answer for the master key, or refused a first key (D9, Q7). No second key is created. |
| `internal` | `Internal` | no | | Anything else. |

The lane backend must keep the service's error. Two layers drop it today, and
S1 changes both.

| Layer | Today | S1 |
|---|---|---|
| Write lane | Maps the guest's code string to an `Errc` and drops `data` except `currentUpdatedAt` (`datastore.cpp:67-76`, `:534-545`). | `WriteLane::callSettled` (D12) returns the guest's `code`, `apiCode`, `message` and `data` unchanged. |
| Service modules | `errorOf` emits no `data` for these refusals (`packages/document-services/src/module.ts:354-364`, `packages/document-services/src/settings-module.ts:206-209`). | `DocumentSaveRefusal` (`save-rules.ts:27`) gains an optional `data` object. The downgrade refusal sets `{stored, sent}` (`save-rules.ts:102-108`), the attach refusal sets `{refs}` (`refs.ts:718-722`), and `SettingsRefusal` sets `{key}`. Both `errorOf` functions copy `data`. The Node router ignores the field. |

The daemon maps the guest's pair to a wire code:

| Guest `code` | Guest `apiCode` | Wire code |
|---|---|---|
| `Conflict` | `SCHEMA_DOWNGRADE` | `schema_downgrade` |
| `Conflict` | any other | `conflict` |
| `Unauthorized` | `FILE_NOT_READABLE` | `attach_denied` |
| `Unauthorized` | none, from a `settings.*` procedure | `unauthorized` |
| `Invalid`, `NotFound`, `Cancelled`, `Unsupported` | any | `validation`, `not_found`, `cancelled`, `unsupported` |
| Anything else | any | `internal` |

`apiCode` is the router's code that the write module adds (`entry.mjs:126`).
The guest code for the unknown-field refusal is unverified.
`tst_daemon_refusals` asserts each row through the public facade.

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
| `prev` does not match | The client replaces the subscription (table below). |
| Quiet subscription | The daemon sends a mark when the head is 1024 or more ahead of the last frame it sent. The cursor then stays inside the ring. |
| Outbound queue above `limits.eventQueue` | The daemon drops this subscription's queued events and sends one frame with `change: "resync"`, an empty `id` and `seq` set to the head at that moment. That `seq` is the new baseline. The receiver ignores `prev` on this frame. |
| Grants or session project change | 5.5. |

A watch that starts after a load must not lose the commits between the two.
`Documents::watch` takes `(kind, id)` and `Rows::watch` takes only `kind`
(`documents.h:147-148`, `rows.h:86-87`). Neither takes a cursor, and the
headers may not change (section 12). Several watchers of one process share one
daemon subscription (7.7). The client library closes the gap itself:

| Step | Rule |
|---|---|
| Read | Every `documents.load` and `rows.*` response carries `cursor`. The daemon reads the head before it dispatches the read, so the cursor is never ahead of the data. |
| Remember | The client keeps one cursor for each `(kind, id)`, and one for each `(kind, "")` from `rows.list`, 256 entries. A second load of the same key keeps the smaller `seq`, so the entry is never ahead of a caller that has not started its watch yet. A new epoch replaces the entry. |
| First watcher of a filter | The subscribe request sends the remembered cursor as `since` and removes the entry. A replayed event can repeat a change the load already holds. A watcher compares `revision.updatedAt`, as it does today. |
| Later watcher of a filter | No request is sent. The client compares the remembered cursor with the subscription's applied cursor. When the two are equal the watcher attaches with no event. When the remembered cursor is behind, or no cursor is remembered, the client delivers one `Resync` to that watcher only, and the watcher reloads. The entry is removed. |
| No remembered cursor | The client delivers one `Resync` to the new watcher after the subscribe response. |
| `prev` does not match | Under the client mutex, the client drops the subscription id from its table, sends `changes.unsubscribe` for it and subscribes again with the applied cursor. Frames that still arrive for the old id match no entry and are dropped. |

Writer identity has two levels:

| Field | Source | Use |
|---|---|---|
| `hello.instance` | One per connection | `Documents::instanceId()`. Default writer of every write. |
| `documents.save` param `editingInstance` | `SaveRequest.editingInstance` (`documents.h:138-154`) | One per editor window. The document editor creates one for each controller (`native/document-editor/src/model/DocumentSyncController.cpp:11`) and sends it (`DocumentEditorHost.cpp:1241`). |

The daemon passes `editingInstance` to the save unchanged, so the revision rule
of `save-rules.ts:117-129` still sees two windows as two writers. The event's
`writerInstance` is that value. Window B does not suppress window A's event,
because the editor compares against its own controller's id
(`DocumentEditorHost.cpp:1170-1177`). The stamp rule is one expression:
`editingInstance` when the write has one, otherwise `hello.instance`. The
daemon never replaces an `editingInstance`. That includes settings
writes, which the lane stamps with the datastore's instance today
(`datastore.cpp:292-309`). The daemon sends an event only when the session may
read the resource (5.1).

### 4.7 Cancellation, timeouts and back-pressure

`welcome.limits`:

| Field | Default | Meaning |
|---|---|---|
| `maxPayloadBytes` | 64 MiB | Largest payload in either direction |
| `maxRequests` | 64 | Request ids one connection can have open |
| `maxInboundBytes` | 96 MiB | Sum of request payload bytes of the open ids. Never below `maxPayloadBytes`. The daemon refuses to start with a smaller value, and the client closes on a `welcome` that breaks the rule. |
| `maxOutboundBytes` | 96 MiB | Response and event bytes the daemon queues for one connection |
| `eventQueue` | 1024 | Events queued for one connection |

| Topic | Rule |
|---|---|
| Request credits | A request id is open from the request frame until its response arrives or the connection closes. A timed-out request keeps its id open. The client holds further requests in a priority queue. A request above the remaining byte credit waits until it fits. It always fits when no other id is open, because one payload is never above `maxInboundBytes`. |
| Control frames | The daemon never stops reading a connection. `cancel`, `goodbye` and `retire` cost no credit, so they always arrive. A client that exceeds its credits commits a transport violation. |
| Cancel | `cancel` header is `{id}`. A request still in the scheduler (D12) leaves it and answers `cancelled`. A request that already runs is not interrupted and answers its real outcome. This matches the `Documents` contract: a cancelled save can still commit (`documents.h:135-137`), and the lane never interrupts a started write (`datastore.cpp:551-554`). |
| Abandoned `Op` | The client sends `cancel` when the caller drops or stops the `Op`. |
| Timeouts | The client owns deadlines: 30 s by default, 60 s for `documents.save` and `assets.import`. On expiry it completes the `Op` with `Timeout` and sends `cancel`. The daemon sets no request deadline of its own. |
| Payload operations | An operation whose response carries a payload: every read, `documents.create`, and each write whose result in 7.5 or 7.6 is a payload. |
| Outbound bytes | The daemon starts a payload operation for a connection only while that connection's queued bytes are below `maxOutboundBytes`. A write of this class waits in the scheduler and keeps its place in its key's order. Other writes always start. |
| All clients | Above 512 MiB of queued bytes in total, the daemon starts a payload operation only for a connection with less than 1 MiB queued. It resumes the others below 384 MiB. The total can pass the cap by the operations that already run, at most one write and one read for each read thread. |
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
| Publish | `assets.import {handle, source?, ...}` first writes the staging file's identity (4.1), size, modification time and SHA-256 to the journal entry with the state `publishing`. Then it moves the staging file to its target name with an exclusive rename and fails when the name exists (`in_use`): `renameat2(RENAME_NOREPLACE)` on Linux, `renamex_np(RENAME_EXCL)` on macOS, `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` on Windows. The rename keeps the file identity and never gives the target a second link, so a reader that refuses `nlink > 1` (`packages/storage/src/safe-root.ts:184-186`) never sees one. The move is always inside one file system, so a project folder on another volume works. Then the journal state becomes `published`. |
| Publish without exclusive rename | A file system that refuses the call (`EINVAL`, `ENOTSUP`, `ENOSYS`) gets the fallback of `safe-root.ts:421-435`: create the target with `O_CREAT \| O_EXCL`, copy, sync, then remove the staging file. The journal says `copying` before the target exists, gets the target's identity after its creation, and marks the entry `copied` after the sync. Recovery of a `copying` entry with no identity removes the target only while it is empty. |
| Commit | The daemon writes the asset row with the staged `assetId`, then deletes the journal entry. |
| Retry | An import whose `assetId` row exists returns that row with `replayed: true`. The caller can always identify its result by `handle`. |
| Crash before publish | At start the daemon deletes the staging file and the journal entry. A repeated import of that handle answers `not_found` (4.10). |
| Crash after publish, before commit | At start the daemon finds a `publishing` or `published` entry with no row. It removes the target only when the target's file identity equals the journal's. For a `copied` entry, where the identity differs, the size, the modification time and the SHA-256 must all equal the journal's. `isStagedCopy` compares size and modification time for the same purpose (`packages/asset-services/src/legacy-asset-move.ts:511-520`). A target that fails the test stays. Then the daemon deletes the entry and any staging file. |
| Crash after commit | The row exists. The daemon deletes the entry. |
| Sweep | A handle lives while its connection is open. The daemon removes the handles of a closed connection that reached no import, and every entry of an earlier daemon run after the recovery above. No rule deletes by age. |

Chunked streaming was rejected. It needs flow control, partial-upload state
and a second copy of every byte, and it gains nothing on one machine. Asset
reads do not use the daemon at all. The app's local `MediaStore` opens the
files (D1).

### 4.9 Concurrency and ordering

Requests can be pipelined. Responses can arrive in any order.

**D12. One write scheduler on the IO thread orders every job that reaches the
write lane or the C++ store's write connection.** The write lane alone cannot
give the guarantees below. It takes the next job by priority
(`datastore.cpp:617-622`), it publishes a change before it completes the
operation (`datastore.cpp:524-530`), and it completes a save before phase 3
runs (F11).

| Rule | Statement |
|---|---|
| Identity | Each accepted write gets a `writeSeq` and a conflict key: `(kind, id)` for a document, `setting`, `secret:<name>`, `asset:<id>`, `project:<id>`. |
| One at a time | The scheduler holds one token. It releases one job to one backend and takes the token back when that job has settled. The lane backend and the C++ store share the token, so two backends never write at once. The lane's own queue never holds more than one job. |
| Same key | A write waits for every earlier write with its key, whatever its priority. |
| Other keys | Priority first, then `writeSeq`. |
| Settings reads | `settings.list` and `settings.toolRules` take the token as jobs with the key `setting` and produce no event. The C++ settings store runs them on its read-write connection (7.3). `documents.load` and every other read run on the C++ read store and its read-only connections (Q25). The daemon opens no read lane. The golden fixtures of the native store check the reply envelope. |
| Stamp | The IO thread sets `writerInstance` on W's events (4.6). |

A lane write settled in this order while the daemon had the lane backend.
The daemon has no lane now: a C++ store runs steps 2 to 4 on its worker thread
and posts one outcome with the result, the events and the phase 3 reports to
the IO thread. `WriteLane::callSettled` stays in `nodetool_datastore` for
in-process callers:

| Step | Thread | What happens |
|---|---|---|
| 1 | IO | The scheduler refreshes the folder roots (D13) for a write that can touch a project file, then releases write W. |
| 2 | Lane worker | The guest commits and ends the call. `onEnd` stores the result or the error (4.5) and builds W's change events. It publishes nothing and completes nothing. |
| 3 | Lane worker | `ModuleRuntime::pump` keeps running phase 3 until the guest calls `settled`. Each phase 3 failure reaches the host as a record `{step, documentId, message}` through a new host function `__host.report`, which `afterCommitFailed` calls (`entry.mjs:142-144`). The service module also reports a rejected after-reply function there (`guest.ts:131`). |
| 4 | Lane worker | When `pump` returns, the lane completes the `Op` with `SettledWrite{end, events, reports, settled}`. `settled` is false when the work after the reply made no more progress (`module_runtime.cpp:432-436`). The lane then discards that runtime, as it does for a call that did not end (`datastore.cpp:556-559`). |
| 5 | IO | The IO thread stamps the events, queues W's response on the writer's connection, numbers the events and queues them, then takes the token back. |

The daemon answers a save after phase 3, not at COMMIT. The response therefore
waits for the project file write, and a client that has the response can read
the file. `callSettled` does not publish to the `ChangeBus`. The daemon
subscribes to no bus, so every event of a lane write reaches the IO thread
with its result, as the C++ store's events do. In-process mode keeps `call`,
`answerAtCommit` and the bus.

A phase 3 failure does not fail the save, as on the server. It is visible in
three places:

| Place | Content |
|---|---|
| The save response | `result.afterCommit`, a list of `{step, message}`. Empty for a clean save. The steps are `file`, `stored row`, `reference set`, `workflow saved`, `prune snapshots`, `prune mutations` (`save.ts:321-378`) and `unsettled`. |
| `daemon.status` | `afterCommitFailures`, a count for this run, and the last 16 records with kind, id, step, message and time. |
| `daemon.log` | One line for each record. |

`Documents::save` has no field for the list, and its header may not change.
`DaemonDocuments` logs it at warning level. A caller that needs it reads
`daemon.status`.

| Guarantee | Statement |
|---|---|
| Writes | One write at a time, in scheduler order. A write holds the token until its phase 3 has ended. |
| Per key | Two writes to the same key run in the order the daemon accepted them, across connections and priorities. |
| Read after write | A read sent after the client received a write's response sees that write, its project file and its reference set. A read pipelined before the response has no such guarantee. |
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
| In-flight `assets.import` | Sent again once, with the same handle. A row with the staged `assetId` answers with `replayed: true`. `not_found` for the handle means the first delivery did not publish (4.8). The client then completes the `Op` with `Offline` and the subject `not_applied`, and the caller imports again from its bytes or its `source`. |
| Every other in-flight write | Completes with `Offline` and the subject `outcome_unknown`. The client does not send it again. This covers `settings.update`, `settings.setToolRule`, `secrets.set`, `secrets.remove`, `documents.create`, `documents.remove`, `documents.rename`, `assets.updateMetadata`, `assets.replaceBytes` and every row write. `assets.replaceBytes` has no replay test, because its row exists before the call. A repeated `assets.updateMetadata` would answer `conflict` after its own first delivery, which `EntityLibrary` reports as a change by someone else (`EntityLibrary.cpp:444-494`). A repeat could replace a value another client wrote in between (`packages/document-services/src/settings-module.ts:153`, `packages/models/src/secret.ts:139`). The caller reads the value and decides. |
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
| `documents.read` | Document kinds | `documents.load`, `rows.loadDocument`, `documents.versions`, `documents.version`, every row read of that kind, and its events |
| `documents.write` | Document kinds | `documents.save`, `documents.create`, `documents.remove`, `documents.rename`, `documents.createVersion`, `documents.renameVersion`, `documents.deleteVersion`, `documents.restoreVersion`, `projects.assignDocument` for that kind |
| `rows.read` | Row kinds that are not document kinds | `rows.get`, `rows.getMany`, `rows.list` and events of that kind. On `asset`: also `assets.textVersions` and `assets.textVersion` |
| `rows.write` | `project`, `thread`, `message`, `workflow`, `entity` | The matching write methods |
| `assets.write` | `import`, `metadata`, `bytes` | `assets.stage` and `assets.import`, `assets.updateMetadata`, `assets.replaceBytes`. `bytes` also covers `assets.writeText` and every version write of 7.8 |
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

Each method of section 7 belongs to one of two classes:

| Class | Methods | Project rule |
|---|---|---|
| User-scoped | `settings.*`, `secrets.*`, `session.*`, `daemon.status`, `changes.unsubscribe` | None. The verb, key and name grants of 5.1 are the whole check. A session with `"projects": "session"` uses them. |
| Project-scoped | Every other method | The table above. |

A `message` row has no project column
(`packages/document-services/src/reads/messages.ts:12-45`). Its project is the
project of its thread, so the operation joins through the thread for a get, a
list and an event.

A project-scoped operation that does not take `scope` yet answers
`grant_denied` to a session whose `projects` is not `"*"`. Trusted sessions are
not affected. The S4 audit lists every method with its class and fails on a
project-scoped one with no scope rule. Which read and write procedures need
the new input is unverified beyond the two cited above.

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
| `<dbDir>/writer.lock` | Lock holder | The one OS lock, and the holder record that every start decision reads (D2). The daemon takes it with `appName` `nodetool-daemon` (`writer_lock.h:33-34`). `<dbDir>` is the folder of the database. |
| `<dbDir>/daemon.json` | Daemon | Diagnostics only. No client or daemon decides anything from it (4.1). |
| Staging folders and journals | Daemon | Upload handoff (4.8). |
| `<dbDir>/logs/daemon.log` | Daemon | Rotated at 10 MiB, two files kept. |
| Socket or pipe | Daemon | 4.1. |

`writer.lock` and `daemon.json` are in `<dbDir>`, the folder that holds the
database file. Each caller passes that folder to `WriterLock::acquire` (Q13).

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

1. Create the database folder when it is missing and compute the endpoint
   from its identity (4.1).
2. Connect and send `hello`. Check `welcome.database` and `welcome.dataDir`.
   On success, stop.
3. Otherwise start the daemon binary, detached, with a status channel:
   `nodetool-daemon serve --database <path> --status <channel>`. The
   binary is `NODETOOL_DAEMON_PATH`, or the file beside the app executable, or
   `Contents/Helpers/` in a macOS bundle.
4. Read one launch result from the status channel.
5. Act on the result (table below). The whole procedure ends after
   `startTimeoutMs` (10 s) or five launches, whichever comes first. A
   `lost_race` against a draining holder counts toward neither limit.

The daemon loads no module bytecode and looks for none. It has no
`--module-dir` flag and reads no `NODETOOL_MODULE_DIR`. The one file it finds
relative to its own executable is the `nodetool-migrate` helper (8).
`documents.bin` and `reads.bin` belong to the in-process store of
`AppHost::openLocal`, which finds them with `discoverModuleDir`
(`app_host.cpp`).

The exit status of a detached daemon does not reach the launcher after a
double fork, so the result travels on the status channel: one JSON line, then
the daemon closes the channel. On POSIX the channel is an inherited pipe
descriptor. On Windows it is a named pipe the client creates with a random
128-bit name, because the second launch path below inherits no handle.

| Launch result | Fields | Client action |
|---|---|---|
| `serving` | `instanceId` | Step 2. |
| `lost_race` | Holder `instanceId`, `draining` | Step 2, every 25 ms growing to 200 ms, for 2 s. If no connect succeeds, step 3. |
| `lost_race` with `draining: true` | Same | The holder runs its exit (6.3) and still holds the lock. The client starts no daemon. It reads the holder record every 200 ms until the lock is free or the `instanceId` changes, for at most 75 s, which covers the 60 s write wait of 6.3. Then step 3. |
| `other_database`, `server_owns`, `busy` | D2 | Report (D2). |
| `schema_too_new`, `migration_failed` | 8 | Report (8). |
| Channel closed with no line | | The daemon died. Step 3. |

Daemon:

1. Acquire `writer.lock` in the database folder with the holder record of D2,
   `database` included. A held lock ends the process with a result of D2,
   decided from the holder record alone.
2. Keep that one lock object until step 9 of the exit (6.3). No later step
   acquires or releases it.
3. Check the schema under the lock (8). When the database is behind, run the
   migration with the held lock, then check again.
4. Run the recovery passes: the import journal (4.8).
5. Start the backends under the held lock: the C++ stores, each on its own
   SQLite connection. No backend takes or borrows the lock.
6. Remove a leftover socket file. Only the lock holder does this.
7. Listen on the endpoint.
8. Write `daemon.json` and send `serving` on the status channel.
9. Start the idle timer.

The daemon acquires the lock once and owns it as one `WriterLock` object
(`nodetool_writer_lock`). It links no `Datastore`, so the lock overloads
`Datastore::open(options, lock)` and `Datastore::migrateDatabase(options, lock)`
that S1 added have no caller in the daemon. They stay for in-process mode and
`tst_datastore`.

The migration of step 3 runs in a child process. The daemon starts
`nodetool-migrate` under the held lock and waits for its exit (8). The child
has ended, or was killed and reaped, when the wait returns, so the daemon
releases the lock on every failure path.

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
4. Wait until the job that holds the token has settled (D12), with no cancel
   request, for up to 60 s. A save's phase 3 is inside this wait.
5. Close every connection in two stages (11.1).
6. Shut the threads of the C++ stores down (11.1). Each
   shutdown must report `Complete`, which means its worker is joined. A read that
   still runs is interrupted. Only then checkpoint the WAL and close SQLite.
7. Keep every buffer, the worker state and the lock object alive until the
   worker threads have ended.
8. If step 4 passes its deadline, or a shutdown in step 6 reports `TimedOut`,
   skip the checkpoint and end the process with `_exit`. The OS frees the lock
   with the process, and SQLite replays the WAL on the next open.
9. Release `writer.lock`. Exit 0.

Step 1 also sets `draining` in the holder record (D2), so a contender waits
without a launch (6.2). Step 4 requests no cancellation: the running job
settles on its own.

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
(G4). The daemon obeys it only when `successorVersion` is newer than its own
version. Otherwise it answers `goodbye {code: "incompatible"}` on that
connection and keeps running, so a client with an old view cannot stop a newer
daemon.

| Case | Behaviour |
|---|---|
| Protocol ranges overlap and the running daemon is not older than `client.daemonVersion` | The client uses the running daemon. |
| The client ships a newer daemon | The client sends `retire {reason: "upgrade", successorVersion}`. It works before or after `hello`. |
| No overlap and the client's daemon is not newer | `goodbye {code: "incompatible"}`. The client reports `Unsupported`. |
| Retiring daemon | It answers new requests with `shutting_down` and runs 6.3 from step 1. It sends `goodbye {reason: "upgrade", successorVersion}` to the other clients in step 5, after the running job has settled. It closes the retiring connection last, after step 6 and directly before step 9. |
| Upgrading client | It keeps its connection open and waits for EOF, for at most 75 s. Then it runs 6.2 from step 3. The lock is free at that point, or `lost_race` with `draining` covers the rest. |
| Other clients | After the `goodbye` they only try to connect for 5 s. They start no daemon in that time, so the new binary takes the lock. After 5 s they run 6.2 in full. The old daemon is at step 5 or later when it sends the `goodbye`, so the 5 s do not run against the write wait. |
| An older daemon wins the lock anyway | The data stays correct, because any daemon that opens the database passed the schema check. The upgrading client retires it once more. After two attempts it uses the running daemon when the protocol ranges overlap, and reports `Unsupported` when they do not. |
| The new daemon migrates the schema | Older clients keep working. They never see the schema, only the wire. |
| An older daemon starts on a newer database | Launch result `schema_too_new` (8). |

## 7. Method catalogue

Every method can answer `grant_denied`, `validation`, `unsupported`,
`shutting_down`, `cancelled`, `busy` and `internal`. The tables list the
others. "C++" names the store of the daemon that serves the method. Every
method has that one backend (Q24, Q25): the daemon links no QuickJS, no
`Datastore` and no graph runner, and no method reaches a QuickJS module.
"None" means the daemon has no backend for the method yet (D11).

Server procedures marked `?` are unverified names.

### 7.1 Documents

| Method | Params | Payload | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|---|
| `documents.load` | `{kind, id}` | Response: the kind's response JSON | `{revision, cursor}` | `not_found`, `corrupt` | `documents.read` | C++: `ReadStore`, procedure `documents.load` (Q25) | `<router>.get` (`native/documents/src/server.cpp:373`) |
| `documents.save` | `{kind, id, mutationId, base, editingInstance?}` | Request: the kind's save input | `{revision, projectId, replayed, afterCommit}` (D12) | `conflict`, `not_found`, `schema_downgrade`, `attach_denied`, `too_large` | `documents.write` | C++: `SaveStore`, all 7 kinds (Q25) | `<router>.update` (`server.cpp:606`) |
| `documents.create` | `{kind, projectId?}` | Request: create input. Response: the new document | `{id, revision}` | | `documents.write` | C++: `LifecycleStore` (Q25) | `<router>.create` (`server.cpp:408`) |
| `documents.remove` | `{kind, id}` | | `{}` | `not_found` | `documents.write` | C++: `LifecycleStore` (Q25) | `<router>.delete` (`server.cpp:433`) |
| `documents.rename` | `{kind, id, name}` | | `{revision}` | `not_found` | `documents.write` | C++: `GapStore` reads the stored revision, then `SaveStore` saves the name and returns one `updated` event (S5, Q25) | `<router>.update` |
| `documents.versions` | `{kind, id}` | Response: version list JSON | `{}` | `not_found` | `documents.read` | C++: `ReadStore`, procedure `versions.list` (Q25) | `?` |
| `documents.version` | `{kind, id, version}` | Response: the version row with its copy of the document (`document`, or `graph` for a workflow) | `{}` | `not_found`, `corrupt` | `documents.read` | C++: `VersionStore` (C4) | `<router>.versions.get`. A workflow and an application have none. |
| `documents.createVersion` | `{kind, id, name?, description?}` | | `{version}`: the new row without the document | `not_found`, `unsupported` | `documents.write` | C++: `VersionStore` (C4) | `<router>.versions.create` |
| `documents.renameVersion` | `{kind, id, version, name}` | | `{version}` | `not_found`, `unsupported` | `documents.write` | C++: `VersionStore` (C4) | None |
| `documents.deleteVersion` | `{kind, id, version}` or `{kind, id, versionId}` | | `{deletedVersion}` | `not_found`, `unsupported` | `documents.write` | C++: `VersionStore` (C4) | `<router>.versions.delete` |
| `documents.restoreVersion` | `{kind, id, version, editingInstance?}` | | `{restoredVersion, revision, projectId, afterCommit}` | `not_found`, `conflict`, `schema_downgrade`, `unsupported` | `documents.write` | C++: `VersionStore` runs the save of `SaveStore` (C4) | `<router>.versions.restore` |

`<router>` is `workflows`, `scripts`, `storyboards`, `sketch` or `timeline`
(`native/documents/src/documents.cpp:27-35`). `editingInstance` is 32 hex and
defaults to `hello.instance` (4.6).

The five version methods (`documents.versions.v2`) serve the kinds `workflow`,
`timeline`, `image_document`, `jsscript` and `application`. A `script` and a
`storyboard` keep no versions, and the methods answer `unsupported` for them.
The `versions` procedures of the tRPC routers and the version models set the
rules, and `fixtures/native-store/document-versions.json` holds their answers.

- A created version is a copy of the stored document with the save type
  `manual`. A name has 200 characters at most. A workflow name has no limit, and
  a workflow version also takes a `description`.
- A rename has no server procedure for these kinds. It follows
  `assets.renameTextVersion`: the name is trimmed, and a null or blank name
  clears it.
- A delete removes a version of any save type.
- A restore is a save of the content of the version on the stored revision,
  through the save flow of
  [daemon-native-store.md](daemon-native-store.md#save-flow-serial-write-lane).
  The save keeps the revision it replaces in its transaction, as the version
  "Before restore to v<N>": a `checkpoint` with that description for a
  workflow, and a `restore` version with that name for the other kinds. It
  takes no autosave version. It publishes the one `updated` event of the save.
  The other four methods publish no event.
- An application version is a release, which `publish` and `release` of the
  server write with pinned workflow graphs. The daemon reads a release with
  `documents.version` and answers `unsupported` to the four writes.
- A version that does not exist is `not_found`. The model of a workflow
  version and of a release answers null there.

A replayed save publishes its `updated` event again, as the server does
(`save.ts:267-281` runs phase 3 with `publish: true`, and the save contract
expects the notification at `packages/document-services/src/contract.ts:340`).
The native change builder drops it today (`datastore.cpp:324`). S1 removes
that line. A watcher that already holds the revision ignores the repeat.

### 7.2 Rows

| Method | Params | Payload | Result | Errors | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|---|---|
| `rows.get` | `{kind, id}` | Response: row JSON or `null` | `{}` | | `rows.read` | C++: `ReadStore`, `<prefix>.get` (Q25) | `<router>.get` (`native/rows/src/server.cpp:338-341`) |
| `rows.getMany` | `{kind, ids}` | Response: JSON array | `{}` | | `rows.read` | C++: `ReadStore`, `<prefix>.getMany` (Q25) | Parallel `<router>.get` (`server.cpp:390`) |
| `rows.list` | `{kind, projectId?, cursor?, limit?, query?}` | Response: page JSON | `{nextCursor, hasMore}` | | `rows.read` | C++: `ReadStore`, `<prefix>.list` (Q25) | `<router>.list` (`server.cpp:442`, `:466`) |
| `rows.loadDocument` | `{kind, id}` | Response: document JSON | `{}` | `not_found` | `documents.read` | C++: `ReadStore`, `documents.load` (Q25) | `<docRouter>.get` (`server.cpp:494-495`) |
| `rows.put` | `{kind, row}` | Request: the params as JSON, optional. Response: the stored row JSON | `{}` | `validation`, `conflict`, `not_found`, `grant_denied` | trusted only | C++: `RowWriteStore`, `row_generic.cpp` (C14) | none: the models write these tables |
| `rows.patch` | `{kind, id, expect?, set}` | Request: the params as JSON, optional. Response: the changed row JSON | `{}` | `validation`, `conflict`, `not_found`, `grant_denied` | trusted only | C++: `RowWriteStore`, `row_generic.cpp` (C14) | none |
| `rows.batch` | `{ops}` | Request: the params as JSON, optional. Response: `{rows}`, one row for each operation | `{}` | `validation`, `conflict`, `not_found`, `grant_denied` | trusted only | C++: `RowWriteStore`, `row_generic.cpp` (C14) | none |

At T2, clients that require filtered or ordered lists request `rows.generic.v1`
in `hello.want`. Both list forms return the page payload and cursor metadata
shown above. See the [C14 request and compatibility tests](sidecar.md#42-generic-row-operations-in-the-daemon-gap-c14).

The descriptor-backed kinds are `prediction`, `generation_attempt`,
`generation_output` and `generation_attachment`, over the four tables of
`packages/models/src/schema/`. `native/daemon/server/row_generic.cpp` holds
their descriptors. A row uses the SQLite column names. A `jsonText` column
travels as a JSON value and is stored as its JSON text. A Boolean column
travels as `true` or `false`. A put stores the Drizzle default for an absent
column, and refuses an undeclared column, a missing required column, a value
of the wrong type and an id that is not 32 hexadecimal characters. A patch
cannot change the id, the owner, the project or a parent link.

- The owner of a prediction is the session's user. A child row has no owner
  or project column: it takes both from the prediction its `generation_id`
  names. A row of another user is `not_found`. A row outside a limited scope
  (5.4) is `grant_denied`, and a loose prediction is in the Personal project.
- An output names an attempt, and an attachment names an output, of the same
  generation. A write that breaks this is `validation`. A read hides a stored
  row that breaks it, and a patch of that row is `not_found`.
- `rows.put` answers `conflict` with `{id, current: {id}}` when the id
  exists. When another unique index refuses the row, such as
  `idx_prediction_user_idempotency` or `idx_generation_output_identity`, it
  answers `{unique: [columns], current: {id}}`. `current.id` names the row
  that holds the values, and is absent when the caller cannot see that row.
- `rows.patch` changes the columns of `set` only when every column of
  `expect` holds the given value. An `expect` of null means IS NULL.
  Otherwise it answers `conflict` with
  `{current: {<each expect column>: <value>}}`. An `expect` cannot name a
  `jsonText` column.
- `rows.batch` runs 1 to 256 operations in one transaction. An operation is
  `{op: "put", kind, row}`, `{op: "patch", kind, id, expect?, set}` or the
  read-only `{op: "check", kind, id, expect}`. The first failed operation
  rolls back the batch, and its refusal adds `index` to the data.
- `rows.list` of these kinds takes `where`, `order`, `limit` and `cursor`. A
  filter is `{column, op, value}` with the operator `=`, `in`, `<`, `>` or
  `is null`. The filters join with AND. `order` is a list of `{column,
  direction}`, with `asc` as the default, and the id in the direction of the
  last key ends the order. Null sorts first in ascending order, as SQLite
  does. `limit` is 1 to 1000, 50 by default. The payload is `{rows, next}`,
  and `next` is the opaque cursor of the next page. `query` and `projectId`
  are `validation` for these kinds, and `where` and `order` are `validation`
  for the other kinds.

The three writes run under the one write key `generic`, in the order in
which they arrive. They publish no change event: the change feed has no
kind for these tables.

`rowPrefix` of `native/daemon/server/daemon.cpp` maps a row kind to its read
prefix: the ten prefixes of `native/rows/src/rows.cpp:28-41`, then `jsScripts`,
`applications` and `entities` for `jsscript`, `application` and `entity`. A row
read of `jsscript` or `application` needs `documents.read` on the kind. Their
lists answer the stored project and match it exactly, as `listByProject` of the
models does, so the Personal project lists no loose row.

An entity is an asset row with the entity marker in its metadata, read as
`entityFromAsset` of the models reads it. `entities.get` answers `null` for an
asset with no marker, before the scope check. `entities.list` reads the
newest 1000 image assets, then filters by `kind`, `tags` and `limit`, as the
server's `listEntities` does. `Setting` has no prefix, so `rows.get` for it is
`unsupported`. `settings.get` reads named keys (7.3).

Every result also carries `cursor` (4.6).

### 7.3 Settings

Every `settings.*` frame carries its body as payload. `params` and `result`
are `{}`.

| Method | Request payload | Response payload | Grant | Backend today | Server procedure |
|---|---|---|---|---|---|
| `settings.list` | `{}` | Settings JSON, filtered by `settings.read` | `settings.read` | C++ `SettingsStore` (`native/daemon/server/settings_store.cpp`) | `settings.list` |
| `settings.update` | `{settings: {key: value}}` | `{message}` | `settings.write` on every key | C++ `SettingsStore` | `settings.update` |
| `settings.toolRules` | `{}` | `{alwaysAllow: string[]}` | `settings.read` on `tool_rules` | C++ `SettingsStore` | `settings.toolPermissions.list` |
| `settings.setToolRule` | `{name, rule}` | `{alwaysAllow: string[]}` | `settings.write` on `tool_rules` | C++ `SettingsStore` | `settings.toolPermissions.set` |
| `settings.get` | `{keys: string[]}` | `{settings: {key: value}}` | `settings.read` on every key | C++ `SettingsStore` | None. `settings.get` of `settings-module.ts` is the oracle |
| `settings.delete` | `{keys: string[]}` | `{message}` | `settings.write` on every key | C++ `SettingsStore` | None. `settings.delete` of `settings-module.ts` is the oracle |

`ModuleSettings` sends its input as one JSON string and parses the returned
bytes as JSON for the first four calls (`native/settings/src/settings.cpp:61-116`).
A result in the header with an empty payload would fail that parse with
`Corrupt`. With the body as payload, `client->moduleCall()` is a
pass-through: the procedure name is the method, the input string is the
request payload, and the response payload is the returned `Bytes`. The method
names and the field names `settings`, `name` and `alwaysAllow` equal what
`settings::module` sends and decodes (`settings.cpp:67-73`). The dispatcher
parses the request payload once for the key grants (5.1).

The C++ `SettingsStore` serves all six methods, and no lane serves them
(Q24). `ModuleSettings` calls the first four. A client calls `settings.get`
and `settings.delete` through the generic call of the daemon client. Its rules are those of `settings-module.ts` of document-services with
the host the guest gave it: no cloud profile and no environment fallback.

- `settings.list` lists every entry of `settingCatalog()`, the rows that are
  not secret first. The value of a secret setting is always `null` (D6). The
  list does not read `nodetool_secrets`. A native UI reads `is_configured`
  from `secrets.list` (7.4). The catalog is
  `native/daemon/server/settings_catalog.generated.h`, which
  `scripts/generate-daemon-settings-catalog.mjs` writes. Its `--check` mode
  fails in CI when the header differs from `settingCatalog()`.
- `settings.update` writes every key in one transaction and publishes one
  `setting` event for each key, in byte order.
- `settings.setToolRule` writes the rules row
  `tool_permissions.always_allow` only when the rule changes. It always
  publishes one `setting` event for that row.
- `settings.get` answers the stored value of each named key, catalog or not,
  so an app reads back the `app.<id>.*` keys it wrote (5.2). A key with no row
  answers `null`. A secret key of the catalog answers `null` even when a row
  holds it (D6). The keys of the answer are in the order of
  `Object.fromEntries`: array indexes first, then the first position of each
  name.
- `settings.delete` deletes the rows of the named keys in one transaction. A
  key with no row is no error. It publishes one `deleted` `setting` event for
  each distinct key, in byte order.
- `settings.list` stays catalog-only, as `settings-module.ts` lists.
- A write that names a host-configured key answers `unauthorized` with
  `{key}` and writes nothing (4.5). The host keys are empty on a single-user
  install.
- A request payload that is not JSON answers `validation`. The guest answered
  `internal`, and that case is the one `nativeDiffers` entry of the golden
  file.

All six run on the store's one worker thread, under the scheduler with the
key `setting` (D12). Thus `settings.list` between two writes sees the first
write only. The golden file
`native/daemon/tests/fixtures/native-store/settings.json` comes from
`settings-module.ts` through `native/daemon/tests/make-settings-fixtures.mjs`.
`tst_daemon_settings` runs every step of it, and
`packages/document-services/tests/native-settings-fixtures.test.ts` fails
when the file or the catalog header differs from the TypeScript module.

### 7.4 Secrets

| Method | Params | Result | Errors | Grant | Backend | Server procedure |
|---|---|---|---|---|---|---|
| `secrets.list` | `{}` | `{secrets: [{name, configured}]}`, the stored names, filtered | | Any `secrets.read` | A read of `nodetool_secrets` | `settings.secrets.list` |
| `secrets.get` | `{name}` | `{value}` or `{value: null}` | `corrupt` when neither format decrypts | `secrets.read` on `name` | Decrypt the row | `settings.secrets.get` with `decrypt` (`packages/websocket/src/trpc/routers/settings.ts:163-172`) |
| `secrets.set` | `{name, value}` | `{}` | `validation` for an empty name or a value that is empty after the trim. `unauthorized` with `{key}` for a host-configured key. | `secrets.write` | Trim the value, encrypt and upsert the row | `settings.secrets.upsert` (`settings.ts:174-195`) |
| `secrets.remove` | `{name}` | `{}` | `not_found` when no row exists | `secrets.write` | Delete the row | `settings.secrets.delete` (`settings.ts:197-205`) |

The rules of `set` and `remove` are the ones the interface and the router
already state (`native/secrets/include/nodetool/secrets/secrets.h:35-38`,
`settings.ts:181-188`, `:201-204`). No key is host-configured in the daemon:
Node's `refusedHostSettingKeys` (`packages/models/src/host-settings.ts:48`) is
empty on a single-user install, which the daemon is. The refusal exists and
has a test through a fault hook. `DaemonSecrets::list` merges the
stored names with the `knownSecretNames` it got at construction (D1), as the
local backend does.

`Secrets::check` has no daemon method. The vendor check is a provider call, so
it stays in the app (G3): the client backend reads the value with
`secrets.get` and runs the app's `SecretChecker` (`secrets.h:56`).
`Secrets::source()` returns a `SecretSource` whose `read` calls `secrets.get`
and blocks until the client's IO thread delivers the response. It does not
use `Op::wait`, because the providers read a key on their lane thread, where
`Op::wait` returns `WrongThread`
(`native/core/include/nodetool/core/result.h:273-279`). The read would never
return on the client's IO thread. `read` therefore returns no value at once
when the caller is that thread. Secret values travel in the header and are never logged.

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
| First use by two daemons | The master key belongs to the user, not to a folder. The daemon holds `<rt>/nodetool-daemon/master-key.lock` while it reads, generates and stores, then reads the entry back and uses the stored value. Windows has no `<rt>`, so the lock file is `%LOCALAPPDATA%\nodetool-daemon\master-key.lock`. A store whose write replaces an entry (Credential Manager, libsecret) is read again under the lock, and the daemon writes only when the entry is absent. Node does not take this lock. One race remains: a Node server that stores its first key between that read and the write loses it to the daemon's key, and the rows Node encrypted with it become unreadable. Only a first use by both at the same moment reaches it. | New |
| OS store lookup | The daemon reads the entry Node's keytar keeps (Q7): service `nodetool`, account `secrets_master_key`. macOS: the generic password item in the login keychain, read with `SecItemCopyMatching` and no data protection keychain (`native/secrets/src/master_key_mac.cpp`). The first read from a new binary shows the one-time "Always Allow" prompt. In a session that cannot show it the read fails, `secrets.get` and `secrets.set` answer `unavailable`, and the daemon creates no second key. Windows: Credential Manager, target `nodetool/secrets_master_key`. Linux: libsecret, schema `org.freedesktop.Secret.Generic`, attributes `service` and `account`. Both go through `account::KeychainStore`, which writes keytar's format. `secrets.list` and `secrets.remove` need no key. | `node_modules/keytar/src/keytar_mac.cc:118`, `keytar_win.cc:152-158`, `keytar_posix.cc:14-19`, `native/secrets/include/nodetool/secrets/master_key.h` |
| C++ crypto | CommonCrypto on macOS, BCrypt on Windows, OpenSSL on Linux: PBKDF2, HMAC-SHA256, AES-128-CBC and the AES-256 block cipher. GCM's counter mode and GHASH are portable code over the block cipher, because CommonCrypto has no public GCM call. The daemon decrypts AES-256-GCM and never writes it. | `native/secrets/src/crypto.cpp`, target `nodetool_secret_crypto` |
| When the key loads | At the first `secrets.get` or `secrets.set`, once. The daemon keeps the result for the run, a failure included. Requests that need the key wait on the IO thread until the loader answers, so no write holds the scheduler's token during an OS prompt. | `native/daemon/server/secrets_service.cpp` |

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
| `projects.update` | `{id, patch: {name?, kind?}}` | Payload: project row | `not_found`, also for a change of the Personal kind. `validation` | `rows.write: project` | C++ `RowWriteStore` (`native/daemon/server/row_write_projects.cpp`) | `projects.update` (`Project.updateOwned`) |
| `projects.remove` | `{id}` | `{ok, folder: {action, path}}` | `not_found`. `validation` for the Personal project | `rows.write: project` | C++ `RowWriteStore` | `projects.delete` (`packages/project-services/src/project-delete.ts`) |
| `threads.create`, `threads.update`, `threads.remove` | Row input | Payload: row | `not_found` | `rows.write: thread` | C++ `RowWriteStore` (`native/daemon/server/row_write_store.cpp`) | `chat` module (`packages/document-services/src/chat-module.ts`) |
| `messages.create` | Row input | Payload: row | | `rows.write: message` | C++ `RowWriteStore` | `chat` module |
| `workflows.create`, `workflows.remove` | Row input | Payload: row | `not_found` | `rows.write: workflow` | C++ `RowWriteStore`, which runs the C++ lifecycle store on its connection. A graph edit is `documents.save` with kind `workflow`. | `workflows.create`, `workflows.delete` |
| `entities.upsert`, `entities.update`, `entities.remove` | Entity input | Payload: the entity, `{entity, created}` for an upsert, `{ok, id, project_id}` for a remove | `not_found`, `validation` | `rows.write: entity` | C++ `RowWriteStore` (`native/daemon/server/row_write_entities.cpp`) | `rowsWrite` module (`packages/document-services/src/rows-write-module.ts`) |
| `projects.relocate`, `projects.restoreDocumentFile` | Unverified | Unverified | | `rows.write: project` | None. The timeline calls them on the bundled server over HTTP (`native/timeline/src/server/projectfolder/ProjectFolderState.cpp:62-75`, `:269`, `:285`). | Same names |

The C++ row write store runs every method of this table except
`projects.assignDocument`, `projects.create`, `projects.relocate` and
`projects.restoreDocumentFile`. No method of the table has a second backend
(Q24). The golden file `native/daemon/tests/fixtures/native-store/row-writes.json`
holds what the TypeScript modules answer for each rule, and its
`nativeDiffers` field names each difference.

`projects.remove` follows `deleteProjectForUser` of a local server with no
restore period. The project row becomes a tombstone, and the rows of the
project go in one transaction. A folder that NodeTool made goes to the trash
of the system, or to `.trash` in the projects folder. A folder that the user
brought stays, without its `.nodetool` folder. The daemon does not cancel a
run of the project, does not delete objects of the legacy asset store, and
does not move the loose rows of the user to the Personal project first. An
entity write that moves a file-backed asset to another project is refused,
because the daemon has no asset file move. That move, `projects.relocate` and
`projects.restoreDocumentFile` belong to S10.

### 7.7 Change feed and session

| Method | Params | Result | Grant |
|---|---|---|---|
| `changes.subscribe` | 4.6 | 4.6 | Read grant on every kind named |
| `changes.unsubscribe` | `{sub}` | `{}` | None |
| `session.setProject` | `{projectId}` | `{grants}` | Project in scope |
| `session.updateManifest` | `{manifestHash}` | `{grants}` | Mini sessions only |
| `daemon.status` | `{}` | `{version, pid, uptimeMs, schemaVersion, head, queuedBytes, afterCommitFailures, afterCommit: [...], connections: [{session, app, pid, sinceMs, subscriptions}]}` | None |

Retirement is the `retire` frame (6.5), not a method.

`afterCommit` holds the last 16 phase 3 records (D12).

`Documents::watch` and `Rows::watch` map to `changes.subscribe`. The client
keeps one subscription per `(kinds, projectId, id)` filter and fans events out
to local watchers through each watcher's `Receiver`. A watcher that joins an
existing subscription follows the rules of 4.6. The client sends
`changes.unsubscribe` when the last watcher of a filter leaves.

### 7.8 Markdown documents and their versions

A Markdown document is a text asset: a row of `nodetool_assets` with the
content type `text/markdown` (or a `.md` or `.markdown` name) and a file in
its project folder. A version is a whole copy of the Markdown in
`text_document_versions`. The C++ store `text_versions.cpp` serves the
methods with the rules of `packages/asset-services/src/text-documents.ts` and
`packages/models/src/text-document-version.ts`. `id` is the full asset id or
its 12-character prefix. Capability: `assets.text.v1`.

| Method | Params | Result | Errors | Grant | Server procedure |
|---|---|---|---|---|---|
| `assets.writeText` | `{id, cause?: {saveType, causeId?}, expectedUpdatedAt?}`. Payload: the Markdown, UTF-8 | `{revision: {updatedAt}, version}`. `version` is the version the write took, or null | `not_found`, `conflict` with `{currentUpdatedAt}`, `validation`, `unsupported` for an asset with no file in a project folder | `assets.write: bytes` | `writeTextDocument` (`text-documents.ts`) |
| `assets.textVersions` | `{id}` | Payload: `{versions: [{version, name, save_type, cause_id, created_at, content_hash}]}`, newest first, 100 at most | `not_found` | `rows.read: asset` | `textDocuments.listVersions` |
| `assets.textVersion` | `{id, version}` | Payload: the version with `content` | `not_found` | `rows.read: asset` | `textDocuments.getVersion` |
| `assets.createTextVersion` | `{id, saveType?, name?, causeId?}`. `saveType` is `manual` (default), `autosave` or `agent_turn` | `{version}`, null when an automatic version would repeat the newest one | `not_found`, `validation` | `assets.write: bytes` | `textDocuments.createVersion` |
| `assets.renameTextVersion` | `{id, version, name}`. Null or blank clears the name | `{version}` | `not_found`, `validation` | `assets.write: bytes` | `textDocuments.renameVersion` |
| `assets.deleteTextVersion` | `{id, version}` | `{deletedVersion}` | `not_found` | `assets.write: bytes` | `textDocuments.deleteVersion` |
| `assets.restoreTextVersion` | `{id, version}` | `{restoredVersion, latestVersion, revision: {updatedAt}, changed}` | `not_found` | `assets.write: bytes` | `textDocuments.restoreVersion` |

Rules, each one checked against asset-services by the golden file
`native/daemon/tests/fixtures/native-store/text-versions.json`:

- A write with a cause keeps the content it replaces as a version, before the
  bytes. A cause id takes one version of a document. An `autosave` or
  `agent_turn` write keeps no copy that the newest version holds. The newest
  20 `autosave` versions stay. A write with no cause keeps no version.
- A restore keeps the content of the file as a `restore` version when no
  version holds it, writes the file, and records the restored state as the
  newest version, named `Restored from <name or Version N>`. A restore of the
  content the file holds changes nothing and publishes nothing.
- Every method runs in the write scheduler under the key `asset:<id>` (D12).
  A write takes the folder lock of the project, then one transaction: the
  version rows, the file and the asset row commit together, and a failed
  commit puts the bytes of the file back. The file is written only inside a
  folder the host authorized (D13), and a stored path that leaves the folder,
  or a link in its place, is refused.
- A write and a changed restore publish one `asset` `updated` event. Version
  edits publish no event.
- The versions of an asset go with its row by the declared `ON DELETE CASCADE`.
  A connection with `PRAGMA foreign_keys` off calls
  `textversions::removeForAsset`.

Differences from the server: a stale `expectedUpdatedAt` answers `conflict`
(the server answers a missing-document error), `assets.textVersion` of a
missing version answers `not_found` (the model answers null), and an asset
from before project folders answers `unsupported` to a write.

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
| Migrator | The migrations stay TypeScript and run in the `nodetool-migrate` child process (`native/datastore/migrate/`), so the daemon runs no JavaScript for them. The helper links QuickJS, SQLite and the graph runner's `sqlite` capability, and runs the `MigrationRunner` of `packages/models` from the migrate-only bundle `migrate.bin`. The lock never moves. The lock handle is not inheritable on either platform (`writer_lock.cpp`), a `LockFileEx` lock belongs to its process, and a release in a child that inherited a `flock` descriptor would unlock the parent too. The daemon keeps the lock and starts `nodetool-migrate --database <path> --parent-locked <instanceId>` as its own child (`server/migrate_helper.cpp`). The child acquires nothing. It runs only when the holder record names its parent's `pid`, that `instanceId` and its database, and it exits with status 3 otherwise. It ends itself when its parent ends. The daemon holds no SQLite connection while the child runs. It waits for the child's exit for at most `--migrate-timeout-ms` (10 minutes by default), kills and reaps a child that runs longer, and then checks the schema again. A helper that is missing, fails, refuses, hangs or is killed gives `migration_failed`, and nothing else migrates the database (Q24). |
| Migration lock row | The `MigrationRunner` guards a run with the row of `_nodetool_migration_lock`. Alone it waits 30 s for a set row and calls it stale only after 300 s (`runner.ts`, `acquireLock`), so a helper that was killed would block the next start. Every process that migrates a folder holds `writer.lock` first, so a row that is set while the helper's parent holds that lock belongs to a migrator that died. The bundle clears it before it calls the runner (`native/datastore/migrate/entry.mjs`). The Node server calls the runner without this step, and its behaviour does not change. |
| Managed database | The helper opens the database that its parent serves. `HostOptions::sqliteOwnerPid` names that parent to the `sqlite` capability, and the exclusion of section 10 treats it as the helper's own process. No other caller sets the field. |
| Helper files | `nodetool-migrate` sits beside `nodetool-daemon`: in `Contents/Helpers` of a macOS bundle, beside the app on Windows and Linux. It reads `migrate.bin` beside itself, then in `Contents/Resources/modules`, then in `modules` beside itself. The packages carry `migrate.bin` in the modules folder, because a data file in `Contents/Helpers` breaks the code signature. On Windows the daemon starts the helper with `CreateProcess` and a handle list, never through the WMI service: the helper must be the daemon's child, and a daemon that the WMI service started has no standard handles to pass on. The helper inherits the daemon's environment, which holds the variables of `kDaemonVariables` on both start paths. |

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
one method at a time.** The move is complete: every method runs on a C++ store,
the lane backend is removed, and `nodetool-daemon` links neither
`nodetool_datastore` nor `nodetool_graph_runner`. The rest of this decision
records the order of the move. The daemon routed each method through a table
to one of two backends:

| Backend | Content | Life |
|---|---|---|
| Lane backend | `Datastore`, `LocalDocuments`, `LocalRows`, `settings::module`, as `openLocal` composes them today | S1 to S9. Removed. |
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

The guest's own list is one of two checks (F10). The C++ confinement of the
`files` and `folders` capabilities is the other, and it has no path that
changes after load. D13 gives it one: a root set that the daemon owns and
that the capabilities read at every operation.

| Part | Rule |
|---|---|
| `gr::FolderRoots` | The class `nodetool::FolderRoots` in `native/core/include/nodetool/core/folder_roots.h`, which has no engine type. `native/graph-runner/include/nodetool/module_runtime.h` names it `gr::FolderRoots`, and the daemon includes the core header alone. It holds an immutable list of folders and a generation number behind one mutex. `replace(folders)` swaps the list and raises the generation. `snapshot()` returns the list and the generation. Both are safe from any thread. |
| Wiring | `ModuleGrants` gains `std::shared_ptr<FolderRoots> dynamicFolders`. `ModuleRuntime::load` passes it into `HostOptions` beside the fixed `writeRoots` (`module_runtime.cpp:285-291`). `WriteLaneOptions` and `DatastoreOptions` carry it from the daemon. In-process mode leaves it null and behaves as today. |
| Consult | `files.cpp` and `folders.cpp` reach their roots through one accessor each, in place of the list they build at install (`files.cpp:970-975`, `folders.cpp:101-104`). The accessor runs on the lane worker. It compares the generation, and on a change it builds the canonical roots again from the fixed roots plus the snapshot and applies the reserved-folder rules again. `confine` and `confineEntry` do not change (`paths.cpp:352-393`). They receive the current roots, so every operation is still confined to an authorized folder, and `.nodetool/` stays reserved. |
| Who writes the set | The daemon's IO thread, and no other thread. The guest has no host function that changes it, so guest code cannot widen its own roots. |
| Source | The workspace rows of the write's owner. The read procedure `workspaces.folders` returns the path of each row that is not virtual. It runs on the C++ read store, which has read-only connections and no file capability (Q25). |
| Refresh | Before the scheduler releases a write that can touch a project file, it calls `workspaces.folders` and then `replace`. The write is released when the set is in place (D12, step 1). In S1 that is `documents.save`. From S5 it includes `documents.create`, `documents.remove`, `documents.rename`, `projects.assignDocument` and the project writes. A project folder that a second editor opens is in the set at its first save, because the row exists by then. A row that is gone leaves the set at the next write. |
| Guest change | `__host.grants.folderSource` is `"rows"` when `dynamicFolders` is set. The resolver then skips its `granted(path)` test (`entry.mjs:31`, `:43`), and the C++ confinement is the one check. In-process mode keeps the list. |
| Fixed root | A module needs one folder grant to load (`module_runtime.cpp:256-258`). The daemon loads no module and passes no fixed root: its C++ stores that write files confine every file operation to the snapshot alone. |
| Mini sessions | The manifest's `projects` scope limits which project a session writes (5.4). The folder follows the project. |
| File failures | A folder outside the set fails with `EACCES` in phase 3. That failure, and every other phase 3 failure, reaches the save response and `daemon.status` (D12). The save still answers success, as on the server. |

One `workspaces.folders` read for each save is the cost. Its time is
unverified, and `tst_daemon_order` records it. S8 replaces it with a read on
the C++ store. The generator that lists the read procedures for
`native/rows/src/generated/reads_module.h` is unverified. Whether a save can
create the workspace row it then writes to, through `Project.ensurePersonal`
(`entry.mjs:37-39`), is unverified. `tst_daemon_two_editors` saves into a
fresh personal project to settle it.

`folders.cpp` is POSIX only (`folders.cpp:15-28`). S2 ports it to Windows
with the rest of the lane backend.

That the Node server applies no folder list of its own is taken from the
comment at `entry.mjs:33-34` and is unverified in `@nodetool-ai/execution`.

### 9.3 Parity oracle

The pattern is the markdown-blocks oracle (`native/document-editor/CMakeLists.txt:233-241`)
and the protocol parity CLI (`native/protocol/tests/protocol_parity_cli.cpp`):
Node drives a C++ binary and compares.

| Part | Design |
|---|---|
| Driver | A Node test implements the whole `ContractHost` (`contract.ts:52-66`) over the daemon's socket: `create`, `save`, `saveAndCrash`, `remove`, `row`, `file`, `snapshots`, `notifications`. |
| Fault hook | `saveAndCrash` needs a process that dies after COMMIT. A daemon built with `NODETOOL_DAEMON_TEST_HOOKS` accepts `test.crashAfterCommit {mutationId}` and exits at that point of the next matching save. On the lane backend the exit is in the lane's `onEnd`, after the guest ended the call and before phase 3 (D12, step 2). On the C++ store it is after the COMMIT statement. Release builds do not contain the method. |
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
| Managed database exclusion | The host's SQLite shim refuses to open the database that the holder record of a `writer.lock` names when another process holds that lock (D2), and its `-wal` and `-shm` files, whatever directory grant covers them. | S1 |
| Effect before S7 | With `NODETOOL_DAEMON=1`, a workflow run in the app has no model methods until S7. This is a stated limit of the opt-in period. | S1 |
| Host side | `HostOptions` gains `modelCall`: `function<void(std::string method, std::string paramsJson, std::string payload, function<void(bool ok, std::string body)> done)>`. The type holds standard types only, because the graph runner does not link `nodetool_core`. The app passes `nodetool::daemon::modelCall(client)` (`native/daemon/client/include/nodetool/daemon/model_call.h`). The run uses the app's connection and so the app's grants. | S7 |
| Guest side | With `modelCall` set, the context passes a daemon model service as `modelServices`, so `createGuestModels` never runs and no repository exists. A new `models-daemon.mjs` returns the names of `MODEL_METHODS` (`models.mjs:23-36`). Each is a thin call through one host function, the asynchronous context operation `models.call`. | S7 |
| Asset paths | `localPath` returns null without a repository (`context.mjs:849-851`). The host supplies the context operation `assets.localPath` (`HostOptions::assetLocalPath`), which the app answers from its `MediaStore` leases, and the guest reads the bytes of that file. | S7 |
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
| Write thread (S3) | The SQLite write connection of a C++ store. Each store has one. The scheduler lets one of these threads write at a time. The daemon has no lane worker and no QuickJS runtime. | One write at a time |
| Read threads (S3, 2 to 4) | One read-only SQLite connection each, WAL mode | Reads, including `nodetool_secrets` |
| Key loader (S3) | The master key, until it hands it over | One blocking OS store call at the first secret operation (D9) |

The C++ store is one object, `Store`, that the daemon's `main` owns. It owns
its threads as `std::jthread` members and their job queues.

| Thread | Start | Handoff | Stop |
|---|---|---|---|
| Write thread, read threads | `Store::open` | A mutex-guarded job queue in, the reply queue below out | `Store::shutdown(deadline)` sets the stop token, calls `sqlite3_interrupt` on each connection that runs a statement, and joins. It reports `Complete` or `TimedOut`, as the lanes do. 6.3 step 6 calls it before the lock is released. |
| Key loader | The first secret operation, posted from the IO thread. Later secret jobs wait in the store's queue. | It posts the key, or the error, to the reply queue. The IO thread stores the key as an immutable value and releases the waiting jobs. | An OS store call cannot be cancelled. `Store::shutdown` joins the loader until the deadline. On `TimedOut` the daemon ends through 6.3 step 8 and never destroys a thread that still runs. |

| Object | Owner | Destroyed |
|---|---|---|
| `Connection` | IO thread's map | In two stages, on the IO thread. Stage 1: mark it closing, cancel its pending I/O (`CancelIoEx` on Windows) and drop it from dispatch. Stage 2: destroy it when the last pending completion has arrived, the aborted ones included. |
| `IoOp` (buffer and `OVERLAPPED`) | The pending operation | Only in its own completion handler. A `Connection` never frees the storage of an operation the kernel still owns. `native/media-store/src/media.cpp:235-245` shows the wait on one such operation. |
| `Session` and its `shared_ptr<const GrantSet>` | `Connection` | With the connection. The grant set is shared because a request that runs keeps the set it started with after a manifest swap. |
| Request job | The scheduler, then one backend queue, by value | After its reply is posted |
| Socket and pipe handles | RAII `Endpoint`, created at the call site (rule 6) | Destructor |
| `FolderRoots` | One `shared_ptr` that the daemon creates and shares with its C++ stores that write files. The IO thread calls `replace`. The worker thread of each such store calls `snapshot`. The object's own mutex guards both (D13). | With the last of the daemon and those stores |
| `WriterLock` | One `unique_ptr` of the daemon, acquired in start step 1. No backend holds it, and the migration helper only reads its holder record (6.2, 8). IO thread only. | Last, after every SQLite handle is closed and every worker has ended (6.3) |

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
| `DaemonDocuments`, `DaemonRows`, `DaemonSecrets` | Thread-safe and stateless beyond their `shared_ptr<Client>`. The watcher table, the subscription table and the remembered cursors (4.6) live in the `Client` state under its one mutex, so the facades need no lock of their own. Callers and the IO thread both reach that state only under the mutex. |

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
| `shutdown` on the IO thread | It requests the stop and returns without a join, as `ServerSession` does (`native/server-session/src/session.cpp:1373-1378`). It also detaches the thread object under the mutex. No destructor then finds a joinable thread, so the last reference can die inside the callback. The loop ends after the callback returns. The thread function holds the client state by `shared_ptr` and touches nothing else, so the state outlives every caller's reference. |
| Destructor | `~Client` calls `shutdown` when it was not called. On the IO thread that is the detach path above. |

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

1. Build a database with the migrator and seed it: project P1 with a timeline
   and project P2 with a script. Each project has a workspace row that names a
   folder outside the data folder, and the project files are on disk.
2. Start processes A and B as `nodetool-timeline --data-dir <dir> --timeline
   <id> --save <edit> --wait-before-save <file>` on the timeline of P1, with
   `NODETOOL_DAEMON=1` and no module or daemon path override. Each goes
   through `main` and the local startup factory (section 3). Each prints its
   load and waits, so both hold the same base revision.
3. Assert that one `nodetool-daemon` runs and that neither process holds
   `writer.lock`. A `nodetool-daemon watch` process W subscribes to the
   timeline.
4. Release A. Assert one commit: a new revision in the row, one
   `document_mutations` row, and an empty `afterCommit` list.
5. Assert that W received one `updated` event with A's editing instance as
   `writerInstance` and A's revision.
6. Release B. Assert that its report holds `conflict` with A's
   `currentUpdatedAt`, and that no second commit exists.
7. Start `nodetool-document-editor-preview --data-dir <dir> --document
   script:<id> --save-markdown <file>` on the script of P2. The daemon first
   sees P2's folder at this save.
8. When A's process and the preview process have exited, compare the bytes of
   both project files on disk with the expected serialization. No wait or
   retry is allowed, because a save answers after phase 3 (D12).
9. Save a timeline in a fresh personal project and assert the result D13
   leaves open.

The two editors share no document kind: the document editor saves only
`script` (F8) and the timeline saves only `timeline`. Steps 2 to 6 therefore
use two timeline processes, and steps 7 and 8 use both editors on one daemon.
The two-window case of one process is in `tst_daemon_feed`.

| Step | Ships | Files that change | Tests |
|---|---|---|---|
| S1. Two editors, one folder (macOS, Linux) | Wire version 1. Daemon on the lane backend with `documents.core.v1`, `documents.versions.v1`, `rows.read.v1`, `settings.v1`, `changes.v1`. Trusted sessions only. Lifecycle of section 6 without `retire`. The holder record and the folder endpoint (D2, 4.1). Schema check under the held lock (D10). Write scheduler with the settled order (D12). Dynamic folder roots (D13). Structured refusals (4.5). Managed database exclusion (section 10). Both editor factories and both headless entry points (section 3). The daemon and the module bytecode in the macOS package, signed. Opt in with `NODETOOL_DAEMON=1`. | Below, "S1 files". | Below, "S1 tests". |
| S2. Windows pipe | `listener_win.cpp`, client pipe transport with the owner check, both detached start paths, the two-stage connection close, the record rules of 6.1, the folder identity of 4.1 from `GetFileInformationByHandle`, the Windows port of the `folders` capability (D13), the daemon and modules in the Windows package | `native/daemon/**`, `native/graph-runner/src/host/folders.cpp` (POSIX only today, `:15-28`), `native/timeline/scripts/package-windows.sh` (it copies only the timeline executable today, `:6`), `.github/workflows/native-timeline-release.yml` | `tst_daemon_pipe_win`: the DACL holds one SID. A second first-instance create fails. A remote-client open is rejected. The client refuses a pipe whose owner is another SID. This case needs a second local account on the CI runner, which is unverified. `ERROR_PIPE_BUSY` waits and connects. A reader that holds the old record open does not block its replacement. The launcher exits while a second client is attached and the daemon stays, from a parent in a kill-on-close job. A disconnect during a 64 MiB transfer frees nothing early, under ASan. Two spellings of one database name in a fresh folder reach one daemon. A project file save through the ported `folders` capability, with a folder lock. Every S1 suite on Windows CI, and the installed-app smoke test on the Windows package. |
| S3. Secrets | `secrets.v1` on `nodetool_secrets` (D9): the first table of the C++ store with its threads (11.1), Fernet and AES-256-GCM in `native/secrets`, the master key load and first-use creation, the `set` and `remove` rules of 7.4. `daemon::openSecrets` with the known names. Resolves the second review's G11 and the store part of G13. Q7 must have an answer before this step ships on macOS. | `native/daemon/**`, `native/secrets/src/**` (new crypto files), `native/app-host/src/app_host.cpp` (secrets branch) | Parity with `packages/security-core`: C++ decrypts Node's Fernet and AES-256-GCM values, and Node decrypts C++ Fernet values. A row that `Secret.upsert` wrote is read by the daemon. A row the daemon wrote is read by `Secret.getDecryptedValue`. A first launch with no key creates and stores one, and a restart reads the same rows. A store that refuses the key fails `secrets.set` and writes no row. Two daemons on two folders at first use end with one key. On macOS the daemon reads Node's keytar item in the login keychain after one "Always Allow" prompt, and a headless session with no answer gets `unavailable` with no second key (Q7, a manual check on a real keychain: no suite reads it). With `SECRETS_MASTER_KEY` set, rows cross between Node and the daemon on macOS. `list` on a fresh database shows every known name. `remove` of an absent name answers `not_found`. `set` trims, refuses an empty result and refuses a host-configured key. `SecretSource::read` on the client's IO thread returns `WrongThread`. A drain while the key loader blocks, and a drain with a read in flight, under TSan. A value set by one client is read by another. No value appears in the log. `tst_daemon_order` again with both backends: a secret write never starts while a save's phase 3 runs. |
| S4. Manifest grants | `mini` sessions, grant set, `scope` in the operations, the two method classes and the thread join for messages (5.4), `session.updateManifest`. Resolves the second review's G15. | `native/daemon/**`, `app_host.h` (`appManifest`), `packages/document-services/src/reads/*.ts` and `packages/document-services/src/module.ts` (`scope` input), the guest module entries under `native/graph-runner/guest/modules/` | `tst_daemon_grants`: one case per row of 5.1, allowed and denied. Project scope on get, on a list page that would otherwise fill with rows of another project, on a move in both directions, and on events. `rows.get` of a timeline is denied without `documents.read`. A manifest swap and a project change each remove queued events, revoke a subscription and deny a queued request. A hash mismatch. A `"projects": "session"` app reads a setting, a secret and `daemon.status`. A message of a thread in another project is denied on get, on list and as an event. The audit asserts that every method in the catalogue has a grant rule and a class, that every project-scoped method has a scope rule, and that it inspected more than zero methods. |
| S5. C++ store and the gap operations | `documents.lifecycle.v1`, `assets.write.v1`, `projects.write.v1` in C++. `AppHost::call(method, json)` and `AppHost::supports(method)`, which route to the `Datastore` in process and to the wire in daemon mode. The exclusive-rename handoff and its recovery (4.8), the reconnect classes of 4.10 and the `documents.rename` event (7.1). Resolves the second review's G9, G10 and the rename part of G16. | `native/daemon/**`, `app_host.{h,cpp}`, `TimelineListController.cpp:299-313`, `:595`, `:672-674` (use `AppHost::call` and `supports`), `EntityLibrary.cpp` (local branch replaces the refusal at `:415`. On `outcome_unknown` from `assets.updateMetadata` it reads the row. Metadata equal to what it sent counts as applied, and it goes on to `projects.assignDocument` at `:488`.) | Oracle runs for `assets.updateMetadata`, `projects.assignDocument` and `assets.import` against a Node server on a copy of the folder. Metadata compare under two racing clients: one wins and one gets `conflict`. Import into a project folder on another volume. An import whose target name exists gets `in_use`. The daemon dies between file publication and the row, and between the row and the journal delete, and the next start leaves one file with one row or neither. A repeated import returns the first row. A daemon killed before publish answers `not_found` to the repeat, and the client reports `not_applied`. With a test hook that refuses the exclusive rename, an import uses the copy path, and recovery removes only a target whose size, time and hash match. A target that another process replaced after publish stays. A reader that refuses `nlink > 1` reads the target at every point of an import. `assets.replaceBytes` and `assets.updateMetadata` in flight at a daemon kill end with `outcome_unknown`, and the entity flow then files the entity once. `documents.rename` gives one `updated` event. An S5 client finds `projects.create` on a daemon with no `rows.write.v1`. |
| S7. Graph runner through the daemon | `rows.write.v1`, entity methods, `modelCall`, `models-daemon.mjs`, `__host.assets.localPath`, `--data-dir` on the standalone runner | `native/daemon/**`, `native/graph-runner/include/nodetool/graph_runner.h` (`HostOptions`), `native/graph-runner/guest/host/context.mjs`, new `models-daemon.mjs`, `native/graph-runner/src/main.cpp`, the app code that builds `HostOptions` | The guest model tests against a daemon fixture, embedded and standalone. A workflow run that saves a timeline gets `conflict` on a stale base. A run under a mini session is denied a kind outside its grants. `--models-db` on a served database is refused. An asset node reads bytes through the media service. |
| S6. Daemon by default | `Auto` means daemon. The `retire` frame with its version test and the upgrade handoff (6.5). Shared data folder (Q2). Resolves the second review's G8. | `app_host.cpp` (default), `native/timeline/src/app/startup/LocalDatastoreStartup.cpp:69`, `native/daemon/**` | Version skew: an old client with a new daemon, and the reverse. `retire` before `hello` from a client with no common protocol version. A `retire` whose `successorVersion` is not newer leaves the daemon running. Retire with a 15 s write in flight: no client starts a daemon before the lock is free, the upgrading client uses none of its five launches, and the new binary serves next. A third client starts no daemon during the 5 s wait. `tst_daemon_two_editors` with no environment variable set. |
| S8. Port reads, settings and saves | The C++ store serves `rows.*`, `settings.*`, then `documents.save` per kind | `native/daemon/**` | The oracle of 9.3 per method and per kind. The 5 MB timeline save against the targets of `architecture-review.md`, track F. |
| S9. No JavaScript in the daemon | Done but for the CI check. Remove the lane backend. Add `nodetool-migrate` in the parent-locked mode of section 8, and add it to both packages. | `native/daemon/**`, the packaging scripts. `native/datastore` stays for the migrator and for in-process tests. | The daemon binary links no QuickJS symbol, checked with `nm` in CI. A fresh folder is migrated by the helper while the daemon holds the lock, on macOS, Linux and Windows. The helper refuses to run when the holder record does not name its parent. The installed-app smoke test on a fresh folder. |
| S10. Remove the old paths | Port the project-folder transfer to daemon methods (7.6). Then delete `openModelRepository`, the timeline's in-process local mode default, `LocalOwner::InProcess` outside tests, and the full Node server from the timeline package. `BundledServer` stays as the starter of the provider sidecar (Q26), started at first use and not at launch. `scripts/stage-server.sh` stages the sidecar bundle and the Node binary in place of the `timeline` backend profile. The full server stays in the release until this step's tests pass. | `native/graph-runner/guest/host/models.mjs`, `models-documents.mjs`, `app_host.cpp`, `native/timeline/src/server/BundledServer.{h,cpp}` and its callers, `native/timeline/src/server/projectfolder/ProjectFolderState.cpp`, `native/timeline/scripts/stage-server.sh`, `native/timeline/scripts/package-*-with-server.sh`, `.github/workflows/native-timeline-release.yml` (`:129`, `:162` call the `with-server` scripts) | Existing suites. A project-folder transfer with no Node process. On the unpacked package: no full backend (`server.mjs`), no `.node` file and no SQLite driver under `backend/`. The installed app opens, edits and saves a project while no Node process runs. With the sidecar running, the installed app completes each tier 1 operation of [sidecar.md section 2](sidecar.md#2-what-the-timeline-asks-a-server-today), and the daemon still holds `writer.lock`. The installed-app smoke test. |

S1 files. New: `native/daemon/**` and a generator script for the migration
list header. Changed:

| Area | Files | Change |
|---|---|---|
| Folder roots (D13) | `native/graph-runner/include/nodetool/module_runtime.h`, `native/graph-runner/src/module_runtime.cpp`, `native/graph-runner/include/nodetool/graph_runner.h`, `native/graph-runner/src/host/files.cpp`, `native/graph-runner/src/host/folders.cpp` | `FolderRoots`, `ModuleGrants.dynamicFolders`, the `HostOptions` field, the root accessors. `paths.cpp` does not change. |
| Settled order (D12) | `module_runtime.h`, `module_runtime.cpp`, `packages/service-module/src/guest.ts`, `native/graph-runner/guest/modules/documents/entry.mjs` | A settled callback on `ModuleRuntime::start`, the host function `__host.report`, the `folderSource` grant, `afterCommitFailed` reports. |
| Read module | `native/graph-runner/guest/modules/reads/entry.mjs`, `native/graph-runner/guest/modules/reads/manifest.json`, the generated procedure list | `workspaces.folders`. `versions.list` when it is missing. |
| Refusal data (4.5) | `packages/document-services/src/save-rules.ts`, `refs.ts`, `module.ts`, `settings-module.ts` | `data` on the three refusals and in both `errorOf` functions. |
| Datastore | `native/datastore/include/nodetool/datastore/datastore.h`, `native/datastore/src/datastore.cpp`, `native/datastore/CMakeLists.txt` | Lock overloads. `migration_failed` on a lane that does not end. `WriteLane::callSettled`. The `dynamicFolders` option. The replay event at `:324`. Module generation leaves the `BUILD_TESTING` block at `CMakeLists.txt:42`. |
| Writer lock (D2) | `native/datastore/include/nodetool/datastore/writer_lock.h`, `native/datastore/src/writer_lock.cpp` | `database` and `draining` in the record, the `LockHolder` overload, a call that rewrites the record under the held lock. |
| Managed database exclusion | `native/graph-runner/src/host/sqlite.cpp` | Section 10. That this file holds every open path of the shim is unverified. |
| App host | `native/app-host/src/app_host.cpp`, `native/app-host/include/nodetool/app_host/app_host.h`, `native/app-host/CMakeLists.txt`, `native/app-host/tests/tst_app_host.cpp` | `openLocal` branch, `LocalOwner`. |
| Timeline | `native/timeline/src/app/startup/LocalDatastoreStartup.{h,cpp}`, `native/timeline/src/main.cpp`, `native/timeline/src/server/SaveCli.{h,cpp}` | Section 3. |
| Document editor | `native/document-editor/src/host/DocumentEditorHost.{h,cpp}`, `native/document-editor/preview/main.cpp`, `native/document-editor/CMakeLists.txt` | Section 3. |
| Package | `native/timeline/scripts/package-macos.sh`, `package-macos-with-server.sh`, `check-package-macos.sh`, `sign-macos.sh`, `.github/workflows/native-timeline-release.yml` | The daemon in `Contents/Helpers/`. `Contents/Resources/modules` holds `migrate.bin` for the helper, and `documents.bin` and `reads.bin` for the in-process store until S6. The daemon reads no module. The release builds with the `with-server` script (`native-timeline-release.yml:129-140`). That the signing loop at `sign-macos.sh:68-77` covers `Contents/Helpers/` is unverified, and the smoke test runs `codesign --verify` on the daemon. |
| Build and rules | `scripts/test-affected-native.mjs`, `.github/workflows/native-timeline.yml`, `native/AGENTS.md` | The new project and its tests. |

S1 tests:

| Test | Cases |
|---|---|
| `tst_daemon_two_editors` | Above. |
| `tst_daemon_roots` | A save into a folder with no workspace row answers success with an `afterCommit` record of step `file`, and `daemon.status` counts it. A row added after the daemon started is writable at the next save. A symlink that leaves a root is refused. `.nodetool/` stays reserved. No guest call changes the set. `replace` against `snapshot` under TSan. |
| `tst_daemon_wire` | Frame round trip, every bound at its limit and one past it in both directions, `headerLen` above `frameLen - 8`, a prefix delivered one byte at a time, two frames in one read, EOF inside a frame. |
| `tst_daemon_loopback` | Every S1 method. All four settings calls through `settings::module` and the pass-through `moduleCall()`. The golden fixtures of `tst_daemon_native_reads` check the `documents.load` envelope for each kind. |
| `tst_daemon_refusals` | Each row of the map in 4.5 through the public facade, with its `data`: `{stored, sent}`, `{refs}`, `{key}`, `{currentUpdatedAt}` and the unknown-field paths. |
| `tst_daemon_order` | Writes of mixed priority to one document keep their order. A second subscribed client sees response before event on the writer's connection. The project file holds the new bytes when the response arrives. A second write starts only after the first has settled. `settings.list` between two settings writes sees the first only. The run records the time of `workspaces.folders`. |
| `tst_daemon_feed` | A commit between load and watch arrives. A disconnect in the middle of a replay loses nothing. The baseline after an overflow. Two windows of one process edit one document and each sees the other's event. A second watcher that loaded before a commit and attaches after it gets one `Resync`. Two loads of one document keep the smaller cursor. A `prev` mismatch leaves one daemon subscription, counted in `daemon.status`. `Rows::watch` after `rows.list` gets no extra `Resync`. |
| `tst_daemon_backpressure` | One stalled reader with one active writer. A `cancel` at the credit limit. A timed-out id stays counted. Eight connections with large reads stay inside the global cap plus the stated overshoot. A limit set with `maxInboundBytes` below `maxPayloadBytes` is refused. |
| `tst_daemon_lifecycle` | 8 clients start at once and one daemon runs. Concurrent starts on a fresh, a behind and an incompatible database. A fresh and a behind database migrate through `nodetool-migrate`. A helper that fails or hangs gives `migration_failed`. A helper killed in the middle of a migration does not delay the next start. The helper refuses a wrong `--parent-locked`, another database and a caller that is not the holder's child. Idle exit. A start during a drain with a write in phase 3 launches no daemon and then gets a new one. A drain with a read in flight. A copy of folder A's live record in folder B. Two database filenames in one folder, decided with no `daemon.json`. Two spellings of one name in a fresh folder on a case-insensitive volume. A Node-held lock with a matching record, with no record, and with a stale record of a crashed server. The Node lock reader accepts the new record fields. |
| `tst_daemon_crash` | Kill the daemon before COMMIT and after it through the fault hook (9.3), then retry with the same `mutationId`. A lost reply with client B's write between A's two deliveries, for a save and for a setting. A crash after COMMIT whose client never returns leaves the state 6.4 names, and a replay repairs it. |
| `tst_daemon_client` | A callback that calls the client, `shutdown` from an IO-thread callback, the last reference released inside an IO-thread callback, deadlines, the last client leaves during a write, all under the rule 15 sanitizers. |
| `tst_app_host` | `localOpenServesAllServices` (`:75`) and `writerLockContentionFailsFast` (`:106`) split by mode. In process they keep their assertions. In daemon mode `holdsWriterLock()` is false, the second open succeeds, both hosts reach one daemon instance, and the lock is free after the idle exit. |
| Installed-app smoke test | Two processes of the packaged macOS app share one folder with no development path set. The daemon finds `nodetool-migrate` from its own location and passes `codesign --verify`. |

S1 resolves the second review's G1 to G7, G12, G14, the client part of G13 and
the stamp, discovery, signing and fault-hook parts of G16.

## 13. Decisions after review

| Question | Decision |
|---|---|
| Q1. QuickJS inside the daemon from S1 until S9 | Replaced by Q25. Accepted at first. The lane backend runs the TypeScript save rules in one process, the daemon. No JavaScript runs in the apps or travels on the wire. S9 stays the target. |
| Q2. The shared folder | Node's default data folder. Studio, Electron and native apps see the same data. `writer.lock` lets the Node server or the daemon own the folder, one at a time (D2). |
| Q3. Keychain items written by the timeline | The daemon keeps its master key in the store the native apps use, under the `ai.nodetool.native` access group on macOS (D9). A signed build confirms it in S3. The per-key provider entries are not read. |
| Q4. Secret names after a restart | Resolved by D9. The names come from `nodetool_secrets`. |
| Q5. The bundled Node server | The timeline's bundled full Node server is removed (S10). The daemon replaces it as the owner of local data. A provider sidecar that owns no data takes its place in the package (Q26). |
| Q8. The error in `goodbye` | Flat fields `{reason?, code?, message?, retryable?, data?}` (4.3). |
| Q9. Case folding of the database name | Unicode case, not only ASCII (4.1). `tst_daemon_wire` has the non-ASCII cases. |
| Q10. The bytes of the endpoint key input | `"<volume>\n<file>"` with no newline at the end (4.1). |
| Q11. Fields that may be `null` | `revision`, `schemaVersion` and an event's `projectId` (4.3). |
| Q12. Valid frames before a bad frame in one read | The decoder returns only the error and the connection closes (4.2). |
| Q13. Where `writer.lock` and `daemon.json` are | In `<dbDir>`, the database's folder (6.1). |
| Q14. Fault hooks (9.3) | The methods `test.crashBeforeCommit {mutationId}`, `test.crashAfterCommit {mutationId}`, `test.holdAfterCommit {ms}`, `test.dropNextReply {method}` and `test.breakChain {}` exist only in a build with `NODETOOL_DAEMON_TEST_HOOKS`, which is on with `BUILD_TESTING`. A release build answers `unsupported`. The C++ save store runs the crash and the hold after the commit and before phase 3 (`save_store.cpp`). |
| Q15. The `stop` subcommand | It calls `daemon.stop {}`. The daemon answers `{}` and runs 6.3 from step 1 with the reason `stop`. Any trusted session may call it. `SIGTERM` is not handled, so it has the result of a crash (6.4). |
| Q16. Refusal `data` in `core::Error` | `conflict` puts `currentUpdatedAt` in `subject` and `validation` fills `unknownFields`, as before. For every other code the `data` object travels as JSON text in `subject`, because `Error` has no data field. |
| Q17. Kind names on the wire | A document kind uses the name of `documentKindName`, so a sketch is `image_document`. The daemon maps it to the lane's `sketch` and maps event kinds back. Row kinds use the singular names of the change feed. |
| Q18. Launch results and the wait for the lock | Any start failure that 6.2 does not name is `failed {message}`, and the client reports `Internal`. A `lost_race` with `draining: true` does not count as one of the five launches. The client then reads the holder record every 200 ms for up to 75 s. The lock counts as free when the record is gone, names another instance, or names a process that no longer exists. |
| Q19. The save response and `daemon.status` | `documents.save` answers `{revision, projectId, replayed, afterCommit: [{step, message}]}`. `daemon.status` adds `afterCommitFailures`, the last 16 `afterCommit` records, `foldersReads`, `foldersReadMs`, `queuedBytes` and `maxQueuedBytes`. |
| Q20. A holder with no readable record | The daemon acquires again every 100 ms for up to 2 s. Such a holder wrote no record yet or left between the two steps of the acquire, so it names no owner. After 2 s the launch result is `busy`. |
| Q21. The end of a drain | Step 4 of 6.3 also waits for a read that runs on the C++ read store, so its client gets the answer. In step 5 a connection keeps its time while it takes bytes: the daemon closes it after 500 ms with no progress, and after 10 s in all. |
| Q22. Limits of `serve` | `serve` takes `--idle-timeout-ms`, `--max-payload-bytes`, `--max-requests`, `--max-inbound-bytes`, `--max-outbound-bytes`, `--event-queue`, `--global-cap-bytes`, `--global-resume-bytes`, `--global-small-bytes`, `--stall-timeout-ms`, `--write-wait-ms`, `--migrate-helper` and `--migrate-timeout-ms`. `--module-dir` is removed with the lane backend: the daemon loads no module. The defaults are the values of 4.7 and 6.3. The suites use the flags to reach the limits with small data. |
| Q23. A winner that starts slowly | A `lost_race` that names the same live instance as the `lost_race` before it does not count as one of the five launches. A daemon that migrates holds the lock and does not listen yet, so only `startTimeout` bounds the wait for one instance. |

| Q7. One master key for the daemon and a Node server on macOS | The daemon reads Node's keytar item in the login keychain (option B). The first read asks for a one-time "Always Allow". In a headless session with no answer, the daemon reports `unavailable` for `secrets.*` and does not create a second key. `SECRETS_MASTER_KEY` still overrides both. |
| Q24. Fallbacks | None. The daemon is the only owner of local data in the apps. `LocalOwner::InProcess` stays for tests only, `NODETOOL_DAEMON` is removed, and the timeline's bundled full Node server is removed. The provider sidecar of Q26 opens no database, so it is not an owner and not a fallback. When the daemon cannot start or answer, the app shows the error and does not open the data another way. A Node server that holds `writer.lock` stays a valid owner: the app then opens remote mode against it (section 3). |
| Q25. The native store | The daemon runs saves, reads and lifecycle in C++, with no QuickJS guest, as [the native store design](daemon-native-store.md) describes. It keeps structural validation from `nodetool_protocol`, project scope, the `user_id` filter, compare-and-set, idempotency, schema versions, kept revisions and project-file sync. It drops multi-user access, the attach check and ref sets (it deletes a saved document's ref sets), and semantic checks. This replaces Q1 and merges S8 and S9. |
| Q26. Provider calls and agent turns | They stay in TypeScript. The native packages ship a small Node process, the provider sidecar of [sidecar.md](sidecar.md). It owns no data: it opens no SQLite database and takes no `writer.lock`, and it reads keys and writes generated files as a daemon client. An app opens and edits a project with the sidecar stopped, and starts it when a feature needs it. Tier 1 serves `generate_media`, `generate_text`, `transcribe_audio`, `cancel_generation` and `lookup_generations` before S10, and replaces the C++ fal client of gap C13. Tier 2, the assistant turn, moves to the sidecar after milestone 1 (gate G1 of that document, decided O1). Local chat currently uses the Node child over stdio. [Step T9](sidecar.md#8-steps) replaces that transport and the [D24 guest design](host-interface-native.md) with the shared chat handler. The Electron app keeps the full server. The reasons, the rules for new daemon methods and the deferred simplification are in [architecture-learnings.md](architecture-learnings.md). |

Open:

| Question | Options |
|---|---|
| Q6. Repair after a crash between COMMIT and phase 3 when the client never returns (6.4) | Keep the server's behaviour, which this design does. Or let the daemon run phase 3 again at start for the `document_mutations` rows recorded since the previous start. The second option needs one new write procedure and no schema change, and it makes the daemon differ from the Node server. |


## 14. Review dispositions

Two external reviews examined this design. The first has findings F1 to F23.
The second has G1 to G17 and an audit of the first table. Their codes are not
the F codes of section 2.2 or the G codes of section 1.

| Review finding | Decision | Where |
|---|---|---|
| F1. Lock ownership from schema check to service start | Fixed, completed by G5 | 6.2, 6.3, 8, 11.1, S1 |
| F2. Discovery attaches to the wrong database | Fixed, completed by G4 | 4.1, 4.3, 6.1, 6.2, D2 |
| F3. Opt-in and tests miss the editor entry points | Fixed, completed by G3 | 2.2 (F8, F9), 3, S1 |
| F4. A save can leave the project file unchanged | Fixed, completed by G1 and G2 | 2.2 (F10, F11), D12, D13, S1 acceptance test |
| F5. Reconnect can undo a newer write | Fixed, completed by G9 | 4.10, `tst_daemon_crash`, S5 |
| F6. Start on demand can time out, and upgrade has no handoff | Fixed, completed by G4 and G8 | D2, 6.2, 6.5, S6 |
| F7. Cursor gap at first watch and in replay | Fixed, completed by G7 | 4.6, 7.7, 11.2 |
| F8. Response and write ordering | Fixed, completed by G2 and G6 | D12, 11.1 |
| F9. One writer identity per process | Fixed, stamp rule from G16 | 4.6, 7.1 |
| F10. Back-pressure blocks cancel, replies unbounded | Fixed, completed by G12 | 4.7 |
| F11. Settings and error contracts do not round-trip | Fixed, completed by G3 and G14 | 4.5, 7.3 |
| F12. Project grants need more than the dispatcher | Fixed, completed by G15 | 5.1, 5.4, 5.5, S4 |
| F13. Secret store incompatible with Node | Fixed for the row format. The shared master key on macOS is open (Q7). | D9, 7.4, S3 |
| F14. Windows client does not verify the server | Fixed | 4.1, 6.1, S2 |
| F15. Windows process and I/O lifetimes | Fixed, completed by G1 (Windows `folders`) and G13 | 6.2, 11.1, S2 |
| F16. Client shutdown re-entry and self-join, daemon drain | Fixed, completed by G2, G5 and G13 | 6.3, 11.1, 11.2 |
| F17. A later save does not repair a crash after commit | Fixed by a narrower guarantee. Q6 holds the alternative. | 6.4 |
| F18. Graph runner stays a second owner | Fixed | 10, step order S7 before S6 |
| F19. Parity gate cannot prove the cutover | Fixed, fault hook placed by G16 | 7.1, 9.3 |
| F20. File handoff has no recoverable boundary | Fixed, completed by G9 and G10 | 4.8, 4.10, 7.5, S5 |
| F21. Packaging and server removal lack an installed-app test | Fixed, completed by G3 and G16 | 6.2, 7.6, S1, S2, S9, S10 |
| F22. Two outcomes for an oversized payload | Fixed | 4.2 |
| F23. Capability advertisement for project creation | Fixed | 4.3, S5 |

| Second review finding | Decision | Where | Step |
|---|---|---|---|
| G1. The C++ `files` and `folders` confinement blocks D13 | Fixed. A daemon-owned root set that the capabilities read at each operation. | 2.2 (F10), D13, 11.1 | S1, Windows port in S2 |
| G2. `answerAtCommit` completes a write before phase 3 | Fixed. The token, the response and the events wait for `settled`. Phase 3 failures are structured. | 2.2 (F11), D12, 6.3, 7.1, 7.7 | S1 |
| G3. S1 cannot run its own tests | Fixed. Two headless entry points, a test that matches the kinds each editor saves, refusal data from the service modules. | 3, 4.5, 12 | S1 |
| G4. No `database` in `writer.lock`, unverified server record, path casing | Fixed. The endpoint names the folder, which replaces the suggested case normalization. | D2, 4.1, 6.1, 6.2 | S1 |
| G5. Migration lock handoff, read lane drain, inherited lock | Fixed | 6.2, 6.3, 8 | S1, child migrator in S9 |
| G6. Reads on the write lane | Fixed | D12, 7.1, 7.3 | S1 |
| G7. Cursor cache and shared subscriptions | Fixed | 4.6, 7.7 | S1 |
| G8. `retire` downgrade and drain race | Fixed. The `draining` holder state also covers the idle drain. | D2, 6.2, 6.3, 6.5 | Drain state in S1, `retire` in S6 |
| G9. Auto-resend of asset writes | Fixed. No durable `mutationId` for assets. The three methods do not repeat blindly. | 4.8, 4.10 | S5 |
| G10. Hard-link publish | Fixed. Exclusive rename, with a copy fallback. | 4.8 | S5 |
| G11. Login keychain lookup, secret contract rules | Fixed for the contract rules and the known names. The login keychain lookup is removed, not verified, by the decision of section 13. Its consequence is Q7. | D1, 7.4, D9, Q3, Q7 | S3 |
| G12. Back-pressure overrun | Fixed | 4.7 | S1 |
| G13. Thread and ownership omissions | Fixed | 7.4, 11.1, 11.2 | Client in S1, store threads and key loader in S3 |
| G14. `settings::module` needs an adapter | Fixed. Every settings body travels as payload, so no adapter exists. | D1, 7.3 | S1 |
| G15. Blanket scope rule, messages without a project | Fixed | 5.4 | S4 |
| G16. Rename event, stamp, module discovery and signing, fault hook | Fixed | 4.6, 6.2, 7.1, 9.3, 12 | S1, rename event in S5 |
| G17. Wrong citations | Fixed. Each listed citation was checked against the tree and corrected. | 2.1, 2.2, D2, 4.1, 4.6, 4.8, 7.4 | This revision |
