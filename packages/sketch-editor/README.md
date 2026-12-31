# Sketch editor

Use `SketchEditor` to open an image document on a server or in memory. Give
the parent container a height. Each mounted editor owns its canvas, tools,
selection, undo history and document session.

```tsx
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createDefaultDocument, SketchEditor } from "@nodetool-ai/sketch-editor";
import { ThemeNodetool, ThemeRoot } from "@nodetool-ai/ui";

const id = "0123456789abcdef0123456789abcdef";
const host = createMemoryHost({
  documents: [{
    id,
    kind: "image_document",
    document: { sketch: createDefaultDocument(640, 480), layerBindings: [] }
  }]
});

export function Canvas() {
  return (
    <ThemeRoot theme={ThemeNodetool}>
      <SketchEditor host={host} documentId={id} />
    </ThemeRoot>
  );
}
```

Pass a separate `createSketchInstance()` result to each view when the host
needs access to its store or session. Set `active={false}` on background
views to suspend keyboard shortcuts. The editor loads English by default
and fetches other [locales](src/i18n.ts) on demand.

Use `instance.live.flush()` after the session is ready to await uploads and
edits before closing. A checkpoint records the confirmed document. The
memory host keeps checkpoints only for its lifetime. Dispose the host after
its last editor closes. A host that supplies `attachment.onConflicts` must
present the supplied resolution actions. Otherwise the editor renders its
conflict banner. A headless caller using `attachSketch()` can read
`getConflicts()` and pass each offer's `unit.id` to
`resolveConflict(unitId, "accept")` for the external revision or
`resolveConflict(unitId, "discard")` to keep its draft.

[Optional slots](src/slots.ts) supply the assistant, generation, segmentation,
drag and drop, commands and workspace menus. The [web adapters](../../web/src/editor_host/sketch/)
assemble these services. The lower-level `SketchSurface` supports detached
work such as a node's image draft. The [export map](package.json) lists
the model, controls, canvas and session entry points.

Run the package tests and the [isolated browser check](../../scripts/fixtures/sketch-editor.tsx)
from the repository root.

```sh
npm run test --workspace=packages/sketch-editor
npm run build --workspace=packages/sketch-editor
npm run test:editor:packed -- sketch-editor
```
