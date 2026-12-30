# 3D model editor

Mount `Model3DEditor` inside the application's React theme. Pass the asset ID
as `documentId` and reuse the same host for the lifetime of the view.

```tsx
import { Model3DEditor } from "@nodetool-ai/model3d-editor";

<Model3DEditor host={host} documentId={asset.id} name={asset.name} />
```

The editor loads Three.js and the canvas on demand. The host supplies the
`model3d` document and matching GLB or glTF bytes. Embed buffers and textures
in the model. The editor uses `fallback` for models that depend on separate
files. For a memory host, seed
`fileBytes` with the model and `document.scene` with the result of
`buildModel3dSceneFromGltf` from `@nodetool-ai/model3d`.

The editor keeps object selection and undo history in the view. Saving a
transform updates the source nodes and preserves mesh buffers. A clean view
reloads on file changes. If another writer updates a file with unsaved edits,
the editor keeps the draft and offers to reload. Supply `fileVersion` for
changes made outside the host's document feed.

Use `fallback` to show a host viewer in read-only mode or when opening fails.
Pass `active={false}` for hidden tabs. The `slots` prop accepts controls for
commands, agents, workflows, AI rendering and Blender. The `/session` entry
exposes `Model3DSession` for hosts that work directly with model bytes.

The [browser fixture](../../scripts/fixtures/model3d-editor.tsx) opens a mesh,
transforms it, undoes and redoes the edit, and checks the saved GLB. Run
`npm run test:editor:packed -- model3d-editor` from the repository root.
