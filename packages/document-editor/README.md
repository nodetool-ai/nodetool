# Markdown document editor

Render the editor with a React theme, an editor host and the ID of an existing
Markdown asset. A memory host can supply a `text-document` seed with `id`,
`name`, `text`, `content_type` and optional asset `metadata`.

```tsx
import { DocumentEditor } from "@nodetool-ai/document-editor";

<DocumentEditor host={host} documentId={asset.id} name={asset.name} />
```

The formatted page and Markdown source share one draft. Lexical owns formatted
undo. Saves go through the live document host. The editor merges competing
writes by block and offers overlapping changes for review. The host stores the
block IDs in the asset metadata and resolves embedded media.

Use `slots.layout` to compose `DocumentPage` with a custom source editor,
document bar or snapshot controls. Use `slots.embed` for project-specific
embeds. The `/session` entry exposes the headless Markdown session, `/lexical`
exposes document nodes and commands, and `/text` exposes the shared rich-text
plugins. Supply `language` to choose a locale explicitly.

The [browser fixture](../../scripts/fixtures/document-editor.tsx) edits both
views and exercises remote changes. Run
`npm run test:editor:packed -- document-editor` from the repository root.
