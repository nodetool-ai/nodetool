# Editor kit

Use `@nodetool-ai/editor-kit` to connect a React editor to the environment
that opened it. A [memory host](../editor-host-memory/README.md) runs in
a browser with no server. A [server host](../editor-host-server/README.md)
connects to NodeTool. The host can serve more than one view of a document.

## Mount a view

Pass `host` and `documentId` to an editor's root. The root supplies
`EditorHostProvider`. Children can read the required host or check for
an optional capability. For example, render a model action only when the
host supplies the generation port and the view permits edits.

```tsx
import type { ReactNode } from "react";
import { useHost, usePort } from "@nodetool-ai/editor-kit/host";

export function GenerationActions({ children }: { children: ReactNode }) {
  const { readOnly } = useHost();
  const generation = usePort("generation");
  return generation && !readOnly ? children : null;
}
```

Import host types from `@nodetool-ai/editor-kit/ports`. Code that implements
a host without React can use [the document client](../document-client/README.md)
directly. The [JS Script example](../../examples/jsscript-editor/main.tsx)
shows how to mount, close and reopen an editor.

## Choose a session

| Use case | Entry point | Ownership |
| --- | --- | --- |
| Typed operations on a live document | [`/liveSession`](src/liveSession.ts) | The editor supplies its projection, core loader and delta application. |
| Document kinds backed by the extras core | [`/extras`](src/extras.ts) | The adapter translates edits and buffers operations while attaching. |
| A detached draft awaiting persistence | [`/documentSync`](src/documentSync.ts) | The host supplies revision checks and the writer. Keep dirty state until confirmation. |

Every mounted view needs a distinct editing instance. Subscribe by kind and
ID, and close that subscription when the view changes. A null event requests
catch-up from the confirmed revision. Flush before running a tool that needs
the latest saved state. Do not mount a detached writer and a live writer
for the same view at the same time. See [document sync](../../docs/document-sync.md).

## Compose controls

Use [`/media`](src/media.tsx) to resolve locators, abort superseded reads and
release leased URLs. Use [`/locale`](src/locale.tsx) for editor translations,
[`/frame`](src/frame.tsx) for keyboard scope and [`/dock`](src/dock.ts)
for per-view panels. Pass application-specific UI as slots.

Run `npm run test --workspace=packages/editor-kit`. New adapters should run
[`assertEditorHostContract`](src/testing.ts) from `@nodetool-ai/editor-kit/testing`
and the [live backend suite](../document-client/src/testing.ts). The
[package rules](../../docs/editor-packages-design.md#enforcement) describe
the import and installation checks.
