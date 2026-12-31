# JS Script in a browser

This local example opens a script with a single integer output. Edit its code
and ports, undo or redo edits and save a checkpoint. The memory host keeps
the document only until you reload or close the tab. The example runs the
editor without an API server. Script execution is outside its scope.

Use the repository's [Node version and setup](../../AGENTS.md#prerequisites).
From the repository root, build the workspaces and serve the example.

```sh
npm run build:packages
npx vite build examples/jsscript-editor --target esnext
npx vite preview examples/jsscript-editor
```

Open the local address Vite prints. Append `?lang=de` for German.
The [entry point](main.tsx) uses public package exports for the editor,
memory host, document schema and theme. Each mount creates a new editor
instance. Passing the same host and document ID restores the script during
the current page session.

The [browser test](../../scripts/fixtures/jsscript-editor.tsx) opens this page
against local package tarballs. It edits the script, checks undo and redo,
saves a checkpoint and reopens the script in a second language.

```sh
npx playwright install chromium
npm run test:editor:packed -- jsscript-editor
```
