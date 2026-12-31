# Document synchronization

[`web/src/stores/documentSync.ts`](https://github.com/nodetool-ai/nodetool/blob/main/web/src/stores/documentSync.ts) is the
canonical seam for editor synchronization. It owns save debounce, serialization,
flush behavior, compare-and-swap recovery, and routing external changes. Editor
integrations supply document conversion, persistence, dirty-state detection, and
merge behavior. They must not recreate that lifecycle in a hook or store.

[ADR 0001](adr/0001-document-sync-draft-wins.md) defines how external changes
merge with an open draft. The implementation plan remains in
[`document-sync-plan.md`](document-sync-plan.md).

## Checked integration inventory

`npm run check:document-sync` scans non-test TypeScript under `web/src` and
rejects synchronization entry points outside this inventory. The check follows
renamed imports and generic calls. An intentional new integration must use the
shared seam and update the inventory in the check and this table together.

| Entry-point category                     | Current integrations                                                                                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared lifecycle controller construction | Document `useMarkdownDocumentSync.ts`; JS Script `useJsScriptServerSync.ts`; Script `useScriptServerSync.ts`; Storyboard `useStoryboardServerSync.ts`; Timeline `useTimelineAutosave.ts`; Sketch `SketchSessionStore.ts`                                              |
| External-change subscription             | Application `ApplicationAppBuilder.tsx`; Game `GameEditor.tsx`, `GameEditor3D.tsx`; 3D Model `Model3DSurface.tsx`; Document `useMarkdownDocumentSync.ts`; JS Script `useJsScriptServerSync.ts`; Script `useScriptServerSync.ts`; Storyboard `useStoryboardServerSync.ts`; Timeline `useTimelineExternalSync.ts`; Sketch `SketchSessionStore.ts` |
| Save-flush registry declaration          | `jsScriptSaveRegistry.ts`; `storyboardSaveRegistry.ts`                                                                                                                                                                         |

The two save-flush registries expose a pending shared-controller flush to agent
bridges. They do not implement debounce, retries, compare-and-swap recovery, or
external-change handling. All four migrated editors, Script, Storyboard,
Timeline, and Sketch, construct the shared controller instead of retaining a
separate synchronization lifecycle.

## Saves on the server

The document update procedures and `workflows.autosave` call `saveDocument` in
[`packages/document-services`](https://github.com/nodetool-ai/nodetool/blob/main/packages/document-services/src/save.ts).

A conflict has the API code `ALREADY_EXISTS`, and `data.currentUpdatedAt` in the
tRPC error names the stored revision. A document that is gone is `NOT_FOUND`.

A client that can lose a reply sends a mutation id with the save: `mutationId`,
or `mutation_id` for a workflow. It is 32 lowercase hex characters, made once per
save and sent again with each retry of that save. A save that was committed
before answers with its stored result and `replayed: true`, and writes nothing.
A full-document reply then carries the revision of that save and the body stored
now, which can hold a later edit of another writer. Adopt the revision and not
the body. The next save from that revision then conflicts with the other edit.
With the newer revision it would replace that edit.
The server keeps the latest 32 results of a document, for at most 24 hours.
`PUT /api/workflows/{id}` takes no mutation id.

A timeline or sketch save makes an autosave version when the newest one is at
least five minutes old, and keeps the newest 20.

## Live operation sessions

All 10 server-backed document kinds support live operation sessions through
code-split `@nodetool-ai/document-cores-wasm` handles:

- Workflows: [`web/src/stores/workflowLiveSession.ts`](https://github.com/nodetool-ai/nodetool/blob/main/web/src/stores/workflowLiveSession.ts) (`workflow.wasm`). Offline scratch workflows stay local to `NodeStore.ts` and `workflowMerge.ts`.
- Scripts: [`web/src/stores/script/scriptLiveSession.ts`](https://github.com/nodetool-ai/nodetool/blob/main/web/src/stores/script/scriptLiveSession.ts) (`script.wasm`, attached to `ScriptStore.ts`). Detached drafts stay local to `ScriptStore.ts` and `documentHistory.ts`.
- Storyboards: [`web/src/stores/storyboard/storyboardLiveSession.ts`](https://github.com/nodetool-ai/nodetool/blob/main/web/src/stores/storyboard/storyboardLiveSession.ts) (`storyboard.wasm`, attached to `StoryboardStore.ts`). Detached drafts stay local to `StoryboardStore.ts` and `documentHistory.ts`.
- Timelines: [`web/src/stores/timeline/timelineLiveSession.ts`](https://github.com/nodetool-ai/nodetool/blob/main/web/src/stores/timeline/timelineLiveSession.ts) (`timeline.wasm`, attached to `TimelineStore.ts`). Detached drafts stay local to `TimelineStore.ts` and its temporal undo store.
- Sketches (`image_document`), applications (`application`), JS scripts (`jsscript`), games (`game`), 3D models (`model3d`), and text documents (`text-document`): [`web/src/stores/extraDocumentLiveSession.ts`](https://github.com/nodetool-ai/nodetool/blob/main/web/src/stores/extraDocumentLiveSession.ts) (`extras.wasm`, attached to `JsScriptStore.ts` for JS scripts). Detached drafts stay local to each editor's store and history.

When attached, local edits apply immediately against the lazy-loaded WASM
handle and commit through the `documents.live.*` tRPC procedures (`getSnapshot`,
`getDeltasSince`, `applyOp`, `applyBatch`, `commitPatch`, `undo`, `redo`,
`checkpoint`, `uiHint`) and matching `/api/documents/live/:kind/:id/*` REST
endpoints ([request and response fields](api-reference.md#live-document-editing)).
Remote updates arrive as incremental deltas over the resource change feed, and
explicit saves call `documents.live.checkpoint`.
