# Editor packages and Pi Roam Canvas handover

Implementation stopped at the user's request. The working tree contains the work.
**Do not reset, clean or switch this checkout before preserving both tracked and
untracked changes.** The new packages and plugin include untracked source.
The branch is `feat/editor-packages` at `9e423a69bf`, the same commit as
`main` and `origin/main` at handover. No implementation commit or push was made.

The previous local main survives on `backup/main-before-editor-packages-f0d2dc0725`.
Stash `54881126cd` holds overlapping work from `feat/native-storyboard-refs-parity`.
Leave both intact. Pre-existing research HTML under `docs/research/native-runtime-*`,
`gr-e3-*.png` and `packages/runtime/.tmp-sideeffects-bundle-MGJgPU/` are outside
this change. Review the file list before staging.

## What to preserve

The primary goal is independent editor components. The first Pi Roam integration
is a native Canvas plugin. The earlier Timeline iframe experiment stays separate.
Use the [design](../editor-packages-design.md) and
[implementation plan](editor-packages-implementation.md) for the dependency
order, especially A27–A30 and P1–P5.

| Area | Implementation and remaining boundary |
| --- | --- |
| React components | JS Script, Script, Storyboard, Markdown, 3D Model, Audio, Sketch and Timeline live under `packages/{jsscript,script,storyboard,document,model3d,audio,sketch,timeline}-editor`. Each mounted from local tarballs in Chromium. No editor requires a sibling editor or the web app. The packages are private. Registry publication remains untested. |
| Shared code | `document-client` owns browser contracts and synchronization. `ui` owns primitives. `editor-kit` owns shared React behavior. `editor-host-memory` and `editor-host-server` work without React. `timeline-core` lets Script and Storyboard use timeline data without loading the renderer. |
| Web | `web/src/editor_host/` supplies navigation, generation, linked panels and other app services. Workflow UI remains in web. A30 keeps compatibility exports for one release. Timeline's full web layout still uses workspace-only imports, even though its standalone editor and viewer mount independently. |
| Canvas | [Canvas core](../../packages/canvas-core/README.md) shares geometry and commands without runtime dependencies. The [Pi plugin](../../plugins/pi-roam-canvas/README.md) owns its SDK bindings, board model, permissions, storage, media, history and tools. Pi boards do not round-trip NodeTool Creative Canvas metadata. No changes were made to the sibling plugin repositories or the user's Pi installation. |

Local outputs are `dist/editor-dependencies.html` and
`dist/nodetool-canvas-0.1.0.tar.gz`. The report's `#overview/paths` view lists
the Timeline imports and callers. Both outputs predate the final review edits.
The HTML was generated locally. The repository's packed checks produce the
underlying measurements. Keep a copy of the HTML before cleaning build output.

## What the extraction taught us

**D1. Measure installation, emitted assets and browser requests separately.**
Moving the host ports out of the React layer removed UI dependencies from
headless hosts. Splitting timeline data from rendering reduced the JavaScript
loaded by both Script and Storyboard by roughly 440 kB each in local fixtures.
A memory fixture can emit WASM it never requests. Compare the same interaction
and host before attributing bytes to an editor. The public entry point and
the dependency graph both matter.

**D2. Treat each draft as belonging to a specific host, user and project.**
Document IDs alone can collide. Read-only panels must not acquire a dirty
writer. A view closing during live attachment must choose a single writer.
Audio has a separate consistency rule. Pass the original asset's
`sourceUpdatedAt` with `sourceUri` or let the editor fetch the pair.
`MediaPort.replace` requires `expectedUpdatedAt`. Advance the version only after
a successful save. Preserve edits on a conflict. Document this in the
[Audio guide](../../packages/audio-editor/README.md).

**D3. Keep app integration separate from the public editor API.**
An empty legacy import baseline does not prove that web can use only published
exports. Use the boundary report to group Timeline callers by need. Start with
clip lookup, history batching, fold state and inspector helpers. Move pure logic
down and expose narrow commands. Verify the full web layout without
`nodetool-dev` aliases before dropping them. Avoid exporting the entire source tree.

**D4. Match the reuse boundary to the host.** Pi Canvas can share algorithms
while using Pi storage and UI. For a later Timeline plugin, first decide whether
NodeTool owns a live document or Pi owns an imported snapshot. Prototype a
read-only viewer with real media resolution before implementing edits. Check
first playable frame, duplicate React runtimes, permission changes and reconnects.
The user requested a deeper design retrospective. It remains unwritten.

## Review and fixes still open

AGY Neon used `gemini-4-neon-xhigh`. Targeted reviews ran, but the full diff
review was interrupted. The temporary review inventory and logs under
`/private/tmp/nt-editors-9e423` disappeared after the session changed.
No running Neon process was visible at handover. Do not infer approval from
earlier reviews.

**F1. Canvas has an unfinished test-first change.** The new checks in
[scripts/__tests__/pi-roam-canvas.test.mjs](../../scripts/__tests__/pi-roam-canvas.test.mjs)
expect `contract.ts` to import `board/limits.ts` and forbid imports from that
limits file. The file and rule change are missing. Expect this test to fail.
Share coordinate and extent limits with the schema. Clamp group movement
without distorting relative positions. Exercise extreme zoom, resizing,
drawing and placement. Verify that color swatches and the accent border still
resolve in a sheet portaled outside the board root.

**F2. Timeline needs targeted reproductions.** Re-render with an inline
`services` object and check selection, playhead, history and live subscriptions.
`TimelineRoot` currently includes that object in instance creation dependencies.
In `TrackLane`, test dropping video with a deserializer but no
`importVideoWithAudio`. Check that menu items disappear when their picker or
blockout binding is absent. These are review findings pending confirmation.

**F3. Check account changes in the default web host.** A focused reproduction
switched users while remaining logged in with the same project and document.
The original board remained visible. Explicit host changes have coverage.
The default browser host has shared credentials, caches and delayed writes.
Test the old draft, pending writes and the new account together before choosing
a fix. A remount by itself could send an old write with new credentials.

**F4. Verify lint and test coverage after the moves.** Neon flagged missing
design-token and media lint coverage in the extracted editors and kit,
cross-host restrictions and `jsScript` casing, Jest's histogram worker mapping,
optional Zustand peer declarations and custom wrappers replacing the Timeline
test provider. Reproduce each before changing it. Keep negative checks for
media and thumbnail source audits.

**F5. Recheck the latest fixes together.** Focused tests covered reentrant
live attachment and disposal, released media URLs on rapid source changes,
stale audio replacement, and JS edits replayed twice after convergent changes
or retries. Check explicit JS batches and reused operation references.
Rebuild the kit before testing consumers. Verify the native daemon asset
replacement test as well as HTTP and memory hosts.

## Verification to resume

**A1. Reconstruct the review input.** Include tracked changes against
`9e423a69bf` and new files from `git ls-files --others --exclude-standard`.
Exclude the unrelated files above. Use a temporary Git index for rename
detection. Review small, labeled sections with Neon, including tests, generated
asset inputs, manifests, CI and docs. Confirm each section reached the reviewer
with an end marker. Large inline prompts were truncated. Review follow-up diffs.

**A2. Rebuild and rerun the gates.** Earlier typecheck, lint, harness and
isolated browser runs passed before later edits. The affected run passed the
backend phase, then exposed web failures in document sync, media resolution,
thumbnails, asset URLs, Timeline module scope, refusal messages and BoolProperty.
Those had focused fixes. A final green affected run was never established.

```sh
nvm use
scripts/setup-agent-env.sh
npm run build:packages
npm run check:editor-boundaries -- --report --base origin/main
npm run test:editor:packed -- --report "$PWD/dist/editor-reports"
npm run test:affected
npm run typecheck
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
npm run check:agents-docs
```

Use a short temporary directory, monitor free disk space and run the affected
suite and harness sequentially. The previous Mac run needed isolated app data,
the checkout's daemon and migrations, PostgreSQL binaries and Metal WebGPU.
The installed desktop daemon had an older schema. The CLI game golden test
ran in a Linux guest with matching Chromium, fonts and physics dependencies.
The temporary guest and command wrappers are gone. Use equivalent Linux CI
when necessary. Keep the existing expectations and adapter coverage.

**A3. Rebuild delivery artifacts.** Follow the
[Canvas workflow](../../.github/workflows/editor-packed.yml) with the SDK's
Node version and a disposable Pi profile. Earlier checks exercised offline
installation, restart, touch and keyboard use. Repeat on the freshly extracted
archive. Recheck the marketing Timeline embed and production Electron renderer
after changes. Earlier Electron coverage used a test relay and verified local
save, remote update and closing a tab. It did not cover packaged process exit.
