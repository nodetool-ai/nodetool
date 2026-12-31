# Document synchronization

An editor uses one writer at a time. A detached draft saves the current
document against an `updatedAt` revision. A live session submits operations
against a numeric revision and takes its undo history from the host.
[ADR 0001](adr/0001-document-sync-draft-wins.md) describes how an open draft
merges external edits. See the [original synchronization plan](document-sync-plan.md)
and the [editor package migration](plans/editor-packages-implementation.md).

## Detached drafts

The editor kit controller (`packages/editor-kit/src/documentSync.ts`) owns
debounce, ordering, flush, retries and compare-and-swap recovery. An adapter
supplies the draft, its last acknowledged revision, a dirty check, a save
function and conflict recovery. A flush that joins a save waits for the
result, including recovery from a stale revision. During teardown, call
`dispose()` and await `flush()` before releasing resources the save needs.

Script and Storyboard use `connectDraftWriter` to drain pending draft saves
before opening a live session. If the live snapshot fails to load, they
report the error and resume the draft subscription when a saved base exists.
Edits made during initialization remain dirty. A host without a draft base
returns a load error. A conflict in an attached live session stays with
that session.

The web subscriber registry (`web/src/stores/documentSync.ts`) routes
`resource_change` notices to every open view of the affected row. A view
ignores its own acknowledged revision, reloads a clean draft and merges
external changes into a dirty one. The web host owns socket startup, tab
state and the lookup of pending saves for agent tools.

## Checked integration inventory

Run `npm run check:document-sync` after moving a writer or subscriber.
The audit (`scripts/check-document-sync-boundary.mjs`) scans `web/src`
and the editor kit, editor and host package sources. It follows named import
aliases and checks controller creation, draft writer attachment, web
subscriber registration and pending save registries. Update its inventory
and this table together. Keep compatibility exports free of writer code.

| Editor | Draft controller or writer | Web subscriber or save lookup |
| --- | --- | --- |
| Markdown | Markdown sync (`packages/document-editor/src/useMarkdownDocumentSync.ts`) | Uses the host document feed |
| JS Script | JS Script sync (`packages/jsscript-editor/src/sync.ts`) | JS Script bindings (`web/src/editor_host/jsScript/useJsScriptBindings.ts`) |
| Script | Script sync (`packages/script-editor/src/sync.ts`) | Script subscription and flush group (`web/src/editor_host/script/useScriptServerSync.ts`) |
| Storyboard | Storyboard sync (`packages/storyboard-editor/src/sync.ts`) | Storyboard subscription (`web/src/editor_host/storyboard/useStoryboardServerSync.ts`) and save lookup (`web/src/editor_host/storyboard/storyboardSaveRegistry.ts`) |
| Timeline | Timeline autosave (`packages/timeline-editor/src/hooks/useTimelineAutosave.ts`) | Timeline services (`web/src/editor_host/timeline/webTimelineServices.ts`) |
| Sketch | Sketch attachment (`packages/sketch-editor/src/attachSketch.ts`) | Detached sketch controller and subscription (`web/src/editor_host/sketch/stores/SketchSessionStore.ts`) |
| Application | App-owned | Application builder (`web/src/components/appbuilder/ApplicationAppBuilder.tsx`) |
| Game | App-owned | Game editor (`web/src/components/game/GameEditor.tsx`) and 3D game editor (`web/src/components/game/GameEditor3D.tsx`) |
| 3D Model | App-owned | Model surface (`web/src/components/workspace/Model3DSurface.tsx`) |

## Saves on the server

Document updates and `workflows.autosave` call
`saveDocument` (`packages/document-services/src/save.ts`). A stale
compare-and-swap revision returns `ALREADY_EXISTS`. The tRPC error includes
the stored revision in `data.currentUpdatedAt`. A missing row returns
`NOT_FOUND`.

To retry a lost reply, send the same 32-character lowercase hexadecimal
mutation ID with each attempt of the same save. Use `mutationId`, or
`mutation_id` for a workflow. A new draft or base revision needs a fresh ID.
`PUT /api/workflows/{id}` accepts no mutation ID.

When the original save already committed, the server returns
`replayed: true` without writing again. Adopt the **revision** of that
save. A full-document reply can contain a newer body written by another
editor. Keep the acknowledged draft as the merge base so the next save
detects the intervening edit.

The mutation log (`packages/models/src/document-mutations.ts`) keeps up
to 32 results per document for at most 24 hours. Timeline and sketch
autosaves (`packages/document-services/src/document-kinds.ts`) create a
version when the latest autosave is at least five minutes old and keep
the newest 20.

## Live operation sessions

The document client (`packages/document-client/src/session.ts`) owns
optimistic edits, acknowledgements, history, retries and replay. Each view
has its own editing instance. The editor kit (`packages/editor-kit/src/liveSession.ts`)
loads the WASM handle and routes changes through the host's
`documents` port (`packages/editor-kit/src/ports.ts`). An omitted delta or
reconnect prompts reconciliation. Closing one view releases its subscription
while other views continue receiving changes.

| Kind | Live adapter | WASM core |
| --- | --- | --- |
| Workflow | Workflow session (`web/src/stores/workflowLiveSession.ts`) | `workflow.wasm` |
| Script | Script session (`packages/script-editor/src/scriptLiveSession.ts`) | `script.wasm` |
| Storyboard | Storyboard session (`packages/storyboard-editor/src/storyboardLiveSession.ts`) | `storyboard.wasm` |
| Timeline | Timeline session (`packages/timeline-editor/src/stores/timelineLiveSession.ts`) | `timeline.wasm` |
| `image_document`, `application`, `jsscript`, `game`, `model3d`, `text-document` | Extra document session (`packages/editor-kit/src/extras.ts`) | `extras.wasm` |

The memory host (`packages/editor-host-memory/src/index.ts`) stores
revisions and history per host. The server host (`packages/editor-host-server/src/index.ts`)
uses live tRPC procedures (`packages/websocket/src/trpc/routers/documents-live.ts`).
The corresponding REST routes (`packages/websocket/src/routes/documents.ts`)
use `/api/documents/live/:kind/:id/:action`
([request and response fields](api-reference.md#live-document-editing)).
Explicit saves flush pending operations and call `checkpoint`.
