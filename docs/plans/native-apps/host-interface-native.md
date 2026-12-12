# Native C++ Host interface

This page specifies the C++ Host that native apps use to reach documents,
rows, media and model providers. The first consumer is the native timeline editor. It replaces
the C++ part of PR #8138 and amends the
[host interface proposal](host-interface.md). Nothing here is built.

Codes on this page: `F` is a verified fact, `D` a decision of this design,
`T` a performance target, `M` a migration step, `R` a risk, `Q` a question.
The four decisions agreed on 2026-12-02 in `host-interface.md` are written
`HI-D1` to `HI-D4`. Section 10 lists the ones this design changes. Those
changes need Matthias's approval.

[Service modules](service-modules.md) plans one manifest, loader and build for
the guests of sections 7.1 and 7.9.

Paths with `#8138:` are in the worktree `nodetool-host` on branch
`feat/host-interface-slice-1`. All other paths are on `main`.

## 1. Position

The proposal treats every Host operation as a JSON request and a JSON
response, served by the JavaScript guest (`host-interface.md` rule 8, HI-D1).
That shape fits node code. It does not fit a video editor, for three reasons.

1. A decoder needs a file it can seek in, not a byte stream behind JSON.
2. An editor holds a typed immutable document, not JSON strings in rows.
3. A list read must not wait for a running workflow job.

So the C++ Host has three data parts with different rules, and a fourth part
for provider runs (section 7.9, decided by Matthias on 2026-12-03).

| Part | Carries | Rate | Rule |
|---|---|---|---|
| Media | Encoded bytes of assets and files | Every packet read | A lease and a ranged reader on its open file. No JSON, no guest, no UI thread |
| Rows | Flat records: assets, summaries, projects, jobs | Lists and lookups | Generated structs. Read-only in the first version, through the server's own TypeScript read functions |
| Documents | Timeline, storyboard, script, image document, workflow | Open, and a save every few seconds | One typed value. Saved through one TypeScript service on every backend |
| Providers | Chat streams with tool calls, embeddings, generated media | A token every few milliseconds during a stream | The existing TypeScript provider classes in a QuickJS guest. The Host holds the keys and the network policy |

Decoded frames, audio samples and GPU textures are not part of the Host. They
stay in `native/timeline-player`.

## 2. Verified facts

All facts come from reading code and `gh pr view 8138`. Nothing was built or
run.

### 2.1 PR #8138

| # | Fact | Where |
|---|---|---|
| F1 | `TimelineSequenceRow.documentJson` reads a `document` key. The server response and the guest response are flat, so the field is always empty | `#8138: native/host/src/HostApi.cpp:197`, `packages/protocol/src/api-schemas/timeline.ts:3205-3235`, `native/graph-runner/guest/host/models-documents.mjs:39-41` |
| F2 | The guest's `TIMELINE_FIELDS` has no `music` and no `workingColorSpaceVersion`. The model has both. A guest save drops them. The same list is on `main` | `native/graph-runner/guest/host/models-documents.mjs:63-64`, `packages/models/src/timeline-sequence.ts:110,127` |
| F3 | The guest document code is a hand-written SQLite layer that "follows" the models. It has the `baseUpdatedAt` compare and none of the server's save rules | `native/graph-runner/guest/host/models-documents.mjs:1-4,363-368` |
| F4 | The server's save rules are in the HTTP package: the strict document schema (a save with an undeclared key is refused with `UNKNOWN_FIELDS` and the paths, and nothing is dropped), `source` protection, schema version, last writer, the attach rule, `publishSave`, version snapshots | `packages/websocket/src/trpc/routers/timeline.ts:600-747`, `packages/websocket/src/lib/document-refs.ts:238` |
| F5 | A list of timelines, scripts, storyboards or image documents fetches each row with its own `get` | `#8138: native/host/src/RemoteHostTransport.cpp:493,1131` |
| F6 | `normalizeAssetRow` erases `get_url`, `thumb_url`, `proxy_url` and `proxy_status`. The Host has no asset search. The server has one | `#8138: RemoteHostTransport.cpp:263-270`, `packages/websocket/src/trpc/routers/assets.ts:1674` |
| F7 | The runner's one worker takes one service call or one job and runs it to its end. A call queued while a job runs waits for that job | `#8138: native/graph-runner/src/graph_runner.cpp:510-568` |
| F8 | The server transport holds one fixed token. It has no authorizer, no instance proof and no sign-out abort | `#8138: RemoteHostTransport.cpp:62,709-711` |
| F9 | `HostClient` is UI thread only. Its remote `callSync` runs a nested `QEventLoop`. `cancelAllCalls` clears the pending map and never calls the callbacks | `#8138: native/host/src/HostClient.h:30`, `RemoteHostTransport.cpp:788`, `HostClient.cpp:406-418` |
| F10 | A change event is one collection name | `#8138: HostClient.h:119` |
| F11 | `nodetool_host` links `nodetool_graph_runner` as `PUBLIC` | `#8138: native/host/CMakeLists.txt:37` |
| F12 | `Host` exposes `db()` only. Rows carry `documentJson`, `metadataJson` and `rawJson` strings. Each decode parses the response and dumps it again | `#8138: native/host/include/nodetool/host.h:113,191,721`, `HostApi.cpp:157-216,313` |
| F13 | The PR changes 230 files and removes ManimGX in the same change. Ten CI checks fail, among them typecheck, TSan, and ASan with UBSan | `gh pr view 8138` |

### 2.2 The timeline's media path today

| # | Fact | Where |
|---|---|---|
| F14 | A decoder opens a path with `avformat_open_input`. One worker thread per source demuxes and decodes ahead. `frameAt` on the render thread never blocks | `native/timeline-player/src/preview/FfmpegSource.cpp:194`, `FfmpegSource.h:110-133` |
| F15 | Hardware frames reach QRhi with no copy on macOS (IOSurface as Metal textures), Windows and Linux | `native/timeline-player/src/preview/hw/HwInterop.h:7-16`, `LayerSource.h:62` |
| F16 | Decode-ahead is 8 frames or 0.25 s. At most 12 decoders are open. A clip opens its decoder 2 s before its start | `FrameRing.h:27-28`, `SourcePool.h:44-45` |
| F17 | `FrameCache` holds decoded frames for scrub under a 256 MB budget. It is a process-wide static and its key is the file path | `FrameCache.h:37,42`, `FrameCache.cpp:14-18`, `FfmpegSource.cpp:679` |
| F18 | `AssetCache` stores `<root>/<server>/<user>/<asset>/<variant>/<version>.<ext>`, resumes a partial file with `Range`, locks a variant folder across processes, evicts by LRU under 20 GiB and never evicts a leased file | `native/timeline-player/src/server/AssetCache.h:3-28,110` |
| F19 | `AssetCache::fetch` blocks until the whole file is in the cache. A timeline open calls it for each asset, one after the other, before the timeline exists | `AssetCache.h:118-122`, `ServerTimeline.cpp:400-470` |
| F20 | The cache has no path for a server on the same machine. Bytes that are already in the local asset folder are downloaded over loopback into a second copy | `ServerTimeline.cpp:400-423` (every fetch takes a URL) |
| F21 | Picture reads the proxy when it is ready and versioned, else the original. Audio always reads the original, because a proxy has no audio track | `ServerTimeline.h:7-15` |
| F22 | A lease is a `std::shared_ptr<const QString>`. Decoders receive leases as `std::shared_ptr<void>` | `AssetCache.h:65`, `FfmpegSource.h:119` |
| F23 | `ServerClient` blocks on a local event loop, one client per thread. It has the per-request authorizer, the sign-out abort and the instance proof for writes | `native/timeline-player/src/server/ServerClient.h:14-20,61-69,135-144` |
| F24 | `AutosaveController::saveNow` calls `ServerClient::mutate` on the UI thread. 34 source files in `native/timeline/src` start their own threads | `native/timeline/src/server/AutosaveController.cpp:912,994` |
| F25 | Other readers open files on their own: audio, thumbnails and waveforms (two files at once), scene detection | `timeline-player/src/audio/AudioSource.h:18-23`, `timeline/src/ui/MediaPreviews.h:17`, `timeline/src/scenedetect/ShotScan.cpp` |
| F26 | The timeline document is already a generated typed value: `Root = std::shared_ptr<const TimelineSequenceResponse>`, flat, with `extras` for unknown keys | `timeline-player/src/model/generated/TimelineSchema.h:9375-9378`, `timeline/docs/typed-document.md` D1 to D3 |
| F27 | The server's change message carries the event, `updatedAt` and document ops | `timeline/src/server/sync/ResourceChangeClient.h:49`, `packages/websocket/src/lib/resource-change-bus.ts:20,68` |

### 2.3 Shared pieces

| # | Fact | Where |
|---|---|---|
| F28 | Two Zod-to-C++ emitters share one walker: Qt with immer (timeline, node editor) and Qt-free with `nlohmann::json` (native game). Both have a `--check` drift mode | `packages/protocol/scripts/zod-cpp-ir.ts`, `zod-to-cpp.ts`, `zod-cpp-portable-emitter.ts`, `package.json:205-208` |
| F29 | The graph runner's media host opens resolved local paths under staging leases, as sessions on the CPU lane. The process lanes are FIFO with no priority | `native/graph-runner/src/host/media.cpp:1296-1306`, `src/kernel/host_lanes.h:4-6` |
| F30 | `@nodetool-ai/models` runs unchanged in the guest on the runner's SQLite | `native/graph-runner/README.md:181-183` |
| F31 | The audio device callback never locks, allocates or decodes. A separate worker decodes | `timeline-player/src/audio/AudioEngine.h:3-13` |
| F32 | No package takes a lock on the data folder. The only lock is the migration lock table. Searched: `packages/{websocket,server-core,server-minimal,models,config,database-sqlite}/src` | `packages/models/src/migrations/runner.ts:118-137,202` |
| F33 | The client sends an instance nonce and checks a proof header. No TypeScript file under `packages/` answers it. Only scratch test servers do. A server does not tell a client where its data folder is | `timeline-player/src/server/ServerIdentity/ServerIdentity.cpp:298-314`, `native/timeline/scripts/check-server-identity.mjs` |
| F34 | A proxy is a sidecar in the asset store: `<owner>/<id>_proxy.mp4` and a manifest. It is ready only while the manifest's `format` is current and its `source` equals `<size>:<mtime ms>` of the source file. Only a server in local mode makes proxies | `packages/websocket/src/lib/video-proxy.ts:25-36,85-87,204-212` |
| F35 | Asset reads apply rules that live in router code: key candidates for the file, external and project files, shared assets, project ownership and the Personal project | `packages/websocket/src/trpc/routers/assets.ts:177,501-535`, `packages/websocket/src/lib/asset-response.ts:120-145`, `packages/config/src/paths.ts:291` |
| F36 | The preview cache already reads through `avio_alloc_context` on its own open file, on POSIX and on Windows with `FILE_SHARE_DELETE`, with a 32 KiB buffer. Four other sites open a path: the decoder, the audio source, scene detection and the library duration probe | `timeline/src/ui/MediaPreviews.cpp:360-410,463`, `FfmpegSource.cpp:194`, `timeline-player/src/audio/AudioSource.cpp:106`, `timeline/src/scenedetect/ShotScan.cpp:44`, `timeline/src/assets/librarypreview/PreviewDuration.h:43` |
| F37 | A retired decoder gets 1,000 ms to end, 100 ms when stalled and 0 ms at shutdown. Then its thread is abandoned | `timeline-player/src/preview/SourcePool.cpp:75`, `FfmpegSource.h:166-170` |
| F38 | `/api/storage` sends `Last-Modified` and no `ETag`, and ignores `If-Match`. It calls `stat` on the path and then opens the path again to stream | `packages/websocket/src/storage-api.ts:290-382` |
| F39 | On file storage `get_url` has no version. S3 and Supabase URLs are signed for `SIGNED_URL_TTL`, 7 days, and one URL is reused for half of that | `packages/storage/src/url-builder.ts:54,147-165`, `packages/config/src/storage-config.ts:49` |
| F40 | Every asset of a named project is a file in the project folder, by default `~/NodeTool/<project>`, outside the data folder. A linked asset stays at its external path | `docs/workspaces.md`, `packages/asset-services/src/external-asset-lookup.ts:1-24` |
| F41 | `storage.localPaths` already answers the path, size and mtime of up to 200 references, project and linked files included, on a local server with file storage. It applies the `/api/storage` read rules | `packages/websocket/src/trpc/routers/storage.ts:151-180`, `packages/protocol/src/api-schemas/storage.ts:54-95` |
| F42 | `AccountSession::authorizeRequest` can call the token endpoint before it returns. `AccountSession::accountId()` is stable across refreshes | `native/account/include/nodetool/account/account_session.h:109-145,192` |
| F43 | `userKey` hashes the fixed token. For a cloud timeline that token is the access token at launch, so a new token names a new cache folder | `timeline-player/src/server/ServerClient.cpp:85-89`, `timeline/src/main.cpp:973,988` |
| F44 | `timeline.update` runs `checkAttach` before its write and `publishSave` after it. `updateFieldsIfUnchanged` itself writes the project file and notifies the observer. The snapshot runs after the write, can fail without failing the save, and its cadence is a map in process memory | `packages/websocket/src/trpc/routers/timeline.ts:373,607-747`, `packages/models/src/timeline-sequence.ts:703-786` |
| F45 | `withTransaction` runs several model writes in one transaction on both dialects. On SQLite its body may await only database calls. It needs `AsyncLocalStorage`, which the guest declares unavailable | `packages/models/src/db.ts:264-345`, `native/graph-runner/guest/module-contract.mjs:466-468` |
| F46 | A change message carries no writer and no schema version. A name-only save leaves the row's `last_writer_instance` as it was. The stored value is `<userId>:<instance>` | `packages/websocket/src/lib/resource-change-bus.ts:46-75`, `trpc/routers/timeline.ts:696`, `lib/document-save-rules.ts:71-76` |
| F47 | A finished proxy writes files and publishes no change | `packages/websocket/src/lib/video-proxy.ts:500-573` |
| F48 | The `/ws` client of the timeline also sends `set_open_project` and receives `workspacefile` and `documentfile` pushes | `timeline/src/server/sync/ResourceChangeClient.h:16-60` |
| F49 | `GraphRunner` always starts one worker thread. `inlineHostJobs` runs host jobs on that thread. It has no read-only SQLite option, and nothing in `native/graph-runner/src` calls `sqlite3_interrupt` | `#8138: graph_runner.cpp:265-272`, `graph_runner.h:177-180`, `src/host/sqlite.cpp:375-400` |
| F50 | A `package://` file is downloaded from `/api/assets/packages/` as variant `package`, with a version from its response headers | `timeline-player/src/server/ServerTimeline.cpp:364-387` |
| F51 | A save's file sync writes the row it was given, under the folder lock, and does not read the row again. The lock also works between processes. The module creates an `AsyncLocalStorage` when it loads | `packages/project-services/src/document-file-sync.ts:609,663-745,950-985`, `packages/asset-services/src/project-asset.ts:188-256` |
| F52 | A document delete removes its grants before the row, in one transaction. A change with no owner goes to every connection | `packages/models/src/deleted-document.ts:270-307`, `packages/websocket/src/websocket-client-session.ts:1403-1410` |
| F53 | `data_version` moves once for any number of foreign commits between two reads. Measured with two WAL connections: a logged write alone, and a logged write with an unlogged delete, both moved it from 2 to 3 with the same log rows. A SQLite trigger logged a delete from another connection | Reproduction of 2026-12-02, SQLite of Python |
| F54 | Six routers call `Project.migrateToPersonal`, and `assets.search` calls it inside a query. It can insert the Personal project and runs `UPDATE` statements. Under `query_only` an `UPDATE` with no match fails (measured) | `packages/models/src/project.ts:369-430`, `packages/websocket/src/trpc/routers/assets.ts:1681-1691` |
| F55 | The instance proof is an HMAC of the nonce alone, in `x-nodetool-instance-proof` on `/ready`. Any other value is `WRONG_SERVER` | `timeline-player/src/server/ServerIdentity/ServerIdentity.cpp:296-326` |
| F56 | `--bench` measures `render()`, GPU time, present intervals and held frames. It measures no decode rate | `timeline/docs/DESIGN.md:600-616` |

### 2.4 Provider runs in QuickJS

The experiment is on branch `exp/quickjs-providers-all`, in
`experiments/quickjs-providers/`. `REPORT` below is its `REPORT.md`. Its HTTP
cases ran against a fake server on loopback.

| # | Fact | Where |
|---|---|---|
| F57 | 62 of 62 HTTP and pure-JS provider classes run in QuickJS-ng v0.18.0 with output parity against Node: 39 chat, 4 embedding, 18 media, audio, video, 3D, speech recognition and MCP, and the fake. 49 ran with no source change. Chat cases cover streaming, streaming tool calls, cancel, 429 retries and two auth modes | `REPORT` sections 1 and 2 |
| F58 | The other 13 needed four Node-only fixes: unguarded `process.env`, `Buffer`, static `node:crypto` and `node:zlib`, and `loadPackageAssetJson` with `timer.unref()`. The fixes are commit `44c69f326e` of the experiment branch. That commit is not on `main` and not in this tree. PR #8129, the 4-vendor experiment, is | `REPORT` section 1, `git merge-base --is-ancestor`, `packages/runtime/src/providers/bedrock-transport.ts:10-11`, `vgenv-provider.ts:1` |
| F59 | The guest needs Web APIs that the graph runner does not have: `AbortController`, `ReadableStream`, `WritableStream`, `TransformStream`, `Blob`, `FormData`, a streaming `fetch` and `crypto.randomUUID`. The experiment adds them in C++, about 6,900 lines, with no guest polyfill. Runs under ASan, UBSan and `leaks` found nothing | `REPORT` sections 3 and 4, `experiments/quickjs-providers/host/` |
| F60 | The graph runner's guest `fetch` resolves a whole body. Its native HTTP job is a GET with a 512 MiB body limit | `native/graph-runner/src/host/sandbox_builtins.h:1153-1237`, `src/host/http.h:34-70` |
| F61 | A bundle of all 66 HTTP, subprocess and pure-JS providers is 4,378.7 KiB. It loads from source in 483 ms and peaks at 130.39 MiB of guest heap. `protocol` and `config` alone take 294.5 ms and 104.61 MiB of that. Bytecode load was not measured | `REPORT` section 4 |
| F62 | Time to first chunk in the guest was 0.72 to 18.34 ms against loopback. A cancel ended the stream and the fake server saw its socket close | `REPORT` section 2, cases C3 and C5 |
| F63 | The experiment's `fetch` has no URL policy. curl follows up to 5 redirects with no check per hop. Headers are injected by origin. `CURLOPT_FORBID_REUSE` gives each request a new connection | `experiments/quickjs-providers/host/fetch_client.cpp:222-290` |
| F64 | 12 providers load but cannot run on `fetch` alone: 4 spawn a program (`claude_agent_sdk`, `antigravity`, `copilot`, `stable_diffusion_cpp`), 4 drive a browser tab through the extension (`dreamina`, `chatgpt`, `gemini_web`, `google_flow`), and 4 need a native addon or Python (`node_llama_cpp`, `whisper_cpp`, `transformers_js`, `python`). `claude_agent_sdk` ran live through a spawn primitive with an executable allowlist | `REPORT` sections 1 and 5 |
| F65 | Not tested: live vendor endpoints, OAuth and service-account signing, concurrent streams in one runtime, multi-megabyte bodies, and bytecode load | `REPORT` section 7 |
| F66 | `native/graph-runner` already has the `safeFetch` policy in C++: https only, the shared address table, every redirect hop checked, and a check of each connection's address | `native/graph-runner/src/host/http.h:1-50`, `docs/url-egress-inventory.md` "One address table" |
| F67 | Fixed provider hosts are exempt from address screening. Their credential must never reach a URL that is not fixed. A configured base URL, such as the custom OpenAI-compatible provider's, is the operator's choice, and loopback is allowed on a local install | `docs/url-egress-inventory.md` "Exemptions", row "custom OpenAI-compatible provider" |
| F68 | Provider keys are encrypted rows of the `Secret` model. `getSecret` reads environment, cache, database, environment. The master key is in the OS keychain through keytar. `KeychainStore` in `native/account` reads and writes the same items as keytar | `packages/models/src/secret-helper.ts:1-22`, `packages/security/src/master-key.ts:4-24`, `native/account/include/nodetool/account/keychain_store.h:1-10` |
| F69 | The provider registry declares each key name with an empty value and asks `getSecret` when it creates a provider | `packages/runtime/src/providers/index.ts:654-670` |
| F70 | The runner's provider jobs (`callEndpoint`, `uploadMedia`, `downloadMedia`) need a workflow run in progress and are stamped with it | `native/graph-runner/src/provider_jobs.cpp:21-45` |
| F71 | Chat messages have Zod schemas in `protocol`. The stream items (`Chunk`, `ToolCall`, `ProviderStop` and others) are TypeScript types only | `packages/protocol/src/messages.ts`, `packages/runtime/src/providers/types.ts:1084-1089` |

## 3. Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | The Host has three stores: `MediaStore`, `Rows`, `Documents`. Each has its own data path | Section 1 |
| D2 | A reader of media gets a `MediaLease` and reads through its `ByteReader`, for complete and incomplete entries alike. No reader opens a path a second time. Every successful read through a lease returns bytes from the single revision acquired | F14, F19, F36, section 4.1 |
| D3 | Local bytes are read in place. The Host copies a file only when it comes from another machine | F20 |
| D4 | Opening a document never waits for media. Each clip gets its lease when its bytes can be read | F19 |
| D5 | Rows are generated structs from the Zod response schemas. No hand-written row and no JSON string member. Rows are read-only in the first version | F12, F28, section 7.4 |
| D6 | A document is one typed value in the shape of its response schema. The Host does not model a `document` sub-key | F1, F26 |
| D7 | Every document write runs one TypeScript function in `packages/document-services`. The tRPC router and the local write guest both call it. C++ holds no write SQL | F2, F3, F4 |
| D8 | Local calls run in two service guests that never take jobs: one for reads on a read-only connection, one for writes. C++ holds no SQL for rows or documents in the first version | F7, F30, F35 |
| D9 | Every operation returns an `Op<T>`. A worker calls `wait(stop)`. The UI thread calls `then(receiver, callback)`. No Host call blocks the UI, render or audio threads | F9, F24 |
| D10 | The Host owns four lanes with three priorities, and two provider lanes when its grants name a provider capability (D20). Decoder threads stay in `SourcePool` | F16, F29 |
| D11 | A change names the kind, the row id, the event, the new revision, the writer and the ops | F10, F27 |
| D12 | The server backend is built from `ServerClient`'s wire code and `AssetCache`. `RemoteHostTransport` is dropped | F8, F18, F23 |
| D13 | The core target is C++20 with no Qt, no QuickJS and no JSON library in its headers | F11 |
| D14 | Every document mutation records a durable `change_log` entry in the same SQLite transaction so a running local server observes every committed write without taking exclusive ownership. A probe for an older local server runs before local writes are enabled. The rest of R10 is accepted | Section 7.5 |
| D15 | A list returns summary rows from one query. It never fetches bodies | F5 |
| D16 | Code on a Host lane never waits on the Host. The lanes form one order: caller, then read, write or work, then net | Section 6.2 |
| D17 | Media in place needs a proof that the app and the server run on one file system. A loopback address is no proof. After the proof, the app opens the paths of `storage.localPaths` | F33, F40, F41, section 7.3 |
| D18 | A cache entry belongs to a server and an account. The account part is the account id, never a token that rotates | F42, F43, section 4.6 |
| D19 | Provider runs are part of the Host, as a fourth part `Providers`. On the local and fake backends, and standalone, a provider guest runs the existing TypeScript provider classes in QuickJS. No C++ client per vendor | Decision of 2026-12-03, F57, `full-plan.md` section 6 option O1 |
| D20 | The provider guest has its own lane and its own network thread. It never shares a runtime with the read or write guest | F61, section 7.9 |
| D21 | The guest never holds an API key. The Host adds the key to the requests to the provider's own origins. A provider that must sign with the key is not offered in the first version | F62 (C7), F63, F67 |
| D22 | Every guest request runs under the `safeFetch` policy of F66, except to an origin on the provider's allowlist. The 12 providers of F64 are not offered in the first version | F64, F66, F67 |
| D23 | On the server backend, `Providers` calls the server. The guest does not run there | F68, section 7.9 |
| D24 | The chat agent loop (`processChat` and the agents tools) runs in the provider guest, and the guest runs the tools. The app shows tool rows and approvals. One tool router stays in TypeScript. Replaced at step T9 of [sidecar.md](sidecar.md#8-steps), when the Node sidecar serves `chat_message`. | Agent loop spike, `native/graph-runner/guest/spikes/agent-loop/FINDINGS.md` |
| D25 | Token counts are an estimate: UTF-8 bytes divided by 4 plus fixed costs for non-text parts. A count that the vendor reports replaces the estimate for the messages it covers. Thresholds keep a 10% margin. No BPE tokenizer runs in the guest | Agent loop spike: `js-tiktoken` is 12 to 17 times slower in QuickJS |
| D26 | Each Host part is its own CMake library with its own `tst_*` tests and a fake: `nodetool_host_secrets`, `nodetool_host_settings`, `nodetool_host_runs` and the others of section 8.6. A library depends on `nodetool_host_core` and on no sibling backend. An app links only the parts it uses. Small parts compose and test alone faster than one Host library | Decision of 2026-12-03. The cache, providers and server libraries already work this way (section 8.6) |
| D27 | `Rows` moves from `LocalHost` onto the core `Host` as `Host::rows()`, with server and fake implementations. Row writes go through modules (`service-modules.md` section 7.1), never C++ SQL | `local/host.h:48`. `host.h:24-31` has no `rows()` |
| D28 | `Host::secrets()`: `list` (names and `configured`, never values), `set`, `remove` and `check`. Values go in and never come out to the app. Local: `KeychainSecretStore` reads and writes the keychain item of section 7.9, and reads the `Secret` rows (Q8). Server: `settings.secrets.*`. `check` runs the vendor check on the provider guest | The local chat reads keys only from environment variables (`native/chat/src/HostProviderChatBackend.cpp:96`) |
| D29 | `Host::settings()`: typed get and set of `Setting` rows and the tool rules, through the `settings` module. "Always allow" is one tool rule and lasts across restarts | The local chat keeps approvals in memory and treats `allow_always` as `allow` (`HostProviderChatBackend.cpp:349`) |
| D30 | Asset writes (M14): import a file, save a generated result, update metadata. A child process that must read media, such as an export or a plugin host, gets a read-only path to a pinned, complete cache entry. The parent holds the lease until the child exits | Rule 4 of `host-interface.md` still holds in-process. A child cannot take a `ByteReader` |
| D31 | `Host::runs()`: start a workflow run in a `nodetool-graph-runner` process, stream its events, cancel it, list and read runs and jobs. Server backend: `jobs.*`, `runs.*` and `/ws` | The node editor runs workflows only over the server `/ws` |
| D32 | `Host::generations()`: list, get, await and cancel media generations. A local generation writes its record in the same `Prediction` row shape as the server | `timeline/src/ActivityController.cpp:99-142` calls `generations.*` over tRPC |
| D33 | `Host::files()`: list, read and write in granted project folders and media roots, through `Workspace` semantics, plus fonts, bundled examples, storage retention, vector collections and the catalog of models, nodes and packs. Each is a library of D26 | The routers of `service-modules.md` section 12 with kind `H` |
| D34 | CI builds and tests per component. Each D26 library is a CMake project with its own `ctest` tests, and `test-affected-native.mjs` knows its dependencies (`dependsOn`). A change builds and tests the changed component and the components that depend on it, never the whole tree. `native/host/cache`, `local`, `providers` and `server` join CI as projects: today no workflow and no `test:affected:native` rule builds them. A change to `host/core` selects every Host component, and a change to `host/providers` selects providers and the chat app | Decision of 2026-12-03. Today `native-graph-runner.yml` builds only `native/host` (the top project) on any change under `native/host/**` |

## 4. Media

### 4.1 Cases

| Case | `acquire` does | The reader reads |
|---|---|---|
| Local file under a granted root | Opens the file, reads its identity | The file in place |
| Asset of a local or proven server (section 7.3), in the asset store, a project folder or at a linked path | Resolves the asset to files, opens the chosen one | That file in place |
| `package://` file | Local: opens it under the package folder, as `packageAssetsDir` does. Server: as a server asset, variant `Package` (F50) | The package file in place, or the cache file |
| Server asset in the cache | Resolves the asset, opens the cache file, pins it | The cache file |
| Server asset not yet complete | The same, then returns at once | The sparse part file, with chunks fetched on demand |

**Resolution.** The file of an asset follows rules in TypeScript (F35). So
the store asks the backend once per asset version: the local read guest, or
`assets.get` on a server. Callers pre-resolve all clips of a document in one
batch call via `MediaStore::resolve(refs)` before playback starts. The answer
names the original, the proxy and the thumbnail with their sizes, versions
and URLs, and after the proof of section 7.3 also their local paths and
mtimes (F41). A missing or offline asset does not fail the batch. Its error is
kept for that asset, and `acquire` returns it. The store keeps
each resolved entry in memory keyed by `assetId` alongside its `updated_at`
and proxy state, and invalidates it when `Rows` receives a `Change` for
`Kind::Asset` (or on `Resync`, or on a size or validator mismatch in
`acquire`). A lookup during playback or scrub reads that memory only.

**Revision invariant.** Every successful `ByteReader::read` through a
`MediaLease` returns bytes from the single media revision acquired when that
lease was opened. A lease never splices bytes from two revisions.

**One open.** `acquire` opens the file once and the lease owns the
descriptor. Every read is a positional read on that descriptor (`pread`, or
`ReadFile` with an `OVERLAPPED` offset on a handle opened with
`FILE_FLAG_OVERLAPPED` and
`FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`). On Windows each
`ByteReader` has its own event, so two readers of one lease read at the same
time, and a stop calls `CancelIoEx`. A handle without that flag also reads
from the given offset, but it serves one read at a time. No reader opens
the path again, so a file that another process replaces by atomic rename or
deletes cannot change under a reader. `acquire` records the opened file's
identity (device and inode, or Windows file ID, plus size and mtime) and
compares the opened size with the resolved size. On a mismatch, the store
drops its cached resolution for that asset and resolves once more, failing
with `Corrupt` if the mismatch persists. The invariant does not cover a program
that rewrites bytes of an open file in place.

### 4.2 Copies

- Local case: the kernel page cache to the demuxer buffer, once per buffer
  fill. FFmpeg's own file protocol makes the same copy. No file copy, no
  HTTP.
- Server case: the network to the cache file once, then as local.
- Hardware decode: no copy from decoder to texture (F15, unchanged).
- Software decode: one upload per shown frame (unchanged).

### 4.3 Partial entries

The part file is sparse and has the final size. It separates bytes readable
by the current process from blocks safe to reuse after a crash, and enforces
the single-revision invariant of section 4.1 on every range response.

**Transfer budget (20 Mbit/s, 50 ms RTT).** At 20 Mbit/s (2,500,000 B/s,
about 2.38 MiB/s), one 2 MiB (2,097,152 B) chunk takes 839 ms on the wire
before adding the 50 ms round trip (889 ms total), and two 2 MiB chunks for
a trailing MP4 `moov` index take 1,728 to 1,778 ms. Waiting for a full 2 MiB
chunk cannot hit the 800 ms first-frame target (T5).

**Startup and steady-state read policy.**

- Durable block size is 256 KiB (105 ms wire time at 20 Mbit/s, 5 KiB bitmap
  for a 10 GiB file).
- Cold start and uncached seeks request a 256 KiB range at `Interactive`
  priority (50 ms RTT + 105 ms = 155 ms complete, first 64 KiB readable in
  about 76 ms). A trailing-`moov` MP4 reads `ftyp` from the first 64 KiB,
  seeks to EOF for a 256 KiB tail range, then fetches the first 256 KiB of
  `mdat` (about 386 ms total network time, leaving headroom for decode under
  the 800 ms T5 budget).
- Once a reader makes two sequential reads in file order, read-ahead requests
  2 MiB (eight 256 KiB blocks) per range, keeping 8 MiB ahead of the read
  position at `Default` priority. A seek cancels read-ahead that is no longer
  ahead, keeping any 256 KiB blocks already completed.
- Fill: remaining blocks arrive in 2 MiB ranges at `Background` priority,
  nearest to the last read first.
- Limits: 6 range requests at once for the store, 2 for one reader.

**In-process readability vs. crash-safe persistence.**

- **Current process:** as network buffers (up to 64 KiB) arrive from a
  validated range response, the work lane writes them at their offset in the
  part file and advances an in-memory readable frontier
  `[rangeStart, receivedEnd)`. `ByteReader::read` returns bytes with `pread`
  as soon as the requested offset is inside a completed block or an in-flight
  readable frontier, without waiting for the full range to finish. For a
  missing byte it queues a 256 KiB `Interactive` request and waits on a
  condition variable with the stop token.
- **After a crash:** the sidecar bitmap marks only complete 256 KiB blocks
  that are durable on disk. Before writing the bitmap (at most once per
  second and at completion), the work lane calls `fsync` (`F_FULLFSYNC` on
  macOS, `FlushFileBuffers` on Windows) on the part file covering all newly
  completed blocks, then writes the bitmap (header magic, validator, total
  size, block size, and CRC32) to `<part>.bitmap.tmp`, calls `fsync` on the
  temp file, and atomically renames it over `<part>.bitmap`. On startup
  recovery, a missing, truncated, or CRC-invalid bitmap, or one whose
  validator or total size disagrees, discards unrecorded blocks so recovery
  never serves an unwritten or zero-filled block.
- When all blocks are present and the total size matches, the work lane syncs
  the part file and renames it into place (the F18 rule). Open readers keep
  their descriptor, so a decoder does not reopen. On Windows the write handle
  also has `FILE_SHARE_DELETE`. The version is in the final name, so a final
  file that is already there is the same bytes: the store drops its part file
  and treats the entry as promoted. When a rename fails because another
  program holds the file, the entry stays readable under its part name, and
  the store tries again when the last lease closes and at the next start.

**Remote representation identity and validation.**

- The first response establishes a strong representation validator: a strong
  `ETag` (never a weak `W/` tag) paired with exact `total` from
  `Content-Range: bytes start-end/total`, or an immutable content-versioned
  URL paired with exact `total` and `Last-Modified`.
- `/api/storage` gains that validator in M3 (F38): a strong `ETag` from size,
  `mtimeNs`, `ctimeNs` and inode, `If-Match` with `412`, and `ETag` in
  `Access-Control-Expose-Headers`. The route opens the file once and takes the
  `ETag`, the size and the bytes from that handle. The change also covers
  external files. Without it every original on a file-storage server falls
  back to a single stream and T5 fails for originals.
- A signed URL can expire while its entry is incomplete (F39). On `401` or
  `403` from a URL that is not on the server's origin, the store resolves the
  asset again and continues the entry only when the new response has the same
  strong validator and total. Otherwise the entry is superseded. A second
  refusal of a fresh URL is `Unauthorized`.
- If the server provides neither a strong `ETag` nor an immutable versioned
  URL, ranged partial reads are disallowed for that entry. The store falls
  back to one uninterrupted sequential download into a temporary file,
  serving bytes only from that single stream so two requests can never splice
  two revisions.
- Every subsequent `Range` request sends `If-Match: <strong ETag>` when a
  strong `ETag` is present (so a changed source fails fast with `412` instead
  of sending a full `200` body), and `Accept-Encoding: identity`.
- **Checks before any byte is exposed:** status `206`, the exact
  `Content-Range` (`start`, `end`, `total`), the exact validator match, and a
  `Content-Length` equal to the range. The headers give all of these.
- **Check at the end of the body:** the byte count. It cannot happen earlier,
  so a received prefix is readable before it. A short body keeps its received
  bytes, which carry the validator, and the rest is requested again. Bytes
  after the range end are dropped, and the entry is superseded.
- **A `200` with the entry's validator and total, or a first `200`** means
  that the server ignores `Range`. It is not a revision change. The entry
  becomes sequential: the store keeps its completed blocks, reads this one
  body from byte 0, cancels the other range requests, and sends no further
  ranges for the entry. The origin is marked as sequential for the process, so
  `acquire` starts the next entry with one stream and the same request does
  not repeat. A sequential entry serves a seek when the stream reaches it.
- On any validator change (`412`, `416`, a changed `ETag` or `total`, a
  dropped strong `ETag`, or a `200` with another or no validator for an entry
  that has bytes), the store marks the partial entry superseded, cancels all
  remaining range requests for it, removes it from future `acquire` lookups,
  drops the cached asset resolution, and lets subsequent `acquire` calls start
  a fresh entry for the new revision.
- **Existing readers on source change or abort:** a `ByteReader` bound to the
  superseded lease is never switched to the new revision. Already-present
  bytes in its open descriptor still belong to the acquired revision and may
  be read. Any read needing an unpresent byte wakes immediately and returns
  `Error{Errc::Conflict, /*subject=*/cacheKey, /*retryable=*/true}` so the
  caller drops the old lease and re-acquires the new revision. On sign-out,
  permanent HTTP failure, or lost network, blocked `ByteReader::read` calls
  wake immediately with `SignedOut`, `NotFound`, `Unauthorized`, or `Offline`.
- **Sparse support and cross-process partial entries:** the cache probes
  sparse-file support (calling `FSCTL_SET_SPARSE` on Windows) once when
  opening the cache root rather than waiting for a multi-gigabyte zero-fill
  write to stall. When multiple native apps share one 20 GiB cache root
  (Q5), completed entries are shared across processes via the F18 lock. For
  an incomplete entry whose variant folder is locked by another process, the
  second process does not block on the lock and does not write to the first
  process's part file. It streams into its own per-process part file and
  promotes on completion only if the completed file is not already in place.

### 4.4 One I/O adapter

`timeline-player` gets one helper, `LeaseIo`: an `AVIOContext` whose read
callback calls `ByteReader::read` and whose seek callback sets the offset or
returns the size. It is the code of `InputIo` in `MediaPreviews.cpp` (F36),
moved and pointed at a reader. All five sites of F36 use it, so none calls
`avformat_open_input` with a path. Its buffer is 64 KiB. T3 measures the
cost against a path open. A complete entry uses the same adapter. Its reads
never wait.

The decoder's interrupt callback (`FfmpegSource.h:204`) and the stop token
end a blocked read. A decoder that waits for bytes shows its held frame, as
it does today while it seeks (F14). A still image reads its bytes through
the reader and decodes from memory.

### 4.5 Variant choice

`MediaRequest::use` selects the variant. The store applies the F21 rule, so no
app repeats it.

| Use | Variant |
|---|---|
| `Picture` | The proxy when it is ready. Else the original |
| `Audio` | The proxy when it is ready and carries an audio track (or an audio proxy sidecar exists). Else the original (F21 fallback for legacy audio-less proxies and audio-only assets) |
| `Thumbnail` | The server's thumbnail image when there is one. Else as `Picture` |
| `Export` | The original. `acquire` resolves and pins immediately so the exporter gets `cacheKey()` to track `MediaProgress`, then awaits `lease.whenComplete()` (failing with the asset id if completion fails) |

Reading remote audio from an interleaved high-bitrate original (such as 4K
or ProRes) pulls full video packets across the network just to decode a 192
kbps audio stream, starving `Interactive` picture chunks on a 20 Mbit/s
link. Server proxies should therefore carry an audio track (or paired audio
sidecar) while export keeps reading the original (Q4).

Ready has one meaning on every backend. Over HTTP it is `proxy_status` `ready`
with a versioned `proxy_url` (F21). The resolution payload adds the proxy's size
and, after Q4, an audio flag from the manifest. In a local folder the read guest
applies the manifest rule of F34 in TypeScript, and `acquire` checks the source
file's size and mtime against the resolved values once more. On a proven server,
the server has already evaluated F34. `storage.localPaths` answers the proxy's
path, size and mtime for its `proxy_url`, and `acquire` compares the opened file
with them, with no local read guest. The in-process host makes no proxies in the
first version, because the encoder is server code (F34). A folder that no server
has touched plays originals.

A server that finishes a proxy publishes no change today (F47). M2 adds an
`Updated` notification for that asset on `/ws`, with `updated_at` unchanged,
and M6 adds the `change_log` row. Until M6 a local app sees the proxy at its
next resolution. `MediaStore` invalidates its cached
resolution for that asset on that change, and a source switches to the new
variant at its next seek while paused, never during playback.

### 4.6 Leases and eviction

- A lease pins one cache entry keyed by `(serverKey, userKey, asset, variant,
  revision)` where `revision` includes the strong validator or local file
  identity. `serverKey` is the F18 origin key. `userKey` is a hash of the
  account id for an account session, a hash of the token for a fixed token,
  and `1` on loopback with neither (D18). `ServerOptions::accountKey` supplies
  it, and no access token is part of it. Entries under an old token hash (F43)
  are not migrated, and the LRU removes them. `clone()`
  adds a pin. The destructor removes it. This replaces `std::shared_ptr<void>`
  (F22).
- A superseded partial entry stays pinned only for existing lease holders
  until they release it and is never returned to a new `acquire`.
- Eviction is LRU under the budget, 20 GiB by default. It never removes a
  pinned entry or an entry whose folder another process holds locked (F18). A
  partial entry counts the durable blocks it has.
- Local entries are not in the cache and are never evicted.
- `cacheKey()` names the whole key, with server and account. `FrameCache` uses
  it as its key in place of the path, so a replaced file (even with the same
  size) cannot return old frames (F17).

### 4.7 What stays and what changes

| Code | Verdict |
|---|---|
| `FfmpegDecoder`, `FrameRing`, the frame pick rules, the hardware interop, `SourcePool`'s cap, pre-roll, retire thread and watchdog | Right. They take a lease in place of a path |
| `FrameCache` | Right in its rules. Wrong as a static (native rule 14) and in its key. It becomes a member of the object that owns `SourcePool` |
| `AssetCache` layout, versions, resume checks, lock file, eviction | Right. The code moves to `native/host` and gains chunked partial entries |
| `AssetCache::fetch` as the only entry, and the loop in `openServerTimeline` | Wrong (F19). Replaced by `acquire` per clip |
| The proxy rule in `ServerTimeline.cpp` | Right. It moves into the store |
| `MediaPreviewCache`, `AudioSource`, `ShotScan`, `PreviewDuration`, the frame exporter | Keep their decode code. Each takes a lease and opens through `LeaseIo` |
| `InputIo` and `InterruptibleFile` in `MediaPreviews.cpp` | Right. They become `LeaseIo` for every reader |
| The graph runner's media host | Unchanged in this plan. It can take leases from the same store later |

### 4.8 What must never cross

| Thing | JSON | JS guest | UI thread | Render thread | Audio callback |
|---|---|---|---|---|---|
| Encoded media bytes | Never | Never for app playback | Never | Never | Never |
| Decoded frames, samples, GPU handles | Never | Never | Never | Frames only, by move | Mixed samples only |
| Asset resolution | Once per asset version | Read guest only, once per asset version | Never | Never | Never |
| Lease lookup during playback or scrub | Never | Never | Never | Never | Never |
| A document body | At the store boundary only, parsed once on a lane | Service guest only | The typed root only | The snapshot only | Never |
| SQLite, file and network calls | n/a | n/a | Never | Never | Never |

A lease is released on the thread that retires the snapshot or decoder, never
in the audio callback, because the release can free memory (F31).

## 5. Typed data

### 5.1 One schema source

The Zod schemas in `packages/protocol/src/api-schemas` are the only source.

- **Rows.** A new generator, `generate:host-cpp`, runs the Qt-free emitter
  (F28) over the response and query schemas of each row kind. It writes
  `native/host/include/nodetool/host/generated/Rows.h` and `Rows.cpp`.
  `generate:host-cpp:check` joins `npm run check`.
- **Documents.** Each app keeps its own generated document type, such as
  `nt::schema::Root` for the timeline (F26). The Host does not include it.
- **Checks (decided 2026-12-03).** The server and both guests run compiled
  checks, never a Zod parse. A build-time generator emits one plain
  function for each schema, with the same output and the same issue paths
  and codes as Zod. It knows every construct in the schemas it compiles and
  fails the build on any other: there is no fallback to Zod at run time. A
  contract test in CI compares verdict, output and issues with Zod on every
  example and on mutated values. The guests then import no Zod schema. The
  first set is the document kinds, their save inputs and the row responses
  of section 8.3. Other server schemas follow later.
- **Local reads.** There is no generated SQL. The read guest returns the
  same response JSON as the server, and the generated `fromJson` decodes it
  once on the work lane. Section 7.2 gives the rule for a later C++ read.

### 5.2 Where JSON is allowed

1. In `Bytes` between a backend and a codec: a document body, change ops.
2. In a field the schema types as `z.json()`: the row holds `RawJson`, the
   bytes as stored. The consumer parses it when it needs it.
3. In `extras` of a document node (typed-document D2).
4. In QML mini-apps, where a small row becomes a `QVariantMap` on request.

A row has no `rawJson`. A row read parses once, into the struct.

### 5.3 Ownership

- A row is a plain value. The store moves it to the receiver.
- A document root is immutable and shared (typed-document D3, D8). A save
  captures the root on the UI thread and encodes it on the work lane.
- `Bytes` is an immutable shared buffer. Shared ownership is needed because
  the net thread, the codec on the work lane and a recovery writer read the
  same buffer and none outlives the others.
- A lease, a reader, an `Op`, a `Task` and a `Subscription` are move-only
  handles with one owner.

### 5.4 Changes

A watcher receives `Change` values (section 8.4). A list model does not fetch
the changed row, because one row supplies neither its new place in a sorted or
ranked list, nor the row that moves into the window, nor the next cursor. It
removes the row of a `Deleted` event at once. For every event it then reloads
its loaded window as below. Events that arrive within 250 ms make one reload.
The ops stay JSON bytes, because the timeline merge reads JSON
(typed-document, "Merge").

A `/ws` change during a disconnection is lost. So each time the subscription
becomes ready, the server backend sends a kind-wide `Resync` for each watched
kind and a `Resync` for each watched document. A reconnect keeps today's
random delay of up to 3 s (`ResourceChangeClient.cpp:146-161`). The
`resource_resync` message has the same effect.

Sources of changes:

- A `/ws` change gains `writer_instance` and `schema_version` in M4 (F46). The
  save passes the writer through `ModelChangeMeta`. The bus does not read it
  from the row, because a name-only save leaves the writer of an earlier save
  there, and a foreign change would then be dropped as an echo. The message
  holds the instance without the user id. An empty writer is never an echo.
- **Precise events** (`Created`, `Updated`, `Deleted`, with `id`, `revision`,
  `writerInstance` and `ops`): rows of the durable `change_log` table on the
  local backend from M6, the app's own commits included, and `/ws` messages on
  the server backend (F27).
- **Local commits without a covered log.** A 250 ms poll of
  `PRAGMA data_version` on one dedicated C++ SQLite connection detects that
  something was committed, and not what (F53). Log rows next to an advance do
  not prove that the log holds every change. So the log is trusted only while
  it is complete by construction: SQLite triggers write it (section 7.5). The
  Host checks at open, and after each change of `PRAGMA schema_version`, that
  every trigger exists with the expected text. While that check fails, and
  before M6, each advance gives a kind-wide `Resync` (`event =
  ChangeEvent::Resync`, empty `id`) for each watched kind and a `Resync` for
  each watched document. So does a gap: the oldest row is newer than
  `last_seq + 1`. The Host never guesses with `updated_at > lastSeen`, which
  misses deletes and equal timestamps.
- The poll reads the log rows in one read transaction after the advance.

**Project folder pushes.** `workspacefile` and `documentfile` (F48) are not row
changes. `nodetool_host_server` owns the app's one `/ws` connection, sends
`set_open_project` from `Host::setProject` (a Personal id as `default`, as
today) and delivers both as `FileChange` through `Host::watchFiles` (section
8.4). `ResourceChangeClient` becomes a wrapper on it in M4, so the app never
opens two connections. The local backend has no folder watcher and delivers
none in the first version.

**Window reload, on an event and on `Resync`:**

1. Keep the current `query`, sort order, and loaded row count (at least the
   visible viewport plus one page buffer), and keep displaying the existing
   rows while the reload runs so the view does not flash empty.
2. Fetch from page 1 under the same `query` and sort order until the
   replacement snapshot covers at least the previously loaded row count or
   reaches the end of the result set. If another `Resync` arrives while a
   reload is in flight, cancel the stale reload and start a fresh one. The
   reload also replaces the cursor and the total.
3. Diff the replacement snapshot against the current rows by row `id`
   (inserts, removes, moves, and in-place row updates rather than a full
   model reset).
4. Preserve selection by selected row `id` for every selected row that still
   appears in the replacement snapshot. Remove only deleted or filtered-out
   row ids from the selection, and preserve the scroll anchor row where it
   remains present.

## 6. Threads

### 6.1 Lanes

| Lane | Threads | Owns | May block on |
|---|---|---|---|
| Read | 1, the read runner's own worker | The read guest and its SQLite connection (WAL, `query_only`, 5 s busy timeout) | SQLite, guest code |
| Write | 1, the write runner's own worker | The write guest and its SQLite connection | SQLite, guest code |
| Work | Half the cores, at least 2, at most 4 | Nothing. Codecs, hashing, file copies, part-file writes, bitmap sync, eviction, `Authorizer` calls | Files, a token refresh in an `Authorizer` call, and the socket of an identity write with an expected server instance. Each wait takes a stop token and ends within T10 |
| Net | 1, with an event loop | The network manager, all HTTP transfers, the `/ws` connection | Nothing. All calls are asynchronous |
| Provider | 1, the provider guest's event loop | The provider guest. It runs many streams at once as promises, not one call at a time | Guest code between two awaits |
| Provider net | 1, a `curl_multi` loop | Provider HTTP transfers, the per-origin key injection, the egress policy | Nothing. Bodies go to Provider as chunks |

Decoder threads, the retire thread, the audio decode worker and the preview
pool stay where they are (F14, F25, F31). They are callers of the Host. The
graph runner's worker and its process lanes stay for jobs (F29).

Priorities are `Interactive`, `Default` and `Background`, strict, FIFO inside
one priority. On a lane with two or more threads, `Background` work never
takes the last free thread. On a lane with one thread it runs when no higher
work waits, so a lone background read starts at once.
The Read and Write queues belong to the Host, which hands its runner one call
at a time, because the runner's own queue has no priorities.

An `Authorizer` call runs on Work before Net sends the request (F42). One call
runs at a time. Requests that need a credential meanwhile join it, so a
refresh takes one Work thread and Net keeps serving transfers and the `/ws`
heartbeat.

The reads and the writes have separate guests so that a save of several
hundred milliseconds does not delay a list or an asset resolution. The cost
is a second QuickJS runtime (T12).

The provider guest is a third runtime on its own lane (D20). A chat stream
lasts seconds to minutes and holds its runtime between chunks, so it cannot
share the read lane without breaking T7. Its transfers use `curl_multi`, as
in the experiment, because the local backend and the standalone `Providers`
link no Qt. The Provider net lane follows rule 8: it waits on nothing.
Provider and Provider net are present only when the grants name a provider
capability.

### 6.2 Rules

1. The app marks its UI, render and real-time threads with `setThreadRole`.
   `Op::wait` and `ByteReader::read` on such a thread return `WrongThread`,
   and assert in a debug build.
2. A result reaches the UI thread only through `Op::then` with a receiver.
   The Qt receiver posts a queued call to the object's thread and holds a
   `QPointer`.
3. A callback runs once: with a value, an error or `Cancelled`. It does not
   run when its `Task` was destroyed or its receiver is gone. The shared state
   has two flags. `cancel()` sets `cancelRequested`, and the callback still
   runs with `Cancelled`. `~Task()` sets `silenced`, and it never runs.
   `~Task()` must run on the thread where `Receiver` executes callbacks, and
   asserts this in a debug build. The posted thunk checks `silenced` on that
   thread before `done`, so destruction and execution cannot race.
4. Every blocking call takes a `std::stop_token`. A stop ends a wait within the
   T10 bound. `Op::wait` detaches from the operation at once. Work on a lane can
   end later: for a read, the Host then calls `sqlite3_interrupt` on the read
   connection and the runner's interrupt handler stops the guest. For a save the
   interrupt is sent only at shutdown, because a detached save still has an
   outcome (section 7.4). The busy handler of the connection checks the same
   flag, so a wait for a lock also ends.
5. A lane runs no app code except codecs on the work lane. A codec is a
   function of bytes and makes no Host call.
6. The audio callback makes no Host call and releases no Host handle.
7. A lane thread has the role `HostLane`. `Op::wait` and `ByteReader::read`
   on it return `WrongThread`. Inside the Host, a step that needs another
   lane queues a continuation and returns.
8. Waits go one way: a caller waits on read, write or work. Those hand work
   to net, and net hands received media buffers to work for file writes and
   sync without waiting on work. Net waits on nothing and runs no blocking
   file call. So no cycle of waits exists.

Threads that may block on the Host are the app's own: decoder workers, the
audio decode worker, preview workers, loaders. A blocked caller costs its
own thread and no lane thread.

### 6.3 Back-pressure

- Each lane queue sheds `Background` operations with `Busy` once depth
  reaches 256, and fails `Default` and `Interactive` operations with `Busy`
  at a hard cap of 1,024. Submitting an `Op` never blocks the caller thread
  (including the UI thread).
- One save per document id runs at a time. A second save for that id fails
  with `Busy`. `AutosaveController` already schedules the next save
  (typed-document, "Autosave and cloud save", rule 5).
- Changes for the same kind and id merge while the receiver has not taken
  them. The newest revision wins, and ops are dropped with `Resync` set.
- Read-ahead requests of one reader replace each other.
- Provider runs: at most 8 streams and 2 media generations run at once per
  Host. A further `Interactive` call fails with `Busy`. `Background` calls
  queue up to 32. A stream delivers at most 64 KiB of chunks that its receiver
  has not taken. Beyond that, the guest stops reading that response body until
  the receiver takes chunks. Text deltas merge while they wait. Assumption:
  the limits are not measured.
- Range requests: 6 run at once. `Background` holds at most 2 and `Default`
  at most 4. A blocked reader has one `Interactive` request (256 KiB on cold
  start or seek, per section 4.3) for the block it needs. With no free slot,
  that request aborts the newest lower transfer. Any 256 KiB block already
  completed during an aborted 2 MiB range stays valid. Only incomplete bytes
  are discarded and fetched later.
- `SourcePool` sets readers of clips on screen to `Interactive` and pre-roll
  readers to `Default` through `ByteReader::setPriority`, promoting a
  pre-roll reader when its clip enters the viewport without re-acquiring the
  lease. Up to 12 decoders, the audio worker and 2 preview
  workers can block at once. Six are served at once and the others wait for
  one 256 KiB block. Eight layers on screen is the limit of F16, so a visible
  layer waits for at most one block of another layer.

### 6.4 Shutdown

`Host::shutdown(deadline)` stops admission, requests stop on every operation,
aborts transfers, and waits for the lanes until the deadline. A lane that
does not end is kept alive and reported, as `shutdownHostLanes` does
(`native/graph-runner/include/nodetool/host_lanes.h:48-63`). The app flushes
its saves before it calls shutdown.

Teardown of a reader is bounded twice. A stop wakes a blocked
`ByteReader::read` within T10, so a decoder ends well inside the grace time
of F37. A decoder that still does not end is abandoned as today. Every
`ByteReader` retains its own reference to the lease pin and open descriptor
(even if the caller destroys its `MediaLease`), and internal lane and store
state is ref-counted separately from `Host`, so destroying
`std::unique_ptr<Host>` after `ShutdownStatus::TimedOut` cannot cause a
use-after-free in abandoned lanes or readers. `shutdown` stops every reader,
which ends those threads.

### 6.5 Thread affinity by type

| Type | Affinity |
|---|---|
| `Host`, `MediaStore`, `Rows`, `Documents` | Thread-safe. Each lane's state is touched only by that lane. A mutex guards each queue |
| `Op<T>`, `Task`, `Subscription` | One owning thread |
| `MediaLease` | One owning thread. `clone()` makes a handle for another thread. The pin count is atomic |
| `ByteReader` | One reading thread, not the UI, render or audio thread |
| `Bytes`, rows, `Change`, `Error` | Immutable values |
| `Providers` | Thread-safe |
| `ChatStream` | One owning thread |
| `HostListModel`, `HostCall`, QML singletons | UI thread only |

## 7. Backends

### 7.1 Local

- **Reads.** The read guest on the read lane. It is a private `gr::GraphRunner`
  with a services bundle and a `query_only` connection. Its own worker thread is
  the read lane. `inlineHostJobs` keeps it off the process lanes, and
  `spareContext` is off. It runs the same TypeScript read functions as the
  routers, so owner, project scope, sharing, archived rows, computed fields and
  cursors have one implementation (F35).
- **Writes.** The write guest on the write lane, with the same configuration
  and bundle, and a writable connection.
- **A read function never writes (F54).** The shared read functions take
  Personal as the Personal id and the loose project ids together, and answer
  loose rows under the Personal id. They do not claim rows and do not create
  the project. This is the reading that the file sync has already
  (`document-file-sync.ts:412-416`), plus null and empty ids. The search index
  filters its items the same way. The routers keep calling
  `migrateToPersonal` before they call the shared function. One M4 test runs
  every shared read function under `query_only` on a database with loose rows,
  with and without a Personal project.
- **New in `native/graph-runner` (M4, F49).** A `query_only` option for guest
  SQLite connections, a call-only option that refuses jobs, and
  `sqlite3_interrupt` from `cancelCall` and shutdown.
- **New for the write guest (M6, F45, F51).** A single-slot
  `AsyncLocalStorage` for `withTransaction` and for the file sync. It is
  enough because the guest runs one call at a time. The guest also needs write
  access to the project folders and the folder lock file. The R1 spike
  includes all three.
- Both reuse `GraphRunner::call` from #8138. The bundle imports
  `packages/document-services` and `@nodetool-ai/models` (F30), not the
  hand-written layer (F3). The read guest starts from bytecode on the read lane
  when the Host opens, so no call waits for it. The write guest starts at its
  first call.
- **Media.** Files in place (section 4.1).
- **Schema.** Each connection runs the schema guard of HI-D4 at open and
  fails with `SchemaMismatch`.

### 7.2 When a row kind may be read in C++

A second read path is the problem that section 10 holds against HI-D1. So no
kind is read in C++ in the first version. Both guests already stay off the
job worker, which was the F7 problem. A kind may move to generated C++ SQL
later only when all of these hold:

1. T7 or T8 fails for that kind through the read guest, with the numbers
   recorded here.
2. The read is one table with no join.
3. Its scope is `user_id` equal to the owner, and `project_id` equal to the
   project where the table has one. No sharing rule, no archived filter, no
   Personal project rule.
4. Every response field is a column or a rename of one.
5. Its cursor is a keyset on stored columns.
6. A contract test compares its rows with the read guest's on a fixture
   database.

Assets fail rules 3 and 4 (F35). Timelines, scripts, storyboards and image
documents are documents and stay in TypeScript. The other kinds were not
checked against the rules.

### 7.3 Server, and a shared folder

- One net thread sends tRPC and storage requests with no nested event loop.
- An `Authorizer` supplies the credential for each request and a flag that
  aborts it on sign-out. `native/account` implements it with
  `AccountSession::authorizeRequest`, which can block on a token refresh
  (F42), so the Host calls it on Work (section 6.1).
- Lists call the server's list procedures and return their summary rows
  (D15). A list model that needs another field gets it added to the list
  schema.
- Asset rows keep `get_url`, `thumb_url`, `proxy_url` and `proxy_status`.
  Asset search uses `Rows::list<AssetRow>(AssetSearchQuery)` on `assets.search`.

Media in place needs proof that the server's files are this machine's files
(D17). A loopback URL can be a tunnel or a container. The proof is a file
that both sides read:

1. A server in local mode with file storage writes `server.instance.json`
   into its data folder at start, readable by the user only. It holds a
   random secret and the schema version. The server removes it at exit and
   replaces it at the next start.
2. `ServerOptions::sharedFolders` lists folders where the app looks for that
   file. The default is the data folder of `packages/config/src/paths.ts:50`.
3. The app sends a nonce in `x-nodetool-folder-nonce` to `/ready`. The server
   answers with the canonical path of its data folder and
   `x-nodetool-folder-proof: v1 <hmac>`. The HMAC covers the nonce and the
   path, under a key derived from the secret with the label `folder-v1`. This
   is separate from the write proof. The server also answers the exchange that
   `ServerIdentity` speaks, unchanged: `x-nodetool-instance-proof` stays an
   HMAC of the nonce alone (F33, F55). A changed value there would give every
   existing write client `WRONG_SERVER`.
4. A correct answer proves that the server reads the file the app read. The
   path must also equal the canonical path that the app used. A container that
   mounts the folder at another place fails this check, so its paths are never
   opened.
5. After both checks, the app takes original, proxy and thumbnail paths from
   `storage.localPaths` (F41), in batches of 200 references. This covers the
   asset store, project folders and linked files, which is where project media
   is (F40). A path that only resolves under the asset folder would leave every
   project asset on a loopback copy.
6. `acquire` opens the path once and compares size and mtime in milliseconds
   with the answer. A null path, an error, or a difference sends that asset to
   the HTTP cache.

The app trusts these paths because the proven server runs as the same user
and has applied its read rules. `mediaRoots` limits `MediaRef::Kind::File`,
which the app names itself. It does not limit an asset that the server or the
read guest resolved. A container with the same data path but another mount for
a project folder is caught by check 6, except for a different file of the same
size and mtime.

Fallback: with no file, no answer, a wrong answer, a different path, or a
server that is not on file storage, every asset goes through the HTTP cache
as today. An older server has no file, so it always falls back. The proof runs
again after a reconnect or a `WrongServer` response.

### 7.4 One write path and autosave recovery

`saveDocument`, `createDocument` and `removeDocument` move from the routers
(F4) to `packages/document-services`. The routers become wrappers.
`saveDocument` has three phases, because a SQLite transaction may await only
database calls (F45) and today's save mixes them (F44):

1. **Prepare**, outside the transaction: load and authorize, parse the strict
   schema (a key it does not declare refuses the save with `UNKNOWN_FIELDS`
   and the paths, so no `stripped` report exists), protect `source`, check the schema version, and
   run the attach rule, which reads only. A lookup of the mutation comes
   before these checks, because a document that moved on can refuse a save
   that is already committed. Phase 2 repeats the lookup.
2. **Commit**, in one `withTransaction`: on Postgres first a row lock on the
   document (`FOR UPDATE`), then on both the mutation lookup, the compare on
   `baseUpdatedAt`, the kept revision, the document write, the file
   admissions, the snapshot, the `document_mutations` row, and from M6 the
   writer and the ops on the `change_log` row. Apart from the lock, the phase
   uses the portable query surface. The lock makes two deliveries of one
   mutation run one after the other, so the second finds the record of the
   first and does not lose a compare to it. SQLite begins `IMMEDIATE`, which
   has the same effect.
3. **After commit**: the project file, the current reference set, the observer
   notification and the pruning of snapshots. Each can be repeated, and each
   works from the latest committed row. The file sync reads the row by id after
   it takes the folder lock, writes that row, and writes nothing when the row is
   gone. It never writes the row that its caller holds (F51). Otherwise a replay
   of A after a save of B would write A over the file of B, while the database
   holds B. The reference set also comes from that row. A replay sends no
   notification when the row is past the stored revision. A crash between 2 and
   3 loses none of the save, and a replay of the mutation runs phase 3 again.
   The reference set is computed when missing
   (`packages/websocket/src/lib/document-refs.ts:17-23`).

`updateFieldsIfUnchanged` splits its write from its file sync and its
notification for this. The snapshot cadence reads the newest autosave
version of the document in phase 2 in place of the process map, so the
router and the guest decide the same way. The snapshot runs in a savepoint.
Its failure never fails the save, as today. The write guest and the job
runner's guest import the same functions, and `models-documents.mjs` is deleted.

**Wait cancellation vs. mutation outcome.** Cancelling a `Task` or firing a
`std::stop_token` on `Documents::save` stops the caller's wait (and aborts
an in-flight HTTP transfer where possible). It does not guarantee that the
backend transaction rolled back. A `Cancelled`, `Timeout`, or `Offline`
result from `save` means the commit outcome is unknown.

**Per-mutation ID and replay semantics.** Every `SaveRequest` carries a
caller-generated `mutationId` (32 lowercase hex characters) created once per
logical save payload and preserved across retries of that same payload. A
migration adds a bounded `document_mutations` table keyed by `(kind,
document_id, mutation_id)` storing `(result_updated_at, schema_version,
stripped_json, created_at)` (`stripped_json` is always `[]`, because saves are strict, retaining the latest 32 entries per document or 24
hours). The table is written on SQLite and Postgres. `mutationId` and
`base.updatedAt` are required on the Host, and an empty one is `Invalid`. The
tRPC `baseUpdatedAt` stays optional for other clients. Inside phase 2:

1. `saveDocument` looks up `(kind, id, mutationId)` in `document_mutations`
   **before** checking `baseUpdatedAt`.
2. If found, `saveDocument` makes no write and creates no version snapshot.
   It returns the stored `SaveResult` with `replayed = true`, and with the
   `projectId` that the row has now. A deleted row is `NotFound`.
3. If not found, `saveDocument` compares `base.updatedAt` with the row's
   current `updated_at` (failing with `Conflict` and current `updated_at` in
   `Error::subject` on mismatch, or `NotFound` when the row is gone), writes
   the document, creates
   at most one snapshot per cadence, records `(kind, id, mutationId)` in
   `document_mutations`, and commits.

Today the router reports a lost compare as `ALREADY_EXISTS` with no revision,
and a row that vanished as the same error. M5 adds `currentUpdatedAt` to the
`data` of that tRPC error (`trpc/error-formatter.ts`), and `NOT_FOUND` for a
row that is gone. The API code stays, so older clients read it as before.
`SaveResult` also carries `projectId`, because `AutosaveController` detects a
re-filed timeline from the save reply (`AutosaveController.cpp:1006-1011`).

**Autosave recovery walkthrough (lost reply + local edit B + reconnect):**

1. Document starts at revision `R0`. User makes edit A (`Doc_A`).
   `AutosaveController` assigns `mutationId = M_A`, records `(M_A, base =
   R0, body = Doc_A)` as its unacknowledged save, and calls `save`.
2. Backend commits `Doc_A` at `R1`, creates one snapshot, and inserts `M_A`
   into `document_mutations`. The reply is lost (`Timeout`, `Offline`, or
   `Cancelled`). The editor keeps its confirmed base at `R0` and keeps
   `(M_A, R0, Doc_A)` pending.
3. User makes edit B on top of `Doc_A`, producing `Doc_B` in memory.
4. Editor reconnects. Rather than skipping straight to `Doc_B` with a fresh
   id (which would fail with a false `Conflict` against `R1`),
   `AutosaveController` replays the unacknowledged `(M_A, base = R0, body =
   Doc_A)` first.
5. Backend finds `M_A` in `document_mutations`, performs no write and no
   second snapshot, and returns `SaveResult{revision = R1, replayed = true}`.
   `AutosaveController` advances its confirmed base to `R1`, clears the
   pending save `M_A`, and immediately sends `Doc_B` with a new
   `mutationId = M_B` and `base = R1`.
   - If no other writer edited after A, current revision is `R1`, so `Doc_B`
     commits at `R2`. Edit B survives, and A produced exactly one snapshot.
   - If another writer committed `R2` after A, `Doc_B` sends `base = R1`
     against current `R2` and raises `Conflict` (`subject = R2`), so the
     other writer's edit is never overwritten.
   - If `M_A` never committed and another writer committed `R2` on `R0`, the
     replay of `M_A` misses `document_mutations` and compares `base = R0`
     against `R2`, raising `Conflict` (`subject = R2`).

A contract suite runs one table of cases against the router (M5) and the
write guest (M6), including the lost-reply replay, edit-B survival,
single-snapshot count, and genuine concurrent-writer conflict. It compares
the stored row, the project file and the response byte for byte. One case
commits A, commits and syncs B, then replays A, and asserts that the row and
the file both hold B. One case delivers the same `mutationId` twice at once,
on SQLite and on Postgres, and asserts one write, one snapshot and two
successes.

`Rows` has no `create`, `update` or `remove` in the first version. The row
writes of the routers have the same rules problem (F35) and no shared
function yet. A timeline is made and deleted through `Documents`. Asset
import, entity edits and project edits stay on `ServerClient`. A row kind
gets a write when its router logic has moved to a shared function that the
write guest imports, with a contract case.

### 7.5 Local server visibility and writer ownership

**Requirement.** Every committed document change in a local data folder must
be observed by any running local server's in-memory caches and connected
clients (such as web clients on `/ws`). No lock exists today (F32).

Two designs can meet this requirement for current servers:

1. **Design A: Durable change record (`change_log`) committed alongside each
   mutation.** A migration adds `change_log(seq INTEGER PRIMARY KEY
   AUTOINCREMENT, kind, row_id, event, updated_at, schema_version,
   owner_user_id, project_id, shared_with_json, writer_instance, ops_json)` with
   bounded retention (latest 10,000 rows or 24 hours). On SQLite, `AFTER
   INSERT`, `UPDATE` and `DELETE` triggers on the table of every `Kind` write
   the row in the writer's transaction. So raw SQL, an older server and an
   external tool are covered too (F53). The update trigger fires when any column
   other than `file_path`, `file_hash` and `file_error` changes, so a raw
   `UPDATE` that keeps `updated_at` is logged and a file sync is not. The
   triggers fill the kind, the id, the event, the revision and the owner, from
   the old row for a delete. Shared code then adds to that row, in the same
   transaction, what a trigger cannot know: the writer, the ops, and for a
   delete the users it was shared with, which `deleteDocumentKeeping` collects
   before it removes the grants (F52). A running local server polls `PRAGMA
   data_version` every 250 ms (and checks `data_version` before serving a cached
   entry), reads `change_log WHERE seq > last_seq`, invalidates its caches, and
   publishes the events on its change bus with `owner_user_id` and
   `shared_with`. It skips a row that it has already published from its own
   `ModelObserver`, by kind, id, event and `updated_at`. A row with no owner is
   not published. It only invalidates caches, because the fanout sends an
   ownerless change to every connection. Native apps on `nodetool_host_local`
   read the same table and use the coverage rule of section 5.4. The table
   exists on both dialects because the schemas must match
   (`packages/models/AGENTS.md`), but only SQLite has the triggers and prunes
   it. A Postgres server shares changes over its bus and pays nothing per save.
2. **Design B: Exclusive writer ownership that survives process suspension.**
   A timed SQLite heartbeat lease does not survive laptop sleep and writes
   to SQLite every 5 s (which also triggers `PRAGMA data_version` in every
   idle native app). Instead, the server holds an OS advisory file lock
   (`flock` on POSIX, `LockFileEx` on Windows) exclusively on
   `<dataDir>/server.lock` for its process lifetime. Local writers take a
   non-blocking shared lock around each write transaction. If the server
   holds the exclusive lock, local writes fail with `ServerOwnsFolder` and
   the app must either switch to `nodetool_host_server` or stay read-only.

**Evaluation against the four failure cases:**

| Scenario | Design A (`change_log`) | Design B (OS file lock) |
|---|---|---|
| Server startup during a save | Covered. A commit before server open is already on disk, and a commit after open writes a `change_log` row that the server drains on its next `data_version` check | Covered. Server takes the exclusive lock before populating caches, waiting for any in-flight shared-lock transaction to commit |
| Suspend and resume | Covered. Nothing expires during sleep. On resume, the server drains all `change_log` rows committed while suspended | Covered. The OS kernel preserves open descriptors and locks across suspend and resume |
| Crash recovery | Covered. No lock or lease can go stale. Committed transactions have a `change_log` row, and rolled-back transactions do not | Covered. The OS kernel releases the lock immediately on process exit or crash with no timeout window |
| Older server on a migrated database | **Half covered.** The triggers log its writes, so native apps see them. Its migration runner skips unknown migrations (`packages/models/src/migrations/runner.ts:330-369`), so it does not read `change_log` | **Uncovered.** An older server does not take `server.lock`, so local writers cannot detect it |

**Recommendation: Design A (`change_log`).** It is the smallest design
that satisfies the requirement:

- `nodetool_host_local` needs no HTTP client, no `Authorizer`, no `Net`
  lane, and no mid-session backend handover (preserving section 8.6).
- Starting a local server never forces an open native editor to drop local
  writes or become read-only.
- Its triggers log every writer, and the Host can check that they exist.
- It gives native apps exact cross-process `Created`, `Updated`, and
  `Deleted` events (section 5.4) with the same mechanism.
- No 5 s background write wakes SQLite or triggers `data_version` in idle
  apps.

**When local writes are enabled, when the server is required, and when the
app stays read-only:**

- **Local writes enabled:** `nodetool_host_local` opens the folder, the
  HI-D4 schema guard confirms the `change_log` and `document_mutations`
  migrations are present, `Grants::writeDocuments` allows the kind, the R1
  bundle spike succeeded, and the older-server probe below finds no
  older server.
- **App must use `nodetool_host_server`:** when targeting a remote server,
  when the local database predates the required migrations (HI-D4 refuses
  the local backend), or when the probe finds an older local server
  without `change_log` support.
- **App stays read-only:** when `Grants::writeDocuments` does not include
  the kind, when the R1 bundle spike fails for the write guest, or when the
  older-server probe finds an older live server and no server
  backend is attached (write calls fail with `ServerOwnsFolder`).

**Older server on a migrated database (R10, accepted).** Neither Design A nor
Design B prevents an already-shipped older server from opening a migrated
database without `change_log` support. Matthias accepted this risk on
2026-12-02. Before the app enables local writes, it probes the configured local
server endpoint. When a server without `change_log` support answers, local
writes fail with `ServerOwnsFolder`. The probe misses an older server on another
port, or one that starts later. The accepted harm is that such a server's caches
and web clients show an old document until they read it again. A save that
carries a base revision is still compared with the row
(`packages/websocket/src/trpc/routers/timeline.ts:607-612`). A save with no base
revision is not compared with the version the client read.

Order: the instance file and proof land in M2 and need no `change_log`,
because M2 writes nothing locally. The `change_log` migration, the server
`data_version` reader, and the older-server probe land in M6 before local
writes are enabled.

### 7.6 Fake

Rows, bodies and bytes in memory, a manual clock, and scripted faults: delay,
error, a conflict on the next save, media chunks that arrive on command. App
tests and the lane tests use it.

### 7.7 Grants and session scope

`Grants` splits immutable capability policy from mutable session scope:

- **Capability policy (fixed at `open`):** `readRows`, `readDocuments`,
  `writeDocuments`, `readAssetMedia` and `readPackageMedia`. Everything is
  denied by default. `MediaStore` checks the grant in `resolve`, `acquire` and
  `prefetch`, before it looks into the resolution memory or the cache, because
  the cache also holds entries of other apps. So a cache hit is not a way around
  a grant. `MediaRef::Kind::Asset` needs `readAssetMedia`, `Package` needs
  `readPackageMedia`, and `File` needs a root in `mediaRoots`. A denied
  `resolve` fails for that reference only, and a denied `prefetch` does nothing.
  `watchProgress` reports only entries that this Host acquired. The QML image
  provider calls `acquire` on its engine's Host and has no other path. A grant
  gives no asset that the backend refuses to the account. A grant is not a file
  check, so the backend's read rules still apply. A missing grant fails with
  `NotGranted` and the grant's name in `subject`. A first-party editor builds
  its grants in C++. A mini-app's grants come from its manifest.
- **Provider grants (fixed at `open`):** one grant per capability:
  `providerChat`, `providerEmbeddings`, `providerImage`, `providerAudio`,
  `providerVideo` and `provider3D`, plus `providerIds`, the providers the app
  may call. Tool calls come with `providerChat`, because the guest only
  returns them and the app runs the tool (section 7.9). `listModels` shows
  only granted providers and capabilities. A call outside them fails with
  `NotGranted` and the grant's name in `subject`, before the guest sees it.
  Generation costs money, so media grants are separate from chat.
- **Session scope:** `projectId` and read-only `mediaRoots` can be updated
  at runtime through `Host::setProject` and `Host::grantMediaRoot` so
  switching projects or picking a local file in an OS file dialog does not
  tear down the Host, its guests, or open leases. `ownerId` in `Grants`
  applies only to the local and fake backends. On `nodetool_host_server`,
  authenticated user identity comes solely from `Authorizer`. No call takes
  a user id.

### 7.8 Not in the first version

A native app never reads a secret, and QML never sees one. Provider calls are
in the Host (section 7.9). `io.fetch` and `io.exec` stay inside runs. The 12
providers of F64 and providers that sign with their key are not offered.
Local proxy encoding is not planned. Row writes, secrets, settings, asset
writes, runs, generations and files are planned in D27 to D33 and M11 to M16.

### 7.9 Providers

Matthias decided on 2026-12-03 that provider generation is part of the Host.
A native app runs a chat, an embedding or a media generation with no NodeTool
server.

**Guest.** One provider guest per Host, on the Provider lane (D20). It is a
`gr::GraphRunner` in call-only mode with no SQLite connection. Its bundle holds
the HTTP and pure-JS provider classes of `packages/runtime` (F57) and an entry
module that maps calls to `generateMessages`, `generateEmbedding` and the media
methods. It starts from bytecode in the background when the Host opens with a
provider grant, as the read guest does. The bundle leaves out `protocol` and
`config` parts that providers do not import, because those two are 104.61 MiB
of the 130.39 MiB peak (F61). Assumption: that cut is what makes T16. Opinion: one bundle for all HTTP providers. The
66-provider bundle costs only 25.78 MiB of heap and 188.5 ms of load over the
base (F61), and a bundle per provider would load a second copy of the base.

**Web APIs.** The C++ Web APIs of the experiment (F59) move into
`native/graph-runner` as one library that the job guest and the provider guest
both use. There is no second copy. The four fixes of F58 land on `main` first,
with a CI check that bundles the provider guest and loads every offered
provider in it (R11).

**Keys (D21).** A `SecretSource` gives the Host a key by name, for example
`OPENAI_API_KEY`. The Host calls it on the Work lane:

1. An embedder may inject its own `SecretSource`. Tests and the fake do this.
2. Otherwise `KeychainSecretSource` reads the OS keychain through
   `KeychainStore` (F68), service `ai.nodetool.provider`, account the key name.
3. Reading the encrypted `Secret` rows of the local database is Q8.

The guest's provider is created with the placeholder `host-injected` for each
key name (F69). Provider net replaces the auth header that carries the
placeholder with the real key, only on the provider's own origins, and drops
it on any other origin and on a redirect to another origin. The experiment
proved this mode for every chat and embedding provider (C7, M3). The key never
enters QuickJS memory, QML or a log line. A missing key makes the provider
`configured = false` in `listModels`, and a call fails with `Unauthorized`.
The first version offers no provider that signs with its key: `bedrock` (SigV4),
`gemini_vertex` with a service account, and `codex` (OAuth refresh).
Assumption: the other HTTP providers send their key as a header or a query
parameter only. M9 checks each one.

**Egress (D22).** Every guest request goes through Provider net:

| Destination | Rule | Key added |
|---|---|---|
| An origin on the provider's allowlist | Allowed. A redirect hop is checked again against the whole table | Yes |
| A base URL the user set for that provider, such as Ollama, LM Studio or a custom OpenAI-compatible server | Allowed, loopback and LAN included, as on a local install today (F67) | Yes |
| Any other URL: result downloads, input images, CDN files | The `safeFetch` policy of F66: https only, public address, each hop and each connection checked | Never |

The allowlist is generated from the fixed hosts of the egress inventory's data
module, one list per provider. A URL that a provider builds from a region
setting picks one of its listed hosts. The experiment's redirect handling
(F63) is replaced: curl does not follow redirects, Provider net follows them
and checks each hop. Connections are reused per origin. One body is at most
512 MiB, as in F60.

**Calls.** A chat call is one model turn. The guest streams text, thinking and
tool-call chunks. The app runs each tool itself and sends the result in the
next turn. So no app code runs on a Host lane (rule 5 of section 6.2), and no
callback crosses from the guest into the app. Cancel aborts the guest's
`AbortController`, which removes the curl transfer and closes its socket (F62).

**Results.** Embeddings return vectors as values. Generated media becomes an
entry of the media cache (section 4) under
`<root>/<server>/<account>/generated/<sha256>/original/1.<ext>`, written on
Work and returned as a pinned `MediaLease`. A player reads it like any other
lease. A result that a provider returns as a URL is downloaded under the
`safeFetch` rule above into the same kind of entry. Saving the result as an
asset is a row write, so it comes after M8 (section 7.8). The cache never
evicts a leased entry (F18), and an unleased generated entry is evicted first.

**Not offered.** The 12 providers of F64. They need a process spawn, the
browser extension, a native addon or Python. A spawn grant for mini-apps is a
new attack surface, and the experiment ran only one of the four spawning
providers live. Q9 asks about `claude_agent_sdk` for first-party apps.

**Server backend (D23).** `Providers` calls the server and runs no guest. The
keys of a server account live on the server (F68). On the cloud profile the
server withholds its own credentials by rule, and a copy on the device would
bypass that rule. Generation records and costs also live on the server. M10
builds this path. The chat call uses the server's OpenAI-compatible Chat API
and the generation calls use the procedures that `ai/` and `aiassist/` call
today. Assumption: these carry tool calls and media results in the shapes of
section 8.8. Until M10, the server backend's `providers()` fails every call
with `Unsupported`.

**Fake.** The fake runs `FakeProvider` (F57) in C++ form: scripted chunks, tool
calls, delays, errors and media bytes. App tests use it.


## 8. API

Headers are under `native/host/include/nodetool/host/`.

### 8.1 Results and operations

```cpp
// result.h
namespace nodetool::host {

enum class Errc : std::uint8_t {
  NotFound, Conflict, NotGranted, Invalid, Cancelled, Timeout, Offline,
  Unauthorized, SignedOut, WrongServer, SchemaMismatch, Busy, Corrupt,
  Unsupported, WrongThread, ServerOwnsFolder, Upstream, Internal,
};
// Upstream: a model provider answered with an error. `subject` holds the HTTP
// status and the provider's error code. A 429 is retryable.

struct Error {
  Errc code = Errc::Internal;
  std::string message;  // for a log line or an error row
  std::string subject;  // the grant, id, path, API code or current revision
  bool retryable = false;
};

// The interface of std::expected<T, Error>. It becomes that alias with C++23.
template <class T> class [[nodiscard]] Result;

// Immutable shared bytes. Type-erased storage avoids copying buffers such as
// QByteArray from Qt Network into std::vector. See section 5.3.
class Bytes {
public:
  Bytes() = default;
  explicit Bytes(std::vector<std::byte> owned);
  static Bytes adopt(std::shared_ptr<const void> owner,
                     std::span<const std::byte> view) noexcept;
  std::span<const std::byte> view() const noexcept;
  std::size_t size() const noexcept;
  bool empty() const noexcept;
};

enum class Priority : std::uint8_t { Interactive, Default, Background };
enum class ThreadRole : std::uint8_t { Worker, Ui, Render, Realtime, HostLane };
void setThreadRole(ThreadRole role) noexcept;  // once per thread

// Where a callback runs. Thread-safe. Drops `fn` when the receiver is gone.
class Receiver {
public:
  virtual ~Receiver() = default;
  virtual void post(std::function<void()> fn) = 0;
};

// Cancels and silences the caller's wait when destroyed. One owning thread.
// For mutations (Documents::save), cancellation ends the wait only, and the
// backend transaction may still have committed (section 7.4).
class [[nodiscard]] Task {
public:
  Task() = default;
  Task(Task&&) noexcept;
  Task& operator=(Task&&) noexcept;
  ~Task();
  void cancel();  // sets cancelRequested: the callback runs once, with Cancelled
                  // ~Task() sets silenced: the callback never runs (section 6.2)
  bool pending() const noexcept;
};

// A started operation. Consume it with wait() or then().
template <class T>
class [[nodiscard]] Op {
public:
  Op(Op&&) noexcept;
  ~Op();  // cancels an operation that was not consumed
  Result<T> wait(std::stop_token stop = {}) &&;  // Worker threads only
  Task then(std::shared_ptr<Receiver> on, std::function<void(Result<T>)> done) &&;
};

}  // namespace nodetool::host
```

### 8.2 Media

```cpp
// media.h
namespace nodetool::host {

struct MediaRef {
  enum class Kind : std::uint8_t { Asset, File, Package };
  Kind kind = Kind::Asset;
  std::string id;  // asset id, a path under a granted root, or a package key
};

enum class MediaVariant : std::uint8_t { Original, Proxy, Thumbnail, Package };
enum class MediaUse : std::uint8_t { Picture, Audio, Thumbnail, Export };

struct MediaRequest {
  MediaUse use = MediaUse::Picture;
  Priority priority = Priority::Default;
};

// Positional reads on the lease's open file. One reading thread, role Worker.
// Retains its own reference to the lease pin and open descriptor.
class ByteReader {
public:
  virtual ~ByteReader() = default;
  virtual std::uint64_t size() const noexcept = 0;
  // Blocks until at least one byte at `offset` is present. 0 at the end.
  virtual Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into,
                                   std::stop_token stop) = 0;
  // Bytes present from `offset` with no gap. Never blocks.
  virtual std::uint64_t available(std::uint64_t offset) const noexcept = 0;
  // A hint: these bytes are needed soon.
  virtual void prefetch(std::uint64_t offset, std::uint64_t length) noexcept = 0;
  // Updates scheduling priority (for example pre-roll Default -> visible Interactive).
  virtual void setPriority(Priority priority) noexcept = 0;
};

// A pin on one entry. The destructor releases it.
class MediaLease {
public:
  MediaLease(MediaLease&&) noexcept;
  MediaLease& operator=(MediaLease&&) noexcept;
  ~MediaLease();
  MediaLease clone() const;

  MediaVariant variant() const noexcept;
  std::uint64_t size() const noexcept;
  std::string_view contentType() const noexcept;
  std::string_view cacheKey() const noexcept;  // entry and revision validator
  bool complete() const noexcept;
  // Reads the descriptor this lease opened. There is no path accessor.
  std::unique_ptr<ByteReader> openReader() const;
  Op<void> whenComplete() const;
};

struct MediaProgress {
  std::string cacheKey;
  std::uint64_t present = 0;
  std::uint64_t size = 0;
};

class MediaStore {
public:
  virtual ~MediaStore() = default;
  // Resolves a batch of document clips and caches metadata. `refs` is copied
  // before the call returns. The Op fails only when the backend cannot answer.
  // A missing or offline asset keeps its own error, which acquire returns.
  virtual Op<void> resolve(std::span<const MediaRef> refs,
                           Priority priority = Priority::Default) = 0;
  // Resolves and pins immediately for all uses (including Export). Never waits
  // for the body. Callers needing a complete file await lease.whenComplete().
  virtual Op<MediaLease> acquire(MediaRef ref, MediaRequest request) = 0;
  // Starts the fetch of an entry a clip needs soon. Takes no pin.
  virtual void prefetch(MediaRef ref, MediaRequest request) = 0;
  virtual Subscription watchProgress(std::shared_ptr<Receiver> on,
                                     std::function<void(const MediaProgress&)> fn) = 0;
};

}  // namespace nodetool::host
```

### 8.3 Rows and documents

```cpp
// rows.h
namespace nodetool::host {

enum class Kind : std::uint8_t {
  Asset, Workflow, Job, Thread, Message, Script, Storyboard, ImageDocument,
  Timeline, Entity, Project, Setting,
};

enum class DocumentKind : std::uint8_t {
  Workflow, Script, Storyboard, ImageDocument, Timeline,
};

struct Revision {
  std::string updatedAt;
  int schemaVersion = 0;
};

template <class Row> struct Page {
  std::vector<Row> rows;
  std::string next;  // empty at the end
};

// Generated for each row type: kind, Query, the procedure name, toJson(query) and fromJson.
template <class Row> struct RowTraits;

class Rows {
public:
  template <class Row>
  Op<std::optional<Row>> get(std::string_view id, Priority p = Priority::Default);
  template <class Row>  // one query, `ids` copied at the call. A missing id gives no row
  Op<std::vector<Row>> getMany(std::span<const std::string> ids, Priority p = Priority::Default);
  template <class Row, class Query = typename RowTraits<Row>::Query>
  Op<Page<Row>> list(const Query& query, std::string_view cursor = {},
                     Priority p = Priority::Default);
  // Asset search uses list<AssetRow>(AssetSearchQuery, cursor, priority) so
  // rows.h does not include generated/Rows.h.
  Subscription watch(Kind kind, std::shared_ptr<Receiver> on,
                     std::function<void(const Change&)> fn);
};

// documents.h
struct DocumentEnvelope {
  DocumentKind kind;
  std::string id;
  Revision revision;
  Bytes body;  // the kind's response JSON, UTF-8
};

struct SaveRequest {
  DocumentKind kind;
  std::string id;
  std::string mutationId;      // 32-hex id, stable across retries of this payload
  Revision base;
  Bytes body;                  // the kind's save input
  std::string editingInstance; // optional override, defaults to Host::instanceId()
};

struct SaveResult {
  Revision revision;
  std::string projectId;       // the row's project now, for a re-filed document
  bool replayed = false;       // true when returned from document_mutations
};

// Specialized by the app for its generated document type:
//   static constexpr DocumentKind kind = ...;
//   static Result<Doc> decode(std::span<const std::byte> json);
//   static Result<Bytes> encode(const Doc& doc);
template <class Doc> struct DocumentCodec;

template <class Doc> struct Loaded {
  Doc document;
  Revision revision;
};

class Documents {
public:
  virtual ~Documents() = default;
  virtual Op<DocumentEnvelope> load(DocumentKind kind, std::string id,
                                    Priority p = Priority::Interactive) = 0;
  virtual Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) = 0;
  // Conflict: Error.subject holds the current updatedAt. NotFound: the row is gone.
  // Invalid: an empty mutationId or base.updatedAt.
  virtual Op<SaveResult> save(SaveRequest request) = 0;
  virtual Op<void> remove(DocumentKind kind, std::string id) = 0;
  virtual Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                             std::function<void(const Change&)> fn) = 0;

  // The codec runs on the work lane. Kind comes from DocumentCodec<Doc>::kind.
  template <class Doc>
  Op<Loaded<Doc>> loadAs(std::string id, Priority p = Priority::Interactive);
  template <class Doc>
  Op<SaveResult> saveAs(std::string id, std::string mutationId,
                        Revision base, Doc root);
};

}  // namespace nodetool::host
```

`Rows` is a concrete facade and has no write in the first version (section
7.4). A backend implements a non-template `RowSource` that takes the kind
and the procedure name and returns response bytes. The generated
`RowTraits<Row>` decodes them on the work lane, so a backend never names a
row type.

### 8.4 Changes and the Host

```cpp
// changes.h
namespace nodetool::host {

enum class ChangeEvent : std::uint8_t { Created, Updated, Deleted, Resync };

struct Change {
  Kind kind;
  std::string id;              // empty for a kind-wide Resync
  ChangeEvent event;
  Revision revision;           // empty for Deleted
  std::string writerInstance;  // equal to the own instance: an echo. Empty: never an echo
  Bytes ops;                   // document ops as JSON, or empty
};

// Stops delivery when destroyed. One owning thread.
class [[nodiscard]] Subscription {
public:
  Subscription() = default;
  Subscription(Subscription&&) noexcept;
  Subscription& operator=(Subscription&&) noexcept;
  ~Subscription();
};

// A project folder push (section 5.4). Server backend only.
struct FileChange {
  enum class Kind : std::uint8_t { WorkspaceFiles, DocumentFile };
  Kind kind;
  std::string workspaceId;  // WorkspaceFiles
  std::string documentId;   // DocumentFile, and the three fields below
  std::string projectId;
  std::string path;
  std::string error;        // empty when the file is fine
};

// host.h
struct Grants {
  std::string ownerId;  // local and fake backends only (server uses Authorizer)
  std::string projectId;
  std::vector<Kind> readRows;
  std::vector<DocumentKind> readDocuments, writeDocuments;
  bool readAssetMedia = false;    // MediaRef::Kind::Asset
  bool readPackageMedia = false;  // MediaRef::Kind::Package
  std::vector<std::filesystem::path> mediaRoots;  // read-only initial roots
  ProviderGrants providers;  // section 7.7. Empty: no provider guest starts
};

enum class ShutdownStatus : std::uint8_t { Complete, TimedOut };

class Host {
public:
  virtual ~Host() = default;
  virtual MediaStore& media() = 0;
  virtual Rows& rows() = 0;
  virtual Documents& documents() = 0;
  virtual Providers& providers() = 0;  // section 8.8
  virtual Grants grants() const = 0;
  // Updates session scope without tearing down the Host (section 7.7).
  virtual void setProject(std::string projectId) = 0;
  virtual void grantMediaRoot(std::filesystem::path root) = 0;
  virtual Subscription watchFiles(std::shared_ptr<Receiver> on,
                                  std::function<void(const FileChange&)> fn) = 0;
  virtual std::string_view backend() const noexcept = 0;  // "local", "server", "fake"
  virtual std::string_view instanceId() const noexcept = 0;
  virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
};

}  // namespace nodetool::host

// Each backend target has its factory:
//   nodetool::host::local::open(LocalOptions, Grants)   -> Result<std::unique_ptr<Host>>
//   nodetool::host::server::open(ServerOptions, Grants) -> Result<std::unique_ptr<Host>>
//   nodetool::host::fake::make(FakeOptions, Grants)     -> std::unique_ptr<Host>
// ServerOptions holds the base URL, the Authorizer, accountKey (section 4.6),
// the cache root and sharedFolders, the folders to search for server.instance.json (section 7.3).
// LocalOptions holds the data folder and the services bundle.
// LocalOptions and FakeOptions hold a ProviderOptions (section 8.8).
```

### 8.5 Use

```cpp
// Decoder thread.
auto lease = host.media().acquire({MediaRef::Kind::Asset, assetId},
                                  {MediaUse::Picture, Priority::Interactive}).wait(stop);

// UI thread.
m_load = host::qt::then(host.documents().loadAs<nt::schema::Root>(id),
                        this, &TimelineLoader::adopt);
```

`host::qt::then` takes the object and a member function. It holds a
`QPointer`, checks it on the object's thread and calls the member, so no
lambda captures `this` (native rule 12). A free callback uses `host::qt::on`
and captures values only.

### 8.6 Targets

| Target | Holds | Links |
|---|---|---|
| `nodetool_host_core` | The headers above, lanes, `Op`, grants, generated rows | Threads. `nlohmann_json` privately |
| `nodetool_host_cache` | The media cache: entries, chunks, leases, eviction, readers | `nodetool_host_core` |
| `nodetool_host_local` | The two service guests, the schema guard, the `data_version` poll, local media | Core, cache, `gr_sqlite`. `nodetool_graph_runner` privately |
| `nodetool_host_server` | tRPC, storage transfers, `/ws`, the authorizer seam | Core, cache, Qt Core, Network, WebSockets |
| `nodetool_host_fake` | The fake | Core |
| `nodetool_host_providers` | The provider guest, Provider net, `SecretSource`, the egress table, standalone `providers::open` | Core, cache, libcurl. `nodetool_graph_runner` and `nodetool_account` privately |
| `nodetool_host_qt` | `qt::on`, `qt::then`, string conversions | Core, Qt Core |
| `nodetool_host_qml` | The `NodeTool.Host` module | `nodetool_host_qt`, Qt Qml, Quick |
| `nodetool_host_secrets` | `Secrets`, `KeychainSecretStore`, `Secret` row reader (D28) | Core, `nodetool_account` privately |
| `nodetool_host_settings` | `Settings` and tool rules over the `settings` module (D29) | Core, `nodetool_module_runtime` privately |
| `nodetool_host_runs` | `Runs`, the graph-runner process launcher, the event stream (D31) | Core |
| `nodetool_host_generations` | `Generations` (D32) | Core, providers |
| `nodetool_host_files` | `Files`, fonts, examples, catalog (D33) | Core |

An app that only talks to a server links no graph runner (F11).

### 8.7 QML

- `HostListModel`: `kind`, `query`, `status`, `error`. Its roles are
  generated from the row schema. It pages. On an event or a kind-wide `Resync`
  it reloads its loaded window under the same `query` and sort order (section
  5.4) without clearing the view, and diffs the replacement by row `id`. It
  never resets for one changed row. It preserves selection by row `id` for
  rows still present (dropping deleted or filtered-out ids).
- `Host.get(kind, id)` returns a `HostCall` with `status`, `value` and
  `error`. `value` is a `QVariantMap` of one row.
- `image://host/<assetId>` is an asynchronous image provider on
  `MediaUse::Thumbnail`.
- Video in QML is the timeline player item with a `MediaRef`. QML never sees
  a path.
- There is no `call(service, params)`. A string-named service has no typed
  grant and no generated row.

### 8.8 Providers

```cpp
// providers.h
namespace nodetool::host {

enum class Capability : std::uint8_t { Chat, Embeddings, Image, Audio, Video, Model3D };

struct ProviderGrants {
  std::vector<std::string> providerIds;  // empty: none
  bool providerChat = false;  // includes tool calls
  bool providerEmbeddings = false;
  bool providerImage = false, providerAudio = false;
  bool providerVideo = false, provider3D = false;
};

// Rows below are generated from Zod schemas (D5). The stream items need new
// schemas in protocol first (F71).
struct ModelInfo;      // provider id, model id, name, capabilities
struct ProviderInfo;   // id, name, capabilities, configured, unavailableReason
struct ChatMessage;    // from the message schema of protocol
struct ToolSpec;       // name, description, JSON Schema of the input as Bytes
struct ChatChunk;      // Text, Thinking, ToolCall (id, name, JSON args), Usage
struct ChatEnd;        // stop reason, usage, cost when the provider reports it

struct ChatRequest {
  std::string providerId, model;
  std::vector<ChatMessage> messages;
  std::vector<ToolSpec> tools;
  std::optional<std::uint32_t> maxTokens;
  Priority priority = Priority::Interactive;
};

struct EmbeddingRequest { std::string providerId, model; std::vector<std::string> inputs; };
struct Embeddings { std::vector<std::vector<float>> vectors; };

struct MediaGenRequest {
  std::string providerId, model;
  Capability capability = Capability::Image;
  Bytes params;                    // the provider method's parameters as JSON
  std::vector<MediaRef> inputs;    // input images or audio, read through leases
  Priority priority = Priority::Background;
};

// A running chat turn. One owning thread. The destructor cancels it.
class [[nodiscard]] ChatStream {
public:
  ChatStream(ChatStream&&) noexcept;
  ~ChatStream();
  // Worker threads only. Waits for the next chunks. An empty span: the end.
  Result<std::span<const ChatChunk>> next(std::stop_token stop = {});
  // UI thread. `chunks` runs once per batch, `end` runs once, as in rule 3.
  Task then(std::shared_ptr<Receiver> on,
            std::function<void(std::span<const ChatChunk>)> chunks,
            std::function<void(Result<ChatEnd>)> end) &&;
};

struct GeneratedMedia {
  MediaLease lease;  // a pinned cache entry, section 7.9
  std::string model;
  std::optional<double> costUsd;
};

class Providers {
public:
  virtual ~Providers() = default;
  virtual Op<std::vector<ProviderInfo>> listProviders() = 0;
  virtual Op<std::vector<ModelInfo>> listModels(Capability capability) = 0;
  virtual ChatStream chat(ChatRequest request) = 0;
  virtual Op<Embeddings> embed(EmbeddingRequest request) = 0;
  virtual Op<GeneratedMedia> generate(MediaGenRequest request) = 0;
};

// Holds a key by name. Thread-safe. Called on the Work lane only.
class SecretSource {
public:
  virtual ~SecretSource() = default;
  virtual std::optional<std::string> read(std::string_view name) = 0;
};

// ProviderOptions holds the guest bundle, the cache root, the account key
// (D18), user-set base URLs per provider, and an optional SecretSource.
// Without one, the Host uses the OS keychain (section 7.9).
//   nodetool::host::providers::open(ProviderOptions, ProviderGrants, MediaStore*)
//     -> Result<std::unique_ptr<Providers>>   // standalone, no server, no data folder

}  // namespace nodetool::host
```

- `ChatStream` follows the rules of `Op`: one callback per batch on the
  receiver's thread, then one `end`, with a value, an error or `Cancelled`.
  `~ChatStream()` silences it as `~Task()` does.
- A stop or a cancel ends `next` within T17. The turn is not resumed. The app
  sends the messages again.
- QML gets `HostChat`, a UI-thread object with `messages`, `status`, `send`,
  `cancel` and a signal per batch. It shows tool calls and takes their results
  from the app. QML never sees a key, a URL of a provider or a grant it lacks.

## 9. Performance targets

Nothing below is measured. Each line is a target, or an assumption where it
says so. A new CLI, `host-bench`, measures each one on the fake, the local
and the server backend against a loopback server and against a throttled
link (50 ms round trip, 20 Mbit/s). It prints one JSON line per measurement.

| # | Target | Measured by |
|---|---|---|
| T1 | `acquire` of a resolved local asset: p99 at most 1 ms. Resolution of 200 assets in one call: at most 100 ms. Assumption | `host-bench acquire`, 10,000 calls, and `host-bench resolve` |
| T2 | Local media: 0 bytes written to the cache | The store's `bytesCached` counter after a timeline open |
| T3 | Decode through `LeaseIo`: at least 99% of the decode rate of the same file opened by path | `lease-bench decode`, a new M1 tool with no compositor and no pacing. It decodes the same 1,800 frames of one file to the end as fast as it can, by path and by lease in turn, 11 pairs, after one warm-up pair, once with software and once with hardware decode. It compares the median rate of each pair and prints the spread. The gate needs a spread below 1%, else the run is inconclusive and fails. `nodetool-timeline --bench` stays the pacing check, because it cannot show decode capacity (F56) |
| T4 | Open a 200-clip timeline with a cold cache: the document is shown before any media byte arrives. First picture of a cached clip within 300 ms of the document | The loader report's timings (`ServerTimeline.h:18`) |
| T5 | Remote 1080p proxy on the throttled link (20 Mbit/s, 50 ms RTT, warm connection, cold media cache, 60 s 1080p30 H.264/MP4 at 6 Mbit/s, 1 s GOP, tested in `faststart` and `trailing-moov` layouts). **T5a (cold first picture):** `openReader()` to first decoded frame at `t = 0`, at most 800 ms (report asset resolution separately). **T5b (uncached seek):** `seek(30 s)` on an uncached offset to decoded frame at `t = 30 s`, at most 450 ms (two RTTs plus 256 KiB transfer plus decode). **T5c (sustained playback):** 15 s continuous playback from cold cache, 0 late frames after first picture | `host-bench partial` with the fake's scripted link, then the throttled server, printing separate lines for T5a (`faststart` and `trailing-moov`), T5b, and T5c |
| T6 | Host work on the UI thread: at most 0.2 ms per event, and 0 `WrongThread` results | The `ui-120hz.json` budgets and a counter in `Op` |
| T7 | A row `get` while a workflow job runs and while a save runs: p99 at most 10 ms. Assumption | `host-bench rows --with-job --with-save`. Today the call waits for the job (F7) |
| T8 | `list` of 200 asset rows, local: at most 30 ms to structs, one guest call, one parse per row. Assumption | `host-bench rows` and a parse counter |
| T9 | Local save of a 5 MB timeline: acknowledged within 500 ms at p95. Assumption: schema parse in QuickJS dominates | `host-bench save` |
| T10 | A blocked `wait` or `read` returns within 20 ms of a stop. `shutdown` returns within its deadline | Lane tests on the fake |
| T11 | 12 clips of 1080p playing at once: no frame late because of a byte read | The compositor's late-frame counter with the lane queue depth |
| T12 | Each service guest: at most 40 MB resident. Start is not a target: it happens once per launch, in the background (decided 2026-12-03). Assumption | `host-bench guest` |
| T13 | Local load of a 5 MB timeline through the read guest, with the compiled output check: at most 250 ms. Assumption | `host-bench load`. On a miss, section 11 R3 applies |
| T14 | Provider guest start from bytecode, all offered providers: at most 300 ms at p95, in the background. A first call that arrives earlier waits for it. Assumption: F61 measured 483 ms from source | `host-bench provider-start` |
| T15 | Time to first chunk added by the guest and Provider net, against the same fake server as Node: at most 5 ms at p95 for each of `openai`, `anthropic`, `gemini` and `groq`, with a warm connection. F62 measured up to 18.34 ms with a new connection each time (F63) | `host-bench provider-ttfc`, guest time minus Node time per vendor |
| T16 | Provider guest: at most 120 MB resident after start and at most 160 MB during 8 concurrent streams. Assumption: needs the smaller base of section 7.9 | `host-bench provider-memory` |
| T17 | A cancel or a stop ends `ChatStream::next` and runs `end` with `Cancelled` within 20 ms. The socket is closed within 100 ms. No chunk arrives after `Cancelled` | Lane tests on the fake, and `host-bench provider-cancel` against the fake server |

Each migration step records its results in this file. A target that proves
stable becomes a budget that fails CI.

### 9.1 R1 spike result, 2026-12-02

Measured on an Apple M4 Pro (24 GB, macOS 27.0) in QuickJS from bytecode, 25
runs a row unless noted, with a 5.0 MB timeline. Method, code and the changes
the guest needs are in `native/graph-runner/spikes/host-r1/README.md`.

| Target | Result (median / p95) | Verdict |
|---|---|---|
| T12 start | 534 / 552 ms. Lean bundle 286 / 292 ms | Miss |
| T12 memory | 208 MB resident. Lean bundle 149 MB | Miss |
| T9 | 975 / 1004 ms. With three changes and the lean bundle 482 / 500.1 ms, before about 9 ms of call cost | Miss |
| T13 | 428 / 543 ms with the output parse, 83 / 87 ms without it, 9 ms as stored text | Miss with the parse |

The bundle builds and runs with listed changes. One `withTransaction` commits
or rolls back the row, and the project file equals the committed row. Zod is
341 ms of a save. The attach rule (373 ms) and the stripped report (107 ms)
are more. T7 and T8 were not measured.

By R1, local document writes stay disabled, so M6 does not start. By R3, the
read guest of M4 needs a decision on T12 and T13. The start part of T12 was
settled on 2026-12-03: the read guest starts in the background when the Host
opens. On the merged tree of that day the lean start is 270 / 272 ms. M1 to M3 and M5 do not
depend on a guest.

Second run, 2026-12-03, with the compiled schema checks and one reference walk per
save, 125 saves in 5 processes (README, "Second run"): T9 ack 527 / 565 ms, miss.
The check is now 99 ms; the attach rule (166 ms), the stripped report (110 ms) and
JSON (101 ms) are the rest. T13 183 / 202 ms with the compiled output check, pass.
T12 memory after 25 saves: 264 MB live QuickJS heap, 382 MB malloc in use, about
1 GB footprint, miss. A 64 MB GC threshold lowers the heap to 174 MB and changes no
time: GC is under 10 ms per save.

## 10. Changes to agreed decisions and to #8138

These need approval.

| Agreed | Change | Evidence |
|---|---|---|
| HI-D1: `db` runs in the guest, called through the runner | It still runs in a guest, but in two service guests that take no jobs and import the real TypeScript read and write functions. Nothing runs on the job worker. A C++ read needs the rules of section 7.2 | F3 shows the guest holds a second, hand-written copy, which HI-D1 meant to avoid. F2 shows it has drifted. F7 shows reads wait for jobs |
| HI-D2: generic collections | Kept for the TypeScript interface. In C++, rows have `get` and `list`. Documents have `load` and `save` with a base revision and a result | A document save is a compare-and-set with rules and a `stripped` report (F4), not a generic patch |
| HI-D4: the native host opens the local server's data folder | Kept, with the durable `change_log` D14 (plus the M6 older-server probe) and the proof D17, after which the app opens paths that the server names. Both need small server changes | Sections 7.3 and 7.5, F32, F33, F40, F41 |
| Rule 4 and rule 8 of `host-interface.md`: no host path and no file handle crosses the interface | They hold for node code and QML. The C++ media store gives in-process C++ a reader on an open file, and no path | F14, F19, F36 |
| HI-D3: lint rule | No change | |
| `host-interface.md`: `secrets` and `providers` are not exposed to a client, and their calls run on the server | Kept for the server backend (D23). The local and fake backends and a standalone `Providers` run provider calls in a provider guest. The guest holds no key: the Host adds it per origin, as `io.fetch` with `options.auth` does (D21) | Decision of 2026-12-03, F57, F62 |

From #8138:

| Keep | Drop |
|---|---|
| The TypeScript `Host` types and the `host-boundary` lint rule | The hand-written rows and JSON string members in `host.h` (F12) |
| `GraphRunner::call`, `callAsync` and `cancelCall`, used only by the two service guests | `Transport`, `RawCallResponse` and string-named services as the C++ data path |
| `gr::SqliteSchemaGuard` and the `data_version` poll | `HostClient` (F9) |
| The row-diff logic of `HostDbModel` | `RemoteHostTransport` (F5, F6, F8) |
| The contract cases in `tst_host.cpp` and the SDK tests, as inputs to the new suite | The public link to the graph runner (F11) and QML `call(service, params)` |

#8138 stays open and merges on its own schedule (Matthias, 2026-12-02). This
work stacks on its branch, so it does not land a second copy of the TypeScript
half. The C++ in the Drop column arrives with #8138. M4 deletes each part when
its replacement exists.

## 11. Risks

| # | Risk | Response |
|---|---|---|
| R1 | `@nodetool-ai/models` documents and `document-services` do not bundle for the guest as they are, or Zod validation of a 5 MB timeline in QuickJS misses T9 (500 ms). F30 covers the models, not the document classes. `withTransaction` and the file sync need `AsyncLocalStorage`, project folder writes and the folder lock in the guest (F45, F51) | Run a standalone bundle and 5 MB QuickJS Zod parse spike in M0 or in parallel with M1 to M3 before committing to M4's guest architecture. If it fails, local document writes stay disabled and the app uses `nodetool_host_server` |
| R2 | The read functions of a row kind are in router code and do not bundle for the guest (F35) | M4 moves the read functions of each kind it serves to a shared package first. A kind that has not moved is not served locally |
| R3 | T7, T8, T9, T12 or T13 fail in QuickJS | A kind moves to a C++ read only under section 7.2. Saves stay in TypeScript |
| R4 | A sparse part file behaves differently on Windows or on a file system without sparse files | Probe sparse-file support (including `FSCTL_SET_SPARSE` on Windows) at cache-root init. The block bitmap is the authority, and the store falls back to a sequential fetch where sparse files are unsupported, with the F18 resume |
| R5 | A container that needs many small seeks makes a remote read slow | The proxy is the default for picture. T5 measures it. A reader that seeks more than 8 times a second raises its entry's fill priority |
| R6 | SQLite writers collide: the job guest, the write guest, other apps | WAL with the 5 s busy timeout. A TSan test runs a job that writes while a save runs |
| R7 | Extracting `AssetCache` and `ServerClient` wire helpers breaks callers that stay on them (section 12) | M2 leaves forwarding headers in `timeline-player/src/server`. M8 deletes only the `AssetCache` forwarding header and keeps `ServerClient` for post-M8 callers |
| R8 | `LeaseIo` is slower than FFmpeg's file protocol, or a reader cannot take custom I/O | T3 decides. On a miss the buffer grows first. A path accessor with an identity check after open is the last resort and needs a new decision |
| R9 | `change_log` grows unboundedly or a server cache serves a stale entry before its 250 ms poll ticks | Bound `change_log` to 10,000 rows or 24 hours (with `Resync` fallback on pruned `seq`), and check `PRAGMA data_version` before serving a cached entry on the server |
| R10 | An older server opens a migrated database without reading `change_log` or taking any lock (the triggers log its writes), so its caches and web clients miss native writes (`packages/models/src/migrations/runner.ts:330-369`) | Accepted on 2026-12-02. The probe of section 7.5 disables local writes when an older server answers. It does not block M6 |
| R11 | The four fixes of F58 are not on `main`, and a new provider change can add another Node-only call | Land them first in M9. A CI check bundles the provider guest and loads and instantiates every offered provider in QuickJS. `harness gate` selects it for changes under `packages/runtime/src/providers` |
| R12 | Live vendors behave differently from the fake: TLS, HTTP/2, real rate limits, long streams (F65) | M9 runs one live chat with a tool call for `openai`, `anthropic`, `gemini` and `groq` with real keys, outside CI. A failing vendor is not offered |
| R13 | A large generated video passes through guest memory, because provider code reads the body into a `Uint8Array` | The 512 MiB body limit and T16. A later step gives `Response.blob()` a file-backed `Blob` that the Host writes to the cache without the heap |
| R14 | A provider sends its key in a way that the injection of section 7.9 does not cover, or provider code copies the placeholder to another host | Injection is per origin, with the placeholder checked. A request to another origin never carries a key. M9 checks each offered provider and keeps a test per auth mode |
| R15 | Several streams in one runtime starve each other, or one provider's error leaves state that breaks another (F65) | The limits of section 6.3. A test runs 8 streams and 2 generations at once on the fake server under TSan, with one failing stream |

## 12. Migration

Each step is one PR or a short series. Each leaves the timeline working.

| # | Step | Done when |
|---|---|---|
| M0 | Approve section 10. Stack on #8138, which brings the TypeScript types and the lint rule. Run the R1/R3 QuickJS bundle and 5 MB Zod parse spike (can run in parallel with M1 to M3, must finish before M4) | The decisions are recorded in `host-interface.md`, and the QuickJS spike numbers are recorded before M4 starts |
| M1 | **First slice: prove lease-backed local playback.** Minimum `nodetool_host_core` (`result.h`, `media.h`: local-file `MediaLease`, `ByteReader`, `setThreadRole`) with no lanes, no `Op`, no fake backend, no remote scheduling, and no guest startup. `LeaseIo` extracted from `InputIo`. One picture decoder (`FfmpegDecoder`, `FfmpegSource`, `SourcePool`) and the audio reader (`AudioSource`) read through a lease. `FrameCache` loses its static and keys by `cacheKey()`. Local files only, no asset resolution | T3 passes on `lease-bench decode` (uncapped, the same frames by path and by lease). `nodetool-timeline --bench` shows no pacing regression. T2 passes (0 bytes written to cache playing a local fixture timeline from an asset folder). Safe reader teardown passes: an active or stopped `ByteReader` ends cleanly within the F37 grace time under ASan, UBSan, and TSan |
| M2 | `Op<T>`, `Task`, `Receiver`, `Work` and `Net` lanes, `nodetool_host_fake`, `nodetool_host_cache`, and `nodetool_host_server` media. `AssetCache` and the transport helpers of `ServerClient` move. Whole-file fetch by priority using existing server asset URLs, with `Authorizer` on Work and the `userKey` of D18. Resolution uses `assets.get` and the existing `storage.localPaths`. The timeline opens before its media (D4). The server writes `server.instance.json`, answers the folder nonce, and answers the existing instance nonce unchanged. Media and ready proxies in place after the proof (D17). The server notifies on a finished proxy (F47) | T4 passes. T10 passes on the fake (blocked `Op::wait` or `ByteReader::read` returns within 20 ms of stop, `shutdown` returns within deadline). A test server behind a port forward with no shared folder falls back to the cache, and so does one whose data folder path differs. An asset in a project folder and a linked asset play in place with 0 bytes cached. An existing `ServerClient` with an expected instance still writes to the upgraded server. With empty grants, `acquire` returns `NotGranted` for asset, package and file references, also when the bytes are in the cache. `resolve` fails each denied reference only, and `prefetch` of a denied reference does nothing (section 7.7). A token refresh that takes 2 s delays no running transfer and keeps the same cache folder. The loader report shows no download before the document. The sign-out test of `AssetCache` passes on the new store |
| M3 | `/api/storage` sends a strong `ETag` and honors `If-Match` from one open handle (F38). Partial entries: 256 KiB durable blocks, progressive in-memory readability, 256 KiB cold-start and seek ranges growing to 2 MiB sequential read-ahead, strong validator checks (`If-Match`, `ETag`, `Content-Range`, single-stream fallback when unavailable), `fsync` and atomic bitmap persistence on `Work`, signed-URL refresh, and the 6-slot priority scheduler on `Net` | T5a (`faststart` and `trailing-moov`), T5b, T5c, and T11 pass. Same-size replacement between range requests fails validation, returns `Conflict` to existing readers with zero spliced bytes, and re-acquires cleanly. Unavailable-validator endpoint falls back to single stream. An endpoint that answers every `Range` with a `200` and a stable strong `ETag` gives one sequential stream and no second request. A body that ends early resumes. An expired signed URL resumes when the validator matches and starts again when it differs. On Windows, two readers of one lease read at the same time, promotion succeeds under open readers, and a final file that another process holds open counts as promoted. Crash between chunk data write and bitmap persistence re-fetches unrecorded blocks and never serves unwritten bytes. A stop during a blocked remote read passes TSan |
| M4 | `Read` lane and read guest, `Rows` read-only: `generate:host-cpp`, the `native/graph-runner` work of section 7.1, shared read functions that never write moved out of routers (R2), an `assets.resolve` batch procedure for original, proxy and thumbnail (with paths under the rules of `storage.localPaths`), the proxy audio track and flag if Q4 is approved, server row reads, `PRAGMA data_version` with kind-wide `Resync` on each advance (section 5.4), `Resync` on each `/ws` subscription, `/ws` changes with `writer_instance` and `schema_version` (F46), `watchFiles` in place of the second `/ws` connection (F48), `nodetool_host_qt`, and `HostListModel` (`nodetool_host_qml`). `NodeTool.Media`'s asset list stops polling | T1, T7 (with a running workflow job), T8, and T12 (read guest) are recorded. The same row cases pass on local, server, and fake. Direct server `/ws` commits emit precise events. The first offline search of an existing Personal project with loose rows returns them under `query_only`. A rename that moves an asset out of the first page of a ranked search brings the next asset and a new cursor into the window. A delete during a `/ws` disconnection disappears after the reconnect. A lone `Background` list on an idle Host starts. A QML thumbnail with empty grants shows no image. A name-only save after the app's own save is not dropped as an echo. A read that waits on a locked database returns from `wait` within T10, and shutdown meets its deadline. Cross-process deletion test passes: app A deletes a document in SQLite and app B removes it from an open filtered, paginated `HostListModel` while preserving query, sort order, and selection on another row |
| M5 | `saveDocument`, `createDocument`, and `removeDocument` move to `packages/document-services` in the three phases of section 7.4, with `mutationId` and `document_mutations` replay, `currentUpdatedAt` on a conflict, `projectId` in the result and the cadence read from the version table. Router wraps them. Server `Documents`. `AutosaveController` saves through the Host with lost-ack recovery | Router tests pass unchanged, except the cadence tests, which reset the process map today and then use version rows. A crash between phase 2 and phase 3 is repaired by a replay. A replay of A after B leaves B in the row and in the project file. Two overlapping deliveries of one `mutationId` both succeed on SQLite and on Postgres. `tst_sync` and autosave tests pass. T6 passes. No `ServerClient::mutate` on the UI thread. Router contract tests pass for replayed `mutationId` (single snapshot, `replayed = true`), lost-reply plus edit B plus reconnect preserving B, and a genuine concurrent writer edit raising `Conflict` |
| M6 | Blocked on the R1 spike. Land the `change_log` migration with its SQLite triggers, the `change_log` row for a finished proxy, server `data_version` and `change_log` reader, and older-server probe first (D14). Then land the `Write` lane and write guest, and delete `models-documents.mjs`. Run the save and lost-ack contract suite on router and guest | The save and lost-ack contract suite passes byte for byte on router and write guest. T7 (with job and concurrent save), T9, T12 (both guests), and T13 are recorded. The timeline opens and saves with no server process. A live local server invalidates its cache and publishes `/ws` events for a native write. A log row for a delete reaches the owner and a collaborator and not an unrelated user. A raw SQL delete from another connection gives a `Deleted` event. A dropped trigger gives `Resync`. An older server that the probe detects keeps local writes disabled (`ServerOwnsFolder`) |
| M7 | The remaining timeline readers move: `TimelineList`, `AssetBrowser`, `LibraryScrub`, `EntityLibrary` reads, `MediaPreviews`, `ShotScan`, `PreviewDuration`, the frame exporter | No file in the moved areas includes `server/AssetCache.h` or `server/ServerClient.h` |
| M8 | Delete the `AssetCache` forwarding header and the old loader loop (keeping `ServerClient` for the post-M8 callers below). Turn stable targets into CI budgets | `openServerTimeline` has no fetch loop and CI enforces the stable budgets |
| M9 | Needs M2 only, and runs in parallel with M3 to M8. The fixes of F58 land on `main`. The Web APIs of F59 move into `native/graph-runner` with ASan and TSan tests. `nodetool_host_providers`: the provider guest and its bundle, Provider and Provider net lanes, `SecretSource` and `KeychainSecretSource`, the egress table, `Providers` on the local and fake backends and standalone, the provider grants and `HostChat`. The standalone chat test app, `nodetool-chat-test` in `native/chat`, chats through the Host with no server and no data folder, behind its `ChatBackend` seam | The chat app streams a reply and runs a tool call against the fake server with no NodeTool server process, offscreen. T14 to T17 are recorded and T17 passes. The C1 check of R11 passes in CI for every offered provider. A redirect from an allowlisted origin to a loopback address is refused. A redirect to another public origin arrives without the key. A memory dump of the guest heap after a call holds no key. With no `providerImage` grant, `generate` of an image returns `NotGranted` and makes no request. An image from `fal_ai` on the fake server plays from its `MediaLease`. The live check of R12 is recorded for four vendors |
| M10 | Server `Providers`: chat and generation through the server (D23). `ai/` and `aiassist/` move from `ServerClient` to it | The provider cases of M9 that need no local guest pass on the server backend. `ai/` and `aiassist/` include no `ServerClient.h` |
| M11 | Needs M4. `Host::rows()` on core, with local, server and fake implementations (D27) | The row cases of M4 pass through `Host::rows()` on all three backends |
| M12 | Needs M9, and the write guest of M6 for setting writes. Secrets need no guest and can land first. Before M13 to M16, because the local chat needs it now. `nodetool_host_secrets` and `nodetool_host_settings` (D28, D29), the `settings` module (S7), Q8. The chat's key card and "Always allow" use them | The chat saves a key in its UI and streams a reply after a restart with no environment variable. "Always allow" survives a restart. A guest heap dump holds no key |
| M13 | Needs M12 and M6. The `chat` module (S8) on the write guest. The chat stores threads and messages locally | A thread survives a restart. Rewind and versions pass the router cases |
| M14 | Needs M6. Asset writes and out-of-process readers (D30), the `library` module (S9) | An import and a generated result appear as assets on local and server. A child reads a pinned entry, and eviction waits until it exits |
| M15 | Needs M11. `nodetool_host_runs` and `nodetool_host_generations` (D31, D32) | The node editor runs a workflow with no server process and cancels it within T10 |
| M16 | Needs M11. `nodetool_host_files` (D33), the `appState` module (S11) | The files panel and the model picker run with no server process |

What stays on `ServerClient` after M8: generation and assistant calls
(`ai/`, `aiassist/`) until M10, music jobs, remix, the Premiere transfer, provider
settings, the model catalog, activity, and uploads. These start runs or call
server features. Row writes stay there too: asset import, entity edits and
project edits (sections 7.4 and 7.8).

### 12.1 What each native app needs

Read from the code on 2026-12-03. "Today" names the server calls the app
makes. Libraries with no data access are left out: code-editor, dock,
entities, jobs, media-player, storyboard, audio-io, juce-bridge, kernels,
instruments, vst-host, ui_primitives, parity, realtime and gpu-preview.

| App | Today | Host APIs | Modules | Blockers | Milestones |
|---|---|---|---|---|---|
| chat | `/ws` tRPC: `threads.*`, `messages.*`, `settings.providerCatalog`, `settings.secrets.upsert`, `assets.get/search`. Local mode: `HostProviderChatBackend` | Providers, Secrets, Settings, Rows, Media | `chat`, `settings`, `providers` | Keys only from environment variables (`HostProviderChatBackend.cpp:96`). "Always allow" is not kept (`:349`). Threads live in a `QHash` (`:154`). `main.cpp:91` needs `--server` | M12, M13, M11 |
| timeline | `assets.*` (import, proxy, relink), `jobs.*`, `generations.*`, `scripts.*`, `storyboards.assembleNative`, `settings.*`, `settings.secrets.*`, `models.llmByProvider`, Premiere export. Autosave already uses `Documents` | Media, Documents, Rows, Secrets, Settings, Generations, Runs, Files | `documents`, `library`, `providers` | Activity, assist, provider settings and the asset browser call tRPC directly | M7, M10, M12, M14, M15 |
| timeline-player | Compat `ServerClient` and `AssetCache` (`ServerTimelineLoader.cpp:44`) | Media, Documents | `documents` | The legacy loader loop | M7, M8 |
| node-editor | Through `EditorHost` only (node-editor migration A8, 2026-12-05): `Rows`, `Documents`, `Runs` (local graph runner or server `/ws`), `Secrets`, `Settings`, `Media`, and `EditorRpc` for `packs.*`, `worker.*`, ComfyUI, `runs.*` traces and versions. No Qt network class under `src/` | Runs, Files (catalog), Rows, Documents, Secrets, Settings, Media | `documents`, `reads`, `library`, `settings` | Workers, ComfyUI, packs, generations and the cloud account have no local backend (`Errc::Unsupported`). Local `versions.*` reads are being added | M11, M12, M15, M16 |
| model-picker | `models.*` (all catalog lists, `rankedKeys`, `huggingfaceCacheStatus`), `settings.providerCatalog` | Providers, Files (catalog), Secrets | `providers` | The whole catalog comes from the server | M12, M16 |
| files | `/api/workspaces/`, `/api/assets` | Files, Rows, Media | `library` | Listing goes through the server | M11, M16 |
| game | Host mode through `GameHost`: Documents for the game, Media for its assets, the ServerSession in remote mode and Secrets in local mode ([game-editor-migration.md](game-editor-migration.md)). File mode reads JSON files | Media, Documents, Secrets | `documents` (`nativeGames`) | The `projectId` and `replayed` fields of the server `nativeGames` save (N6) | S10 |
| account | Cloud `workflows.*`, `timeline.*`, `assets.collect`, `/api/sync/capabilities` | Server backend only | None | Cloud by design | None |
| account-helper | None | None | None | None | None |
| script, storyboard | Documents through the timeline's Host. `ScriptAuthoring.cpp:105` builds a URL only | Documents, Rows | `documents` | None found | M5, M6 |

## 13. Questions

| # | Question |
|---|---|
| Q1 | Do you approve the change to HI-D1 in section 10 (two call-only service guests with shared TypeScript functions and no C++ SQL initially), gated on the pre-M4 QuickJS bundle and 5 MB Zod parse spike (R1/R3)? |
| Q2 | Do you accept Design A (`change_log` committed in each write transaction, D14) over Design B (OS file lock)? R10 is accepted |
| Q3 | Do you accept D17? It adds `server.instance.json` and the nonce answer to the server. After the proof, the app opens paths that the server names, because project media is outside the data folder (F40). The earlier draft never used a server path |
| Q4 | Should server proxies carry audio (or a paired audio proxy sidecar)? Recommended yes: reading audio from an interleaved high-bitrate original pulls full original video packets across a remote link and starves picture reads (section 4.5, F21) |
| Q5 | Is one media cache for all native apps of a user acceptable, with one 20 GiB default budget (sharing completed entries between apps of one account (D18), and isolating per-process partial entries per section 4.3)? Today the cache belongs to the timeline |
| Q6 | Answered on 2026-12-02: #8138 stays open and merges on its own schedule |
| Q7 | Do you accept D23: the server backend calls the server for providers, and the guest runs only on the local and fake backends and standalone? Recommended yes. The other way copies a server account's keys to the device and bypasses the cloud credential rule (F68) Answered on 2026-12-03: yes, as recommended. |
| Q8 | Should the local backend also read the provider keys that the user saved in NodeTool's settings, the encrypted `Secret` rows (F68)? Recommended yes, in a step after M9: C++ decrypts the row with the master key that `KeychainStore` reads from the keytar item. Without it, the user enters each key a second time for native apps Answered on 2026-12-03: yes, as recommended. |
| Q9 | Should first-party apps get `claude_agent_sdk` through a spawn grant with an executable allowlist (F64), while mini-apps never get spawn? Recommended yes, after M9, as its own milestone. It is the only non-HTTP provider that ran live Answered on 2026-12-03: yes, as recommended. |
| Q10 | Does a mini-app's media generation need a spend limit per session, shown and confirmed by the host app, in addition to the grants? Recommended yes: a grant says what an app may do, not how much it may spend Answered on 2026-12-03: yes, as recommended. |
| Q11 | Setting writes need the write guest of M6, which waits on the R1 spike. Should M12 write the two chat settings (tool rules, permission mode) through the read guest's connection opened for writes, before M6? Recommended no: one write path (D7). Secrets land first, since they need no guest |
| Q12 | Do you accept D30: a child process gets a read-only path to a pinned complete entry, and the parent holds the lease until the child exits? Recommended yes. The other way streams bytes to the child over a pipe and doubles the copy |
