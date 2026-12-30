# Memory editor host

`createMemoryHost` keeps documents and media in the page for the lifetime
of one host. Editors that receive the same host share revisions and undo
history. Separate hosts can use the same document ID independently.

```ts
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";

const host = createMemoryHost({ projectId: "example" });
const script = await host.jsScripts.create({
  projectId: host.projectId,
  name: "Example"
});
const ref = { kind: "jsscript" as const, id: script.id, userId: host.userId };
const snapshot = await host.documents.getSnapshot(ref);
host.dispose();
```

Seed existing records with `documents: [{ kind, id, document }]` and files
with `media: [{ id, name, file }]`. The host loads each WASM core on first
edit and releases its handle after the transaction. Pass `readOnly: true`
when the same app supports both viewing and editing.

For a viewer, import `createReadOnlyMemoryHost` from the dedicated entry
to keep the WASM cores out of the browser bundle.

```ts
import { createReadOnlyMemoryHost } from "@nodetool-ai/editor-host-memory/readOnly";

const viewer = createReadOnlyMemoryHost({
  documents: [{ kind: "text-document", id: "intro", document: { text: "Welcome" } }]
});
const snapshot = await viewer.documents.getSnapshot({
  kind: "text-document", id: "intro", userId: viewer.userId
});
viewer.dispose();
```

Both read-only options enforce the same access checks and reject document,
draft and file writes. Editors can still exchange UI hints. Call `dispose()`
after the last view closes to drop subscriptions, revoke blob URLs and
release the stored records.

Run `npm run test:editor:packed -- editor-host-memory` from the repository
root to exercise the packaged host in Chromium.
