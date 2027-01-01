# Pi Roam editor handover

The shared NodeTool checkout is on `main` at `03f952a19256`. The plugin
directories and several scripts are untracked. Keep them with the tracked
changes. Run `git status --short --branch` and
`git ls-files --others --exclude-standard` before moving the work.
No commit, push or installation in the user's Pi has taken place.

The local backup is `dist/pi-roam-editors.patch`, also bundled in
`dist/pi-roam-handover.zip` with the installable plugin archives and
desktop and phone screenshots. In a separate clean checkout at the same base,
run `git apply --check /path/to/pi-roam-editors.patch` before applying it.
The shared checkout already contains all changes.

## What is here

| Editor | Entry points and scope |
| --- | --- |
| [Timeline](../../plugins/pi-roam-timeline/README.md) | The [sequence](../../plugins/pi-roam-timeline/sequence/) supports media, titles, trimming, splitting, playback and subtitle or sequence export. Exported sequences reference Pi media IDs. |
| [Sketch](../../plugins/pi-roam-sketch/README.md) | The [view](../../plugins/pi-roam-sketch/view/) uses the image editor's painting tools. The [server](../../plugins/pi-roam-sketch/server/) stores strokes, layers, reference images and per-author history. |

Each plugin has a contract, web page, server, agent worker and isolated SDK.
Timeline uses [revision and undo checks](../../plugins/pi-roam-shared/history.ts).
The [installer](../../scripts/setup-pi-roam.mjs) also serves Creative Canvas.
Its old script path still works. See the [editor design](../editor-packages-design.md#native-pi-roam-editors)
and [packed editor workflow](../../.github/workflows/editor-packed.yml).

## Handover builds

The local `dist/nodetool-{timeline,sketch}-0.1.0.tar.gz` archives
contain independent offline installs. Both passed `pi-roam plugin check`,
installed together in a fresh temporary Pi, loaded cleanly after restart and
were stopped before cleanup. The desktop and phone screenshots are under
`dist/editor-reports/pi-editors/` and packaged in `dist/pi-roam-handover.zip`.

## Verified checks

| Scope | Verified |
| --- | --- |
| Timeline | `tsc`, Biome, `pi-roam plugin check`, sequence, server, worker, page (`test/view.test.tsx`) and desktop and phone browser suites (`test/server.browser.test.ts` covering media import, seeking, edge trimming, reload, viewer mode and JSON and SRT export). |
| Sketch | Complete [README](../../plugins/pi-roam-sketch/README.md), `tsc`, Biome, `pi-roam plugin check`, history, server, worker, page (`test/view.test.tsx`) and desktop and phone browser suites (`test/server.browser.test.ts` covering reference import, painting, undo and redo, erasing, reload, desktop session pane and PNG export). |
| Shared exports | `node --test plugins/pi-roam-shared/test/exports.test.mjs` validated timeline export validation. |
| Combined Pi install | Offline archives staged outside the plugin sources, verified with `pi-roam plugin check`, installed together in a disposable Pi and verified loaded after restart. |
| Repository gates | `npm run build:packages`, `npm run test:affected`, `npm run typecheck`, `npm run lint`, `npm run dev:nodetool -- harness gate --base origin/main` (4/4 selfchecks) and `npm run check:agents-docs`. |

## Re-running verification

Use the Node version required by each [plugin manifest](../../plugins/pi-roam-timeline/package.json)
for plugin commands and set `CHROMIUM_BIN` to a Chromium or Chrome executable.

```sh
export PI_ROAM_BROWSER_TESTS=1
export PI_ROAM_SHOTS="$PWD/dist/editor-reports/pi-editors"
for editor in timeline sketch; do
  (
    cd "plugins/pi-roam-$editor" &&
    npm run format && npm run check && npm test && npm run test:page
  ) || break
done
node --test plugins/pi-roam-shared/test/exports.test.mjs
```

Switch back to the Node version in `.nvmrc` and set
`export TMPDIR="$(realpath "${TMPDIR:-/tmp}")"` on macOS before running the
[required repository checks](../../AGENTS.md#mandatory-post-change-verification).

```sh
npm run build:packages
npm run test:affected
npm run typecheck
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
npm run check:agents-docs
```
