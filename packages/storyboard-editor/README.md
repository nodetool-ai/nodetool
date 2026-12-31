# Storyboard editor

Mount `StoryboardEditor` with a document ID and a host. Pass a stable
`instance` to access the board, inspect the selected shot or wait for
saves from outside React.

```tsx
import { createRoot } from "react-dom/client";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  createStoryboardInstance,
  StoryboardEditor
} from "@nodetool-ai/storyboard-editor";

const host = createMemoryHost({ projectId: "example" });
const { id } = await host.storyboards.create({
  projectId: host.projectId,
  name: "Harbor"
});
const instance = createStoryboardInstance();
const root = createRoot(document.body.appendChild(document.createElement("main")));
root.render(<StoryboardEditor host={host} documentId={id} instance={instance} />);
```

Select **Add shot** to start a board. Each mount creates a new instance
unless you supply one. To open another view of the same board, use the
same host and ID with a fresh instance. Shot edits and history follow the
document. Selection, preview playback and render preferences stay with
each view.

Use `slots.preview` to render the scene sequence and `slots.linkedScript`
to show the selected shot's script. The `shotActions`, `actions` and
`assistant` slots add controls to the default layout. Set `language` to
override the surrounding locale.

Before closing, await `instance.flush()`. If the result has `ok: false`,
show `result.error` and keep the view open. Call `root.unmount()` before
`host.dispose()`. Disposing the memory host discards its boards.

Without React, call `connectStoryboard(instance, host, id)`. Wait for
`connection.ready` to resolve to `"ready"` before editing through
`instance.store.getState()`. To save detached drafts through
`host.storyboards`, pass `{ live: false }` as the fourth argument.
Await `connection.dispose()` when finished.

Run `npm run test:editor:packed -- storyboard-editor` from the repository
root to exercise the packaged editor in Chromium.
