# Sketch

Paint together on layers in a Pi Roam workspace. Import a reference image, trace over it with a pressure-sensitive brush and download a PNG. Pi stores the layers, strokes and reference images in the workspace without a NodeTool server or account.

## Draw on layers

Create a **Sketch** in a workspace where you have the editor role. Participants can paint and manage layers. Viewers can pan, zoom, inspect layers and export PNG.

- Choose **Brush** (`B`), **Pencil** (`P`), **Eraser** (`E`) or **Pan** (`H`). Use `[` and `]` or the sliders to adjust stroke size (1 to 160 px) and opacity. Picking a color while erasing or panning switches back to the brush.
- Drop, paste or choose a PNG, JPEG or WebP file with **Import image**. Reference images are scaled into the 1280 × 960 canvas and stored as PNG layers up to 768 KiB. Keep the original file if you need full resolution.
- Open **Layers** to add up to 12 layers, rename them, adjust opacity, reorder them, toggle visibility or delete a layer. Eraser strokes affect only the active layer.
- Drag with two fingers to pinch-zoom on touch screens, or use the footer zoom buttons (`+`, `-`, `0`). With the canvas focused, move the cursor with arrow keys (hold Shift for larger steps), press Space for a dot, Enter to start and end a line, and Escape to cancel.
- **Undo** and **Redo** step through your own changes while collaborators' strokes remain intact. Undo cannot remove a layer that holds another author's newer strokes until those strokes are undone.
- Choose **Export PNG** to download the visible composite as `sketch.png`.

## Work with an agent

Mention the sketch in a conversation to share its dimensions, revision and layer summary. The worker exposes `make`, `read` and `edit` tools. Read the sketch before editing and pass `expectedRevision` from `read.paper` or the previous edit. Coordinates use integer pixels on the 1280 × 960 surface with `(0, 0)` at top left.

## Install

Extract the archive into a folder you can keep. With the intended Pi running, run these commands from the parent folder.

```sh
pi-roam plugin check "$PWD/nodetool-sketch"
pi-roam plugin install "$PWD/nodetool-sketch" --yes
```

For a local build from the NodeTool checkout, use the Node version in `.nvmrc` to build `@nodetool-ai/image-editor` and stage an offline folder outside the plugin source.

```sh
npm run build --workspace=packages/image-editor
npm --prefix plugins/pi-roam-sketch run setup -- --stage "$HOME/nodetool-sketch"
```

Then switch to the Node version required by [package.json](package.json) and check and install `$HOME/nodetool-sketch` with the `pi-roam` commands above. Keep the staged folder intact.

## Develop and verify

After building `packages/image-editor`, switch to the plugin's Node version in `plugins/pi-roam-sketch`. Set `PI_ROAM_RELEASE` if the Pi release lives outside `~/.local/share/pi-roam-release`.

```sh
cd plugins/pi-roam-sketch
npm run setup
npm run check
npm test
npm run test:page
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/path/to/chromium npm test
```

Set `PI_ROAM_SHOTS` to an output folder to save desktop and phone screenshots from the browser suite.
