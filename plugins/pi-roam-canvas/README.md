# Creative Canvas

Collect images, notes and drawings on a shared board in Pi Roam. Open the board from its workspace, or mention it in a conversation so an agent can read and edit it.

## Work on a board

Create a **Creative Canvas** in a workspace where you have the editor role. Viewers can pan, zoom and read. Tap a card or press Enter to read its full text. Participants can edit the board.

- Choose **Add note**, **Add text** or **Add frame**. Double-click a text card to revise it. Save with Ctrl+Enter or Command+Enter.
- Drop, paste or choose a PNG, JPEG or WebP image. Large images are resized to fit the board. Keep the original file if you need it at full resolution.
- Choose **Draw** or **Draw arrow**, then drag. Drag a frame to move its contents together. Shift-click cards to select a group.
- Use **Pan**, pinch to zoom or choose **Fit to view**. Each reader has their own camera.
- Use **Undo** and **Redo** for your own edits. If a collaborator changes a card while you write, **Save as new card** preserves both versions.

The board and its images belong to the Pi workspace. Opening a board requires no NodeTool account, server or project. The board has its own versioned schema. It does not import or sync NodeTool project files.

## Edit with an agent

Mention the board and describe the layout or changes you want. The worker exposes make, read and edit tools. Read the cards before editing so each change includes the observed version. A group of changes succeeds or fails together. On a conflict, read again before retrying.

## Install the archive

Extract the archive into a folder you can keep. Use the Pi Roam CLI with the intended Pi running. From the directory containing the extracted `nodetool-canvas` folder, run these commands.

```sh
pi-roam plugin check "$PWD/nodetool-canvas"
pi-roam plugin install "$PWD/nodetool-canvas" --yes
```

Pi reads the plugin from that folder. The archive includes the local core. Keep the extracted folder as shipped. Running `npm install` there would add the development SDK and its own plugins, which Pi rejects inside another plugin.

## Install a local build

From the NodeTool repository root, use the Node version in `.nvmrc` to build the shared core and stage the plugin. Choose a new folder for the runtime files.

```sh
npm run build --workspace=packages/canvas-core
npm run build --workspace=packages/canvas-stage
npm --prefix plugins/pi-roam-canvas run setup -- --stage "$HOME/nodetool-canvas"
```

Run Pi Roam with the Node version required by [the plugin manifest](package.json). Check the plugin and add it to the intended Pi.

```sh
pi-roam plugin check "$HOME/nodetool-canvas"
pi-roam plugin install "$HOME/nodetool-canvas" --yes
```

Keep the staged folder in place. Staging works offline after the core build. It includes the local core tarball and its installed files. Relative paths start at the directory where you run npm. Choose a destination outside the plugin source. Setup creates missing parent folders and refuses to replace an existing destination. Select a named Pi with the CLI's `--pi` option if needed.

## Develop the plugin

Build the shared core as described in [Install a local build](#install-a-local-build).

Use the Node version required by [the plugin manifest](package.json) for the plugin. Run these commands from the repository root. Setup packs the local core and installs it into an isolated dependency tree. If you have a local Pi release, set `PI_ROAM_RELEASE` to its root. The default is `~/.local/share/pi-roam-release`. Setup uses the npm registry for missing packages. Set `npm_config_offline=true` to limit it to local files and the npm cache.

```sh
cd plugins/pi-roam-canvas
npm run setup
npm run check
npm test
npm run test:page
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/path/to/chromium npm test
```

Repeat the core build and setup after changing the shared package. The browser suite starts disposable Pi servers and exercises desktop and touch layouts.

## Module boundaries

| Module | Responsibility |
| --- | --- |
| [Contract](contract.ts) | Versioned board data, permissions, limits and methods |
| [Board](board/) | Projection, geometry, edits and the view's host interface |
| [Page adapter](view/BoardPage.tsx) | Pi resources, per-page camera, permission changes and actions |
| [Board view](view/Board.tsx) | Rendering, keyboard controls, pointer gestures and the card editor |
| [Server](server.ts) | Transactions, conflict checks, history and image storage |
| [Worker](worker.ts) | Agent tools and mentions |

The web, server and worker entry points load independently. Keep host resources in the page adapter and durable operations behind the contract. Pi supplies React and Elanor. Only the board module imports [canvas core](../../packages/canvas-core/README.md) (layout, camera and gesture entry points). The view mounts [canvas stage](../../packages/canvas-stage/README.md) and receives plain cards and a [board interface](board/ports.ts).

Run the [module boundary tests](../../scripts/__tests__/pi-roam-canvas.test.mjs) from the repository root after changing an import.

```sh
node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/pi-roam-canvas.test.mjs
```
