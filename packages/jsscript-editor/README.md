# JS Script editor

`@nodetool-ai/jsscript-editor` edits a JS script, its input and output ports
and its test cases. The package loads Monaco and its workers in the browser.
The host owns script execution and test runs.

## Open a script

```tsx
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { JsScriptEditor } from "@nodetool-ai/jsscript-editor";

const host = createMemoryHost({ projectId: "example" });
const script = await host.jsScripts.create({
  name: "Example",
  projectId: host.projectId
});

export function Example() {
  return <JsScriptEditor host={host} documentId={script.id} />;
}
```

Give the mounted editor a container with a height. The
[standalone example](../../examples/jsscript-editor/README.md) provides the
theme and a language switch. The host keeps changes in memory across remounts.
Reloading the page resets the example. Dispose the host after its last view
closes. For a persistent project, use a
[server host](../editor-host-server/README.md).

## Connect app actions

Pass an instance from `createJsScriptInstance()` when the caller needs to
flush, run or inspect the current script. Create one instance per view.
Check `(await instance.flush()).ok` before using the persisted document.
Keep the draft open if the flush fails. The [sync adapter](src/sync.ts)
handles live history, detached revision checks and conflict recovery.

The [root props](src/JsScriptEditor.tsx) accept `slots.run`, `slots.assistant`
and `slots.layout`. Each slot receives the view's instance, document ID,
read-only flag and load state. A standalone host can omit these slots.
The [workspace surface](../../web/src/components/workspace/JsScriptSurface.tsx)
composes its own panels with the same root.

Run `npm run test --workspace=packages/jsscript-editor` for the store and
save tests. Run `npm run test:editor:packed -- jsscript-editor` to exercise
the installed package, workers, translations and edits in Chromium.
