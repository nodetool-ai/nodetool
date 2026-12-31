# Script editor

Mount `ScriptEditor` with a document ID and a host. Each mount creates a
store and a live session. Pass a stable `instance` to read the script or
wait for saves from outside React.

```tsx
import { createRoot } from "react-dom/client";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createScriptInstance, ScriptEditor } from "@nodetool-ai/script-editor";

const host = createMemoryHost({ projectId: "example" });
const { id } = await host.scripts.create({
  projectId: host.projectId,
  name: "Interview",
  document: {
    sections: [{ id: "opening", lines: [{ id: "greeting", text: "Hello", takes: [] }] }],
    cast: []
  }
});
const instance = createScriptInstance();
const root = createRoot(document.body.appendChild(document.createElement("main")));
root.render(<ScriptEditor host={host} documentId={id} instance={instance} />);
```

The memory host keeps the document until you call `host.dispose()`. To
open a second view, give it the same host and ID with a fresh instance.
The views share document history. Each keeps its own conflict choices.
Before closing, await `instance.flush()`. If the result has `ok: false`,
show `result.error` and keep the view open. Call `root.unmount()` before
disposing the last view's host.

Use `slots.tools` for voice generation, take playback and linked shots.
The `cast`, `actions` and `assistant` slots add controls to the default
layout. Set `language` to override the surrounding locale.

Without React, call `connectScript(instance, host, id)`. Wait for
`connection.ready` to resolve to `"ready"` before editing through
`instance.store.getState()`. To save detached drafts through
`host.scripts`, pass `{ live: false }` as the fourth argument.
Await `connection.dispose()` when finished.

Run `npm run test:editor:packed -- script-editor` from the repository root
to exercise the packaged editor in Chromium.
