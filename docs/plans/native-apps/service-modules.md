# Service modules

This page plans one form for the TypeScript guests of the native Host. A
service module is a set of typed procedures with a manifest. The server runs
it in Node. The Host runs it in QuickJS. A caller on either side uses the same
procedure names and types and does not know where the code runs. Nothing here
is built.

Codes on this page: `D` is a decision, `R` a risk, `Q` a question, `S` a
migration step. Codes of the [Host page](host-interface-native.md) carry the
prefix `H:`, for example `H:D7` and `H:M6`. Paths are in the worktree
`nodetool-host` on branch `feat/host-native`.

## 1. Current state

Four guests exist or are planned. Each one repeats the parts in the left
column in its own way.

| Part | Job guest (`native/graph-runner/guest`) | #8138 service (`host.db.*`) | Write guest spike (`spikes/host-r1`) | Provider guest (`native/host/providers`) |
|---|---|---|---|---|
| Entry global | `__nodetool` with node methods (`entry.mjs:443`) | `__nodetool.callService(service, json)` (`entry.mjs:443`, `host/context.mjs:1184`) | `__nodetool.call(op, text)` (`entry.mjs:6-9`) | `__providers.chat/turn/listModels/cancel(id, json)` (`guest/entry.mjs:150-156`) |
| Procedure names | Node types | A string split at run time, `host.db.<collection>.<op>` (`context.mjs:1197-1211`) | Export names of `service.mjs` (`service.mjs:41-252`) | Four fixed methods |
| Result | Node outputs | One JSON string (`graph_runner.h:203`) | One string | `__host.emit(id, json)` then `__host.end(id, json)` (`guest/entry.mjs:83-102`) |
| Error shape | Kernel errors | `serviceError(code, message)` (`context.mjs:1145`) | A thrown error | `{name, message, status}` as text (`guest/entry.mjs:34-44`) |
| Cancel | Run control | `__hostAbort.cancel()` and a 500 ms grace (`graph_runner.cpp:80`, `874`) | None | An `AbortController` per call id (`guest/entry.mjs:62`, `155`) |
| Bundle script | `guest/build.mjs` with the module contract (`module-contract.mjs:1-36`) | Same bundle | `bundle.mjs:31-46`, the same plugins plus in-memory contract edits (`contract-changes.mjs`) | `guest/build.mjs:76-91`, its own esbuild call, a blocked-module proxy and no contract (`build.mjs:18-59`) |
| Node built-ins | Contract table and `guest/host/*.mjs` | Same | Nine copied shims in `spikes/host-r1/guest/` | Every built-in throws at use (`build.mjs:30-58`) |
| Slice of `@nodetool-ai/runtime` | `guest/host/runtime.mjs` | Same | `spikes/host-r1/guest/runtime.mjs` | `guest/runtime-slice.mjs:5-33` |
| Service code | Real packages | A hand-written copy of the document rules, 652 lines (`host/models-documents.mjs:2`) | The real `document-services`, with a copied package directory (`spikes/host-r1/packages/`) | The real provider classes and `processChat` (`guest/entry.mjs:5-9`, `agent-turn.mjs:4-6`) |
| Runtime owner | `GraphRunner` worker | `GraphRunner::runServiceCall`, one call at a time (`graph_runner.cpp:831`) | `gr::Guest` directly (`README.md:213-214`) | Its own `JSRuntime` on its own thread (`providers.cpp:360-364`, `715`) |
| Load form | Bytecode | Bytecode | Bytecode | Source through `JS_Eval` (`providers.cpp:407`, `providers.h:77`) |
| Web and timer APIs | `guest/host/fetch.mjs`, `timers.mjs` | Same | Same | C++ copies in `src/web/` and `providers.cpp:679-682` (`CMakeLists.txt:22-33`) |
| Memory rule | Idle collection (`graph_runner.cpp:1019`) | Same | A copy of that rule (`host_r1.cpp:232-234`) | A 512 MiB limit (`providers.cpp:363`) |
| Request marshal in C++ | Generated node types | Hand-written rows (`H:F12`) | `nlohmann::json` in the spike | Hand-written JSON, with tool arguments encoded twice (`guest/entry.mjs:46-59`) |

Three more facts shape the plan.

1. The agent loop spike holds a fifth slice of the runtime package and a
   third bundle script (`guest/spikes/agent-loop/FINDINGS.md:12-15`,
   stub list items 1 to 5).
2. The provider guest is not a `gr::GraphRunner`, although `H:7.9` says it is.
   `GraphRunner::call` runs one call to its end before the next
   (`graph_runner.cpp:831-900`). A chat stream needs many calls open at once
   (`H:6.1`, lane Provider). So one loader must serve two schedulers.
3. The server calls the shared code as a plain function today. The storyboard
   router calls `saveDocument({... host: documentSaveHost})`
   (`packages/websocket/src/trpc/routers/storyboards.ts:97-106`). The `host`
   argument is the server's own half of the save
   (`packages/websocket/src/lib/document-save-host.ts:7-15`). This is already
   a small environment interface.

## 2. Position

The starting idea is correct in its core: a manifest, typed procedures, one
loader, one build, and grants that come from the manifest. The evidence argues
against four parts of it.

| Starting position | Evidence | This plan |
|---|---|---|
| One capability interface with SQLite read and write, folder access and fetch, implemented by Node and by the Host | The value of a guest is that it runs the server's code with no change (`H:D7`, `H:F35`, `H:F57`). That code calls `better-sqlite3` through `@nodetool-ai/models`, `Workspace` and `fetch`. 49 of 62 providers ran with no source change (`H:F57`). A new `caps.db.query` interface means a rewrite of the models layer and of every provider | D3. The manifest declares needs. Module code keeps the standard APIs. The Host builds those APIs from the grants. A small typed `CallContext` carries only what has no standard API |
| A `secrets` capability | The guest never holds a provider key (`H:D21`). The Host adds the key per origin (`H:7.9` Keys) | D4. A module names a secret and the origins that may receive it. No procedure reads a secret value on the Host |
| Compiled checks on both sides | The compiled input check of a 5 MB timeline takes 99 ms in QuickJS, and the save acknowledges in 527 / 565 ms against the 500 ms of `H:T9` (`spikes/host-r1/README.md:51-55`, `H:9.1`). A second check per direction doubles that cost | D6. One check per direction, inside the module. C++ and the TypeScript client use generated types and codecs, which cannot build an invalid shape |
| A generated C++ binding for every procedure | Documents cross as bytes with a `DocumentCodec` (`native/host/core/include/nodetool/host/documents.h:56`). Stream items have no schema yet (`H:F71`). `H:D13` forbids QuickJS and JSON types in the core headers | D7. The generator writes the transport layer below `Documents`, `Rows` and `Providers`. Those three interfaces stay hand-designed |

One more point. The word "capability" has three meanings in this repository
already: an agent tool spec (`docs/AGENTS.md`, "Built-In Capabilities"), a
graph-runner host operation (`guest/host/plugins.mjs`), and a provider kind
(`native/host/providers/include/nodetool/host/providers.h`, `enum class
Capability`). This page says **need** for what a manifest declares and
**grant** for what the Host gives, as `H:7.7` does.

## 3. Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | A service module is one TypeScript package entry that exports `defineModule({...})`. The manifest is data in that call. The build writes it as `<module>.manifest.json` next to the bundle | One source for the server, the Host and the generator |
| D2 | A module and an instance are different things. A module is a bundle and a manifest. An instance is one runtime with one set of grants on one lane. The Host creates instances | The read guest and the write guest share one bundle and differ in the connection mode only (`H:7.1`) |
| D3 | Needs are declarative. Module code uses the Web and Node subset that the module contract provides. The Host installs only the APIs that the grants allow. On the server the same code uses Node's own APIs | Section 2, row 1 |
| D4 | A fetch need lists origins and, per origin set, the secret name that the Host injects. Any other URL runs under `safeFetch` and never gets a key | `H:D21`, `H:D22`, `H:F66` |
| D5 | Every procedure has one of two shapes: `call` (one result) or `stream` (items, then one result). Every call has an id and an `AbortSignal`. Cancel is part of the contract for both shapes | Section 1, rows Result and Cancel |
| D6 | The module checks its input and its output with compiled checks from `@nodetool-ai/protocol/schema-checks`. A procedure may mark its output `trusted` when the module built it from checked parts. The other side does not check again. On the server a tRPC router keeps its `.input`, because the web client's input types come from it (`inferRouterInputs`) and the error formatter derives `UNKNOWN_FIELDS` and `zodError` from the tRPC input error (`error-formatter.ts`). That router is then the one input check: it calls the module through `createNodeClient(module, env, { inputChecked: true })`, which skips the module's input check. The guest entry always checks | `docs/schema-checks.md:3-9`, `H:T9`, `H:T13` |
| D7 | `generate:service-modules` reads the manifests and writes a TypeScript client and a C++ transport header per module. The C++ header uses the generated structs of `H:D5` and `Bytes` for documents. It is private to the backend libraries | `H:D13`, `documents.h:56` |
| D8 | A transaction never spans two calls. A procedure declares `transaction: true`, and the runtime runs the whole procedure in one `withTransaction`. A procedure that opens its own transactions leaves `transaction` out, and its manifest entry says `transaction: false`. `documents.save` is such a procedure: `saveDocument` holds its effects in its own transaction (`withHeldEffects`) and runs its third phase after the commit, so the procedure as a whole cannot be one transaction. A module with either kind of write procedure declares `concurrency: "serial"` | The single-slot `AsyncLocalStorage` is correct only with one call at a time (`H:7.1`, `README.md:181-182`) |
| D9 | Lane, thread, priority, queue order, back-pressure and memory limits belong to the Host. A manifest states facts the Host needs for placement (`concurrency`, `effect` per procedure) and no thread or priority | `H:D10`, `H:D16`, `H:6.1` |
| D10 | One loader, `gr::ModuleRuntime`, on `gr::js::Engine`. It loads bytecode, installs granted APIs, and runs one of two schedulers: serial or concurrent | Section 1, fact 2. `Engine` already compiles and loads module bytecode (`native/graph-runner/src/js/engine.h:137-146`) |
| D11 | On the server a procedure call is a direct function call with typed values. No JSON step and no second runtime | A 5 MB `JSON.stringify` plus `JSON.parse` costs about 19 ms in Node for no gain (`README.md:26`) |
| D12 | First-party modules only. The manifest carries `hostApi`, `version` and a bundle hash from the first version, so signing can be added later without a format change | Section 8 |
| D13 | The job guest is not a service module. It keeps its node protocol. It shares the build library and the loader's API installers | Its entry is the kernel protocol, not procedures (`guest/entry.mjs`) |
| D14 | A router is a module only when its procedures are database rules that both sides need. A router that owns bytes, keys, processes, files or a local install is a Host API (`H:D27` to `H:D33`). A router about accounts, money, other users or the cloud stays on the server. Section 12 sorts every router | Section 12 |
| D15 | A rule that a module needs moves out of `packages/websocket` into the module's package before the module is built, as `documents` did in S1. Examples: `tool-permission-rules.ts`, `lib/app-instances-service.ts`, `deriveThreadTitle` in `routers/threads.ts:51` | The guest cannot bundle `packages/websocket` (`H:R2`) |

## 4. Interfaces

### 4.1 TypeScript

A new package `packages/service-module` holds the types and `defineModule`.
It imports nothing but types.

```ts
export interface Check<T> { parse(value: unknown): T }   // a schema-checks facade

export interface Needs {
  db?: "read" | "write";                 // the NodeTool database, through @nodetool-ai/models
  folders?: "read" | "write";            // project folders of the granted scope
  fetch?: { origins: string[]; secret?: string; baseUrlSetting?: string }[];
  publicFetch?: boolean;                 // other URLs, under safeFetch, never with a key
  sandbox?: boolean;                     // a CodeAct sandbox session owned by the Host
  spawn?: string[];                      // executable names. First-party only (H:Q9)
}

export interface CallContext<Item = never> {
  readonly callId: string;
  readonly signal: AbortSignal;          // cancel and shutdown
  readonly caller: { userId: string; projectId?: string };
  emit(item: Item): void;                // stream procedures only
  log(level: "debug" | "info" | "warn" | "error", message: string, fields?: object): void;
  now(): number;                         // milliseconds, from the host clock
}

export interface Procedure<I, O, Item = never, Env = unknown> {
  shape: "call" | "stream";
  effect: "read" | "write";              // the Host routes by this (D2)
  transaction?: boolean;                 // D8
  input: Check<I>;
  output: Check<O> | { trusted: true };  // D6
  item?: Check<Item>;
  run(input: I, ctx: CallContext<Item>, env: Env): Promise<O>;
}

export function defineModule<Env, P extends Record<string, Procedure<any, any, any, Env>>>(m: {
  name: string;                          // "documents", "rows", "providers"
  version: number;                       // rises on any procedure or schema change
  hostApi: 1;                            // the loader contract of section 5
  concurrency: "serial" | "concurrent";
  needs: Needs;
  procedures: P;
}): ServiceModule<Env, P>;
```

`Env` is the module's own environment type, for the parts that differ by
runtime and have no standard API. `SaveHost` is the first one
(`document-save-host.ts:7`). The server passes its object. The guest entry
passes the guest's object. `Env` holds no secret value and no thread.

The guest entry is generated. It replaces the three hand-written entries of
section 1:

```ts
import { documents } from "@nodetool-ai/document-services/module";
import { serveModule } from "@nodetool-ai/service-module/guest";
serveModule(documents, guestEnv);        // installs globalThis.__module
```

### 4.2 Guest protocol

`serveModule` installs one global with three functions. The Host installs one
global with two.

| Direction | Function | Meaning |
|---|---|---|
| Host to guest | `__module.manifest()` | The manifest as JSON. The loader compares it with the file |
| Host to guest | `__module.start(callId, procedure, caller, payload)` | Starts a call. `payload` is a JSON string or a `Uint8Array` |
| Host to guest | `__module.cancel(callId)` | Aborts the call's signal |
| Guest to Host | `__host.emit(callId, item)` | One stream item |
| Guest to Host | `__host.end(callId, result)` | Exactly once per call: `{ok, value}` or `{ok: false, error}` |

One error shape for all modules: `{code, message, status?, issues?, data?}`.
`data` carries what a caller needs to act: `currentUpdatedAt` on `Conflict`,
`unknownFields` on an `Invalid` input refused only for undeclared keys
(`UNKNOWN_FIELDS`). `NotFound` has no data. An input check adds `data` to the
error it throws, and a module's `errorOf` adds it to its own refusals. `code` is
one of the `Result` codes of the Host (`NotGranted`, `Conflict`, `Invalid`,
`Unauthorized`, `Cancelled`, `Unsupported`, `Internal`). `issues` holds the
check issues with their paths. After a cancel the guest sends `end` with
`Cancelled` and no later `emit` (`H:T17`).

### 4.3 C++

The loader, in `native/graph-runner`:

```cpp
namespace gr {

struct ModuleGrants {                      // built by the Host from the manifest's needs
  std::optional<SqliteGrant> db;           // path, query_only, schema guard
  std::vector<FolderGrant> folders;        // roots, writable
  std::shared_ptr<const EgressTable> egress;   // origins, key injection, safeFetch
  bool sandbox = false;
  std::vector<std::string> spawn;
};

struct ModuleLimits { std::size_t heapBytes; std::size_t stackBytes; };

// One instance. Thread affinity: every method runs on the owning lane thread,
// except cancel(), which is thread-safe.
class ModuleRuntime {
public:
  static Result<std::unique_ptr<ModuleRuntime>> load(
      std::span<const std::uint8_t> bytecode, const ModuleManifest& expected,
      ModuleGrants grants, ModuleLimits limits);
  CallId start(std::string_view procedure, const Caller& caller, Payload payload,
               ItemSink onItem, EndSink onEnd);   // sinks run on the lane thread
  void cancel(CallId id) noexcept;
  void pump(std::stop_token stop);         // runs jobs, timers and I/O completions
  void collectIfIdle();
};

}  // namespace gr
```

`load` fails with `NeedNotGranted` when the manifest names a need that the
grants lack, and with `ManifestMismatch` when the bundle's manifest differs
from the file. A serial instance refuses `start` while a call is open. The
Host queues calls, so the refusal is an assertion and not a queue.

The generated transport header, private to a backend library:

```cpp
// generated: documents_module.h
namespace nodetool::host::modules::documents {
Op<SaveResult> save(ModuleInstance& write, const Caller&, const SaveRequest&, Priority);
Op<DocumentEnvelope> load(ModuleInstance& read, const Caller&, std::string_view id, Priority);
}
```

`ModuleInstance` is the Host's pair of a `ModuleRuntime` and a lane queue.
`nodetool_host_local` implements `Documents::save` with one line that calls
the generated function. The public headers of `H:8` do not change.

## 5. Runtimes

| | Server (Node) | Host (QuickJS) |
|---|---|---|
| Load | An `import` of the module | Bytecode, checked against `hostApi` and the bundle hash |
| Call | `client.save(input, caller)` calls `run` directly (D11) | The generated header encodes, posts to the lane, decodes |
| Needs | Present already: the process has the database, folders and network. The server checks at start that each need has a provider and fails the start with the need's name | The Host maps needs to grants. A need with no grant fails `load` |
| Database | `@nodetool-ai/models` on the server's adapter | The same package on the guest `better-sqlite3` shim (`guest/host/sqlite.mjs:1-20`), with `query_only` for a read instance |
| Fetch with a key | The provider reads its key through `getSecret` (`H:F69`) | The provider gets the placeholder. Provider net adds the key on listed origins (`H:D21`) |
| Transaction | `withTransaction` on `AsyncLocalStorage` | The same call on the single-slot store (D8) |
| Cancel | The request's `AbortSignal` | `ModuleRuntime::cancel`, then `sqlite3_interrupt` and a transfer abort from the Host (`H:7.1`, `H:F62`) |
| Clock and logs | `Date.now`, `createLogger` | Host clock, Host log sink with the module name and call id |

The server needs one new piece: `createNodeClient(module, env)`. It returns
an object with one function per procedure. It runs the input check (unless
the caller passed `inputChecked`, D6), opens the
transaction when declared, calls `run`, and runs the output check. A stream
procedure returns an `AsyncIterable` of items with a `result` promise.

Secrets differ between the two columns on purpose. On the server the code may
read a key, because the server is the key's home (`H:F68`). On the Host no
guest sees one. The manifest states the fact both sides need: which secret
goes to which origins. `H:R14` already plans a test per auth mode. That test
reads the manifest.

## 6. The server call, today and after

Today, in each router (`storyboards.ts:94-106`):

```ts
update: protectedProcedure
  .input(storyboardUpdateInput).output(storyboardUpdateOutput)
  .mutation(async ({ ctx, input }) => {
    const saved = await withDocumentRefusal(() =>
      saveDocument({ kind: "storyboard", id: input.id, userId: ctx.userId, body: input,
                     baseUpdatedAt: input.baseUpdatedAt, mutationId: input.mutationId,
                     editingInstance: input.editingInstance, host: documentSaveHost }));
    return { ...storyboardResponse.parse(saved.row.toResponse()), /* replay fields */ };
  })
```

The router holds the response shaping and the refusal mapping. The spike had
to copy both into `service.mjs`, with the save rules that still live in
`packages/websocket` (`README.md:199-204`, item 12).

After:

```ts
const documents = createNodeClient(documentsModule, documentSaveHost);

update: protectedProcedure
  .input(storyboardUpdateInput).output(storyboardUpdateOutput)
  .mutation(({ ctx, input }) => documents.save({ kind: "storyboard", ...input }, callerOf(ctx)))
```

The procedure owns the check, the transaction, the response shape and the
error codes. The router keeps authentication and the tRPC error mapping. The
write guest calls the same `save`. The contract suite of `H:M6` then compares
two runtimes of one procedure and not two hand-written call sites.

For providers the server side changes less. `packages/websocket` keeps its
chat runner. The module's `chat` and `turn` procedures wrap `generateMessages`
and `processChat` as `guest/entry.mjs:61-132` does today. Moving the server's
chat path onto the module is optional (Q3).

## 7. The first three modules

| Module | Procedures | Shape | Effect | Concurrency | Needs | Instances on the Host |
|---|---|---|---|---|---|---|
| `documents` | `load`, `save`, `create`, `remove` | call | `load` read, the rest write. `save` manages its own transaction (D8) | serial | `db: write`, `folders: write` | Read instance (`query_only`, Read lane) and write instance (Write lane) |
| `rows` | `get`, `list`, `resolveAssets` per served kind (`H:M4`) | call | read | serial | `db: read` | The read instance of `documents`, same runtime (Q2) |
| `providers` | `listProviders`, `listModels`, `embed`, `generate` | call | read | concurrent | `fetch` per provider with `secret`, `publicFetch` | One, on the Provider lane |
| | `chat`, `turn` | stream | read | | plus `sandbox` for `turn` (`H:D24`) | |

The Host derives `ProviderEgress` from the `fetch` needs
(`native/host/providers/src/provider_net.h:26-32`). An app's `ProviderGrants`
then narrow the module's needs by provider id and kind (`providers.h:27-33`).
A grant can remove a need's use. It cannot add one.

### 7.1 The other modules

Section 12 finds these. Each one is a module of D14 and has a step of
section 9.

| Module | Procedures, from the routers | Effect | Needs | Step | Consumer |
|---|---|---|---|---|---|
| `settings` | `settings.list`, `settings.update`, `settings.toolPermissions.list` and `set` | `list` read, the rest write | `db: write` | S7 | `H:D29`, local chat "Always allow" |
| `chat` | `threads.create/list/get/update/delete/summarize`, `messages.list/get/create/rewind/versions/switchVersion`, `memories.list/search/delete` | read and write | `db: write` | S8 | Local chat history |
| `library` | Asset metadata writes (`assets.update`, `assets.delete` rows, `assets.copyToProject` rows), `projects.create/update/archive/restore/delete/assignDocument`, `collections` rows, `skills.list/get/create/update/delete`, `documents.index`, `search.query` and `read` | read and write | `db: write`. `folders: write` for project rows that move files | S9 | Files, entities, model picker, timeline asset browser |
| `documents`, more kinds | `jsScripts`, `nativeGames.create/get/save`, `games` draft save and revisions, `applications.list/get/create/update/delete/versions`, `deletedDocuments.list/restore/endRestorePeriod` | read and write | As `documents` | S10 | Code editor, game, mini apps |
| `appState` | `appInstances.*`, `appRuns.*`, `cloudLocal.drafts.*`, `cloudLocal.openState.*` | read and write | `db: write` | S11 | Mini apps, every app that edits a cloud document offline |
| `providers`, more procedures | `settings.providerCatalog`, `settings.providerCredits`, `customProviders.list/save/delete/test`, `segmentation.segment`, `codeGen.generate` | `test`, `segment`, `generate` call a vendor | As `providers` | S12 | Model picker, account, sketch |

## 8. Third-party modules, later

Not in scope. The table lists what each topic would need and what this plan
does now so that the later step needs no format change.

| Topic | Needed later | Done now |
|---|---|---|
| Signing | A signature over the bundle hash and the manifest, a key list in the Host, and a refusal of unsigned modules outside a developer mode | The manifest carries the bundle hash. `load` checks it |
| Versioning | A range check of `hostApi`, and a compatibility rule for `version` between a module and its generated clients | `hostApi` and `version` exist. A mismatch fails `load` |
| Review | A human-readable grant prompt from the needs, as packs have. No `db`, `spawn` or `sandbox` need for third parties. A private key-value store in place of `db` | Needs are data, so a prompt can be built from them |
| Isolation | A runtime per third-party module, a heap limit, an interrupt budget per call, and a network quota | `ModuleLimits` exists. The Host chooses instances (D2) |
| Distribution | The pack system (`packages/pack-core`, `pack-manager`) | Nothing. A module is not a pack yet (Q5) |
| Spend | A limit per session (`H:Q10`) | Nothing |

First-party modules skip signing, because they ship inside the app bundle,
which is signed as a whole.

## 9. Migration

`H:M6` is the trigger. Until then the provider guest stays as it is. S1 and S2
change no behavior and can start earlier.

| # | Step | Removes | Tests |
|---|---|---|---|
| S1 | `packages/service-module`: types, `defineModule`, `createNodeClient`, `serveModule`. `documents` module in `packages/document-services`, with the save rules and response shaping moved out of `packages/websocket` (`README.md:199-204`). Every document kind's save (storyboard, timeline, script, sketch, JS script, mini app, workflow autosave and `saveWorkflow`) calls `documents.save` through the client | The per-router `saveDocument` calls and response shaping | Unit tests of `createNodeClient`: input issue paths equal Zod's, a throw in `run` rolls the transaction back, a cancel before `run` gives `Cancelled`. The storyboard router tests pass unchanged |
| S2 | `native/graph-runner/guest/module-build.mjs`: one build function with the contract plugins, a slice table per module, the manifest file and the bytecode step. `guest/build.mjs` calls it | Nothing yet. The job guest output must be byte-equal before and after | A build test: the job guest bundle hash is unchanged. A module with a need that the contract cannot provide fails the build with the specifier's name |
| S3 | With `H:M4`: `gr::ModuleRuntime` with the serial scheduler, the grants and the `query_only` option. The `rows` procedures. `generate:service-modules` writes the C++ transport and the TypeScript client | `callService`, the `host.db.*` dispatcher (`context.mjs:1184-1272`), `GraphRunner::call` as the Host data path (`H:10`, Drop column) | Loader tests under ASan and TSan: manifest mismatch, missing grant, cancel within `H:T10`, shutdown with an open call. `generate:service-modules:check` fails on drift. The row cases of `H:M4` |
| S4 | With `H:M6`: the write instance of `documents`. The single-slot store and the folder grants in the loader | `host/models-documents.mjs` (652 lines), `spikes/host-r1/` with its nine shims and its copied package, the copy of the idle collection rule (`host_r1.cpp:232-234`) | The save and lost-ack suite of `H:M6` runs once per runtime from one case list. A second `start` on a serial instance is refused. `H:T7`, `H:T9`, `H:T12`, `H:T13` are recorded again |
| S5 | After `H:M9`: the concurrent scheduler. The Web APIs of `src/web/` move behind `ModuleRuntime` (`CMakeLists.txt:22-23`). `providers` module with `chat` and `turn` as stream procedures. Bytecode load | `native/host/providers/guest/build.mjs`, `entry.mjs`, `runtime-slice.mjs`, the `GuestThread` runtime setup and timers (`providers.cpp:343-420`, `679-692`), the hand-written JSON marshal, `guest/spikes/agent-loop/` | The twelve cases of `tst_host_providers` pass on the new loader (`CMakeLists.txt:64`). `H:T14` to `H:T17` are recorded again. Eight streams and one failing stream under TSan (`H:R15`) |
| S6 | One slice of `@nodetool-ai/runtime`: either real subpath exports in the package, or one table in `module-build.mjs` | Four of the five slices of section 1. `guest/host/runtime.mjs` stays for node code | A build test fails when a module bundle contains a file outside its slice |

| S7 | With `H:M12`: `settings` module. `tool-permission-rules.ts` moves out of `packages/websocket` (D15). The `settings` and `settings.toolPermissions` routers call it | The rule copy in `packages/websocket` | Router tests unchanged. An "Always allow" written by the local chat is read by the web Settings page from the same row |
| S8 | With `H:M13`: `chat` module. `deriveThreadTitle` moves out of `routers/threads.ts` | Per-router thread and message rules | One case list runs on Node and QuickJS. A thread created in QuickJS lists on the server after restart |
| S9 | With `H:M14`: `library` module for row writes of assets, projects, collections and skills, plus `documents.index` and `search.query`/`read` | Row writes in the routers of these kinds | As S8. A project rename moves no file through the module: file moves stay on the Host (`H:D33`) |
| S10 | After S4: the document kinds `jsScripts`, `nativeGames`, `games` drafts, `applications` and `deletedDocuments` join `documents` | Per-router `saveDocument` calls of these kinds | The save and lost-ack suite of `H:M6` runs for each new kind |
| S11 | With `H:M16`: `appState` module. `lib/app-instances-service.ts` and the `cloudLocal` rules move (D15) | Their copies in `packages/websocket` | As S8 |
| S12 | After S5: the extra `providers` procedures of section 7.1 | `settings.providerCatalog` and `customProviders` code in routers | The CI check below covers them |

### The CI check

`npm run check:service-modules` generalizes `H:R11` from providers to every
module. For each manifest it does these steps:

1. Build the bundle and compile it to bytecode with
   `nodetool-graph-runner compile` (`native/graph-runner/src/main.cpp:247`).
2. Load it in `ModuleRuntime` with fake grants that match the needs exactly.
3. Compare `__module.manifest()` with the manifest file.
4. Call each procedure with its fixture from `<module>/fixtures/`. A provider
   procedure runs against the fake vendor server
   (`native/host/providers/tests/fake_vendor_server.h`), once per offered
   provider, which is the instantiate check of `H:R11`.
5. Load once more with one need removed and expect `NeedNotGranted`.

The check asserts that it loaded at least one module and ran at least one
procedure per module. `harness gate` selects it through each module's source
globs in `packages/cli-harness/src/harness/registry.ts`. It needs the native
build, so it runs in the native graph-runner workflow, not in the root gate.
Before S5 the same script runs steps 1 and 3 only for `providers`, on the
existing guest.

## 10. Risks

| # | Risk | Response |
|---|---|---|
| R1 | The common form adds call cost to the save, which already misses `H:T9` | The protocol adds one object and one id per call. S4 records `H:T9` before and after. A regression above 5 ms blocks S4 |
| R2 | One loader makes the provider guest heavier, because the job guest's shims come with it | Grants select the installed APIs. S5 records `H:T14` and `H:T16` and fails on a regression above 10% |
| R3 | The Web APIs in `src/web/` bind to raw `JSContext`, and `ModuleRuntime` uses `gr::js::Engine` | S5 keeps the raw binding through `js::quickJsContext` (`host_r1.cpp:61`). A port to `Engine` is not part of this plan |
| R4 | The manifest becomes a second schema language | A manifest holds names, needs and references to checks. It holds no type. Types come from `protocol` only |
| R5 | Stream items have no schema (`H:F71`), so `chat` cannot be generated | S5 depends on those schemas. Until then `providers` keeps its hand-written marshal behind the same loader |
| R6 | `Env` grows into a way around the needs, for example a function that reads a file | `Env` types live in the module package. A lint rule forbids `node:` imports and `fetch` in a guest `Env` object. Review checks each new `Env` member |
| R7 | The server side gains an indirection with no user-visible gain, and S1 stalls | S1 moves one router only. The gain on the server is the removal of the rule code from `packages/websocket`, which `H:M5` needs anyway |
| R8 | A module's code runs in Node only in tests and breaks in QuickJS, or the reverse | The contract suite runs each case list on both runtimes (S4), and the CI check loads every module in QuickJS |
| R9 | The slice of `@nodetool-ai/runtime` cannot become subpath exports without a large change to that package | S6 has the table as its second option. S6 blocks no other step |

## 11. Questions

| # | Question |
|---|---|
| Q1 | Do you accept D3 and D4: needs are declared, module code keeps `better-sqlite3`, `Workspace` and `fetch`, and there is no new `caps.*` object and no `secrets.read` on the Host? Recommended yes. The other way rewrites the models layer and the providers Answered on 2026-12-03: yes, as recommended. |
| Q2 | Should `rows` and the read half of `documents` share one read runtime? Recommended yes. `H:T12` allows 40 MB per service guest, and the lean write guest alone holds 69 MB of heap (`spikes/protocol-imports/FINDINGS.md:44`) Answered on 2026-12-03: yes, as recommended. |
| Q3 | Should the server's own chat path move onto the `providers` module, or only the Host's? Recommended: Host only in S5. The server path has session state and compaction that the guest turn does not have Answered on 2026-12-03: the Host only, for now. |
| Q4 | A turn with approvals needs a message from the app into an open stream (`H:D24`). Add a third shape `duplex` now, or model an approval as a second call that names the open call id? Recommended: the second call. It keeps D5 at two shapes Answered on 2026-12-03: a second call that names the open call. |
| Q5 | Is a third-party module later a kind of pack, installed by `pack-manager`, or a separate thing? This decides where signing lives. No recommendation yet Answered on 2026-12-03: probably a kind of pack, to settle later. |
| Q6 | Should S1 start before `H:M6` is unblocked? Recommended yes. S1 and S2 are useful without a write guest, and S1 removes item 12 of the spike's required changes Answered on 2026-12-03: yes, as recommended. |
| Q7 | Name: "service module" in code and docs, and "plugin" only for the later third-party form? Recommended yes. "Plugin" already means an esbuild plugin in the guest build (`guest/host/plugins.mjs`) Answered on 2026-12-03: yes, as recommended. |
| Q8 | Should `collections` become a module with a `vectors` need later, or stay a Host API? Recommended: Host API (D14). The index files and the embeddings are bytes and provider calls |

## 12. Router inventory

Every router of `packages/websocket/src/trpc/routers/`, sorted by D14. Kind:
`M` module, `H` Host API (`H:` decision), `S` server only. A router with two
kinds lists the split.

| Router | Kind | Reason | Plan |
|---|---|---|---|
| `threads`, `messages` | M | `Thread` and `Message` rows. `summarize` takes the title from the first message, no provider (`threads.ts:51`) | S8 |
| `memories` | M | `Memory` rows, keyword search | S8 |
| `settings` (root `list`, `update`) | M | `Setting` rows | S7, `H:D29` |
| `settings.toolPermissions` | M | One JSON array in a `Setting` row (`tool-permission-rules.ts:5`) | S7 |
| `settings.history` | H | Storage retention: status, cleanup and compact of stored bytes (`settings.ts:288`), not chat history | `H:D33` |
| `settings.secrets`, `onepassword` | H | Keys stay in the Host (`H:D21`). `validate` calls the vendor with the key | `H:D28` |
| `settings.providerCatalog`, `providerCredits`, `customProviders`, `segmentation`, `codeGen` | M (`providers`) | Provider classes and a vendor call | S12 |
| `assets` | M and H | `update`, row parts of `delete`, `copyToProject`: M. `createUpload`, `finalizeUpload`, `ensureProxy`, `collect`, `relinkExternal`, `createExternal`: H. `resolve`, `list`, `get`, `search`: `H:M4` reads | S9, `H:D30` |
| `projects` | M and H | Row writes: M. `openFolder`, `relocate`, `fileThumbnail`, `restoreDocumentFile`: H (project folders) | S9, `H:D33` |
| `projectFolderMigration` | H | Moves files | `H:D33` |
| `collections` | H | Vector indexes through `@nodetool-ai/vectorstore` and embeddings, not plain rows | `H:D33` |
| `skills` | M | `Skill` rows. System skills are read-only files in the bundle | S9 |
| `documents`, `search` | M | One index query, one search-services query. `search.rebuild` and `setup`: H | S9 |
| `scripts`, `storyboards`, `timeline`, `sketch`, `workflows` | M (`documents`) | Already planned. `examples`, `installExample`, `recipes`, `exportScript`, `stylePresets` read bundled files: H | S1, S4, `H:D33` |
| `jsScripts`, `nativeGames`, `games` (drafts, revisions), `applications` (records, versions), `deletedDocuments` | M (`documents`) | Document rules. `games.generateAsset`, `installAsset`: H. `applications.deploy`, `budget`, `usage`, `invocations`: S | S10 |
| `textDocuments` | H | Versions and content are files in the project folder through `asset-services/text-documents`. Google Docs import and export: S | `H:D33` |
| `appInstances`, `appRuns`, `cloudLocal` | M | Plain rows. `cloudLocal` is the local store of a native app and refuses on PostgreSQL (`cloud-local.ts:1-12`) | S11 |
| `files`, `workspace`, `fonts`, `resources`, `storage` | H | Local file system, project folders, font files, signed URLs and paths | `H:D33` |
| `jobs`, `runs`, `triggers.fire` | H | Start, follow and cancel processes | `H:D31` |
| `generations` | H | `cancel` aborts a provider call (`cancelGenerationForUser`) | `H:D32` |
| `models`, `nodes`, `packs` | H | HF cache, Ollama pulls, node registry, pack install | `H:D33` |
| `externalMcp` | H | Config rows plus a probe that connects to an MCP server. Its tools join the chat belt | `H:D33`, after `H:M13` |
| `openverse` | H and S | `import` writes an asset: H. `search` uses server client credentials: S | `H:D30` |
| `mcpConfig`, `antigravity`, `extension` | H | Local installs. No native app needs them | Not planned |
| `admin`, `users`, `credits`, `costs`, `documentSharing`, `people`, `agentAccess`, `integrations`, `errorTraces`, `bugReports`, `worker`, `triggers` (schedules), `sync`, `receive`, `transfers`, `cloudTransfer` | S | Accounts, money, other users, cloud transfer, scheduler | Server backend only |
