# Shared headless canvas stage design

Status: architecture revised (D1–D11). Builds on [editor packages design](../editor-packages-design.md),
[editor packages handover](editor-packages-handover.md), and
[creative canvas vision](creative-canvas-vision.md).

## Problem

NodeTool has two separate canvas UIs that share only low-level geometry:

- **Web Creative Canvas** ([CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx))
  renders on `@xyflow/react` (React Flow) and MUI/Emotion, backed by `.canvas.json`
  project assets and NodeTool stores.
- **Pi Roam Canvas** ([Board.tsx](../../plugins/pi-roam-canvas/view/Board.tsx))
  renders on a custom CSS-transformed DOM viewport and Pi's Elanor UI kit, backed
  by Pi's versioned card store and board-local images.

Both import `@nodetool-ai/canvas-core` for box layout and drag containment, but
camera transforms, viewport culling, pointer/pinch gestures, resize previews,
drawing strokes, keyboard navigation, and basic card rendering are implemented
twice.

Sharing the existing web canvas component directly with Pi Roam fails for two
reasons:

1. **Design-system clash.** Pi Roam uses `@earendil-works/elanor-react`,
   `--semantic-*` CSS variables, and host-portaled `SheetFrame` dialogs. Pulling
   MUI, Emotion, and `i18next` into a Pi plugin breaks visual consistency,
   bypasses Pi's sheet/mobile shell, and inflates the offline plugin archive.
2. **Graph library mismatch.** React Flow is built for node-and-port graphs.
   Web Creative Canvas already bypasses React Flow for frame-containment drags,
   mounts a separate pointer-capture overlay for pen and arrow strokes
   ([CanvasInkLayer.tsx](../../web/src/components/creative_canvas/CanvasInkLayer.tsx)),
   and adds hidden handles just to draw annotation arrows
   ([CanvasNodes.tsx](../../web/src/components/creative_canvas/CanvasNodes.tsx)).

## Goal and non-goals

**Goal.** Share one headless infinite-canvas stage, interaction engine, and
built-in card set between NodeTool web and Pi Roam, following the split used
by tldraw (`@tldraw/editor` headless stage, `ShapeUtil` registry, and host-owned
UI chrome and storage).

**Non-goals.**

- Replacing React Flow in the workflow [NodeEditor](../../web/src/components/node_editor/NodeEditor.tsx).
  That stays in `web/` under Q3 in [editor-packages-design.md](../editor-packages-design.md#standalone-and-release-decisions).
- Forcing one persistence schema or wire protocol onto both NodeTool and Pi.
  Each host keeps its own storage, permissions, and undo semantics.
- Supporting item rotation. Neither `.canvas.json` nor Pi `Card` stores rotation.
- Bundling MUI, Emotion, Elanor, React Flow, or `react` inside the shared stage
  package.

## Target architecture

```mermaid
flowchart TB
  core["@nodetool-ai/canvas-core (F0)\nPure TS: rects, camera, culling, paint order, drag, stroke math"]
  stage["@nodetool-ai/canvas-stage (FS)\nReact-only headless viewport, gestures, tools, ItemSpec registry"]
  web["NodeTool Web Creative Canvas (F5 / future F3)\nMUI chrome, .canvas.json / live host, NodeTool ItemSpecs"]
  pi["Pi Roam Canvas Plugin\nElanor chrome, SheetFrame, Pi versioned store, core ItemSpecs"]

  stage --> core
  web --> stage
  web --> core
  pi --> stage
  pi --> core
```

### Package responsibilities

| Package | Runtime deps | Owns | Does not own |
| --- | --- | --- | --- |
| [`@nodetool-ai/canvas-core`](../../packages/canvas-core/README.md) | None | Coordinate math, camera (`scenePoint`, `screenPoint`, `zoomAt`, `placeCamera`, `inViewport`), indexed `absoluteRects`, deterministic `sortPaintOrder`, bounds, culling, frame containment, drag/resize/stroke planning, coordinate clamping | React, DOM, storage, UI chrome |
| `@nodetool-ai/canvas-stage` (`FS`, new) | `canvas-core`, peer `react` | Infinite viewport container, CSS camera transform, item culling, pointer/touch/pinch handlers, opt-in keyboard hook, tool state machine, `ItemSpec` registry, preview layer, core item spec factory (`note`, `text`, `frame`, `image`, `ink`, `arrow`), plain prefixed CSS (`stage.css`) and `--nt-canvas-*` variable contract | MUI, Emotion, Elanor, React Flow, `@nodetool-ai/ui`, `@nodetool-ai/editor-kit`, `react-dom`, storage, undo history, toolbars, dialogs, agent tools, hardcoded UI strings |
| `web/src/components/creative_canvas/` | `canvas-stage`, `@nodetool-ai/ui`, app stores | MUI toolbars, `SelectionBar`, `AnchoredComposer`, `.canvas.json` persistence, media resolution, NodeTool `ItemSpec`s (`svg`, `slot`, `linked`, `storyboard-strip`, `storyboard-shot`, `take`), raised `derived_from`/annotation edges, `CanvasTagLayer`, `AgentPresenceLayer`, global shortcut bindings | Low-level pan/zoom, culling, drag math, pointer/pinch state machine |
| [`plugins/pi-roam-canvas/`](../../plugins/pi-roam-canvas/README.md) | `canvas-stage`, `canvas-core`, peer `@earendil-works/pi-roam` (`react` and `@earendil-works/elanor-react` provided by the Pi host) | Pi contract, `board/limits.ts`, permissions, server transactions, per-author undo, board-local images, worker tools, Elanor `Toolbar`, Pi `SheetFrame` editors (`CardEditor`, `CardReader`), plugin-owned `board.module.css` with `--semantic-*` to `--nt-canvas-*` mapping | Viewport/camera math, gesture state machine, culling, core card DOM/SVG rendering |

### Layer `FS` and boundary enforcement

Declaring `@nodetool-ai/canvas-stage` as layer `F2` fails for two reasons. First,
`scanPackage` in [scripts/check-editor-boundaries.mjs](../../scripts/check-editor-boundaries.mjs)
requires every `F1`, `F2`, and `F3` package to declare every `SHARED_PEERS` entry
present in `web/package.json` (including MUI, Emotion, `i18next`, `react-dom`, and
`@mui/icons-material`). Second, `packageAllows` in the same script permits
`@nodetool-ai/ui`, `@mui/*`, `@emotion/*`, `@xyflow/react`, and Elanor for `F2`.

To keep `@nodetool-ai/canvas-stage` strictly UI-framework-free and enforceable,
introduce a dedicated headless React layer **`FS`** (`"nodetool": { "layer": "FS" }`):

1. **[scripts/lib/editor-packages.mjs](../../scripts/lib/editor-packages.mjs):**
   Add `FS: ["F0"]` to `BROWSER_LAYERS` and update `F3` to
   `["F0", "F1", "F2", "FS"]`. `F0` and `F4` cannot import `FS`, and `FS` can
   import only `F0` workspaces such as `@nodetool-ai/canvas-core`.
2. **[scripts/check-editor-boundaries.mjs](../../scripts/check-editor-boundaries.mjs):**
   - `expectedLayer(dir)`: return `"FS"` for `"packages/canvas-stage"` so omitting
     `nodetool.layer` fails instead of silently skipping the audit.
   - `packageAllows(layer, target, packages)`: after checking internal
     `@nodetool-ai/*` targets against `BROWSER_LAYERS.FS`, enforce a strict
     external allowlist for `FS` that permits ONLY `react` in manifest
     dependencies and ONLY `"react"` or `"react/jsx-runtime"` in source imports.
     This blocks `@nodetool-ai/ui`, `@nodetool-ai/editor-kit`, `@mui/*`,
     `@emotion/*`, `@xyflow/react`, `@earendil-works/*`, `react-dom`, `zustand`,
     `@tanstack/react-query`, `i18next`, `react-i18next`, `@fontsource/*`,
     `@trpc/*`, `react-router*`, and all other external packages.
   - `scanPackage` peer checks: keep `["F1", "F2", "F3"]` unchanged and add an
     `else if (layer === "FS")` branch requiring a non-optional
     `peerDependencies.react` matching `web/package.json` (currently `^19.2.7`),
     forbidding `react` in `dependencies` or `optionalDependencies`, and rejecting
     any other key in `peerDependencies`.
   - `scanPackage` network guard: extend `onNetwork` to
     `["FS", "F1", "F2", "F3"].includes(layer)` so `FS` cannot call `fetch` or
     `WebSocket`.
   - `webRule`: include `"FS"` alongside `["F0", "F1", "F2"]`.
3. **[scripts/editor-packed-consumer.mjs](../../scripts/editor-packed-consumer.mjs):**
   Update `inspectEditorInstall` to include `"FS"` beside `["F1", "F2"]` so `F4`
   standalone hosts cannot pull in `FS`. Optionally add an `"FS"` profile with a
   `scripts/fixtures/canvas-stage.tsx` smoke fixture for packed Vite/Playwright
   verification. If that optional fixture is added, also add `canvas-stage` to
   the fixture regex in `PATH_CHECKS` in
   [scripts/test-affected.mjs](../../scripts/test-affected.mjs) so editing the
   fixture does not fall through as a global change triggering every test suite.
4. **[scripts/__tests__/check-editor-boundaries.test.mjs](../../scripts/__tests__/check-editor-boundaries.test.mjs):**
   Add negative fixtures for `packages/canvas-stage` (missing or wrong layer,
   `react` in `dependencies`, optional `react` peer, mismatched `react` range,
   extra peer, importing or depending on `@nodetool-ai/ui`,
   `@nodetool-ai/editor-kit`, `@mui/material`, `@emotion/react`,
   `@xyflow/react`, `@earendil-works/elanor-react`, `react-dom`, `i18next`,
   `fetch`, or `node:fs`, and `F4` importing `FS`) plus positive fixtures (`FS`
   importing `@nodetool-ai/canvas-core` and `react` only, and `F3` importing
   `FS`).
5. **[scripts/test-affected.mjs](../../scripts/test-affected.mjs)** and
   **[scripts/__tests__/test-affected.test.mjs](../../scripts/__tests__/test-affected.test.mjs):**
   Change `/^packages\/canvas-core\//` to `/^packages\/canvas-(?:core|stage)\//`
   so stage changes trigger `PI_CANVAS_CHECK`, and add unit tests covering both
   paths.
6. **[.github/workflows/editor-packed.yml](../../.github/workflows/editor-packed.yml):**
   Add `packages/canvas-stage` to the `canvas-changes.txt` diff path list, and
   run `npm run build --workspace=packages/canvas-stage` and
   `npm run test --workspace=packages/canvas-stage` right after `canvas-core`
   before Pi staging.
7. **[docs/editor-packages-design.md](../editor-packages-design.md):**
   Add `FS` to the layer table when `packages/canvas-stage` lands in Phase 2.
   (`scripts/check-document-sync-boundary.mjs` continues checking only `F2`, `F3`,
   and `F4` because `FS` owns no document sync.)

### Offline multi-tarball Pi staging

Pi Roam 1.11.0 provides `react: "19.3.0"` from the host runtime (which satisfies
`web/package.json`'s `^19.2.7`), and Pi's `hostDependencyIn` check forbids plugins
from shipping `react` in `dependencies` or `optionalDependencies`. Because
`@nodetool-ai/canvas-stage` declares `peerDependencies: { "react": "^19.2.7" }`,
an offline `npm install` without `--legacy-peer-deps` fails with `ENOTCACHED` on
an empty cache or pulls `react` into the staged archive from a warm cache.

Update [scripts/setup-pi-roam-canvas.mjs](../../scripts/setup-pi-roam-canvas.mjs)
and [plugins/pi-roam-canvas/test/stage.ts](../../plugins/pi-roam-canvas/test/stage.ts)
in Phase 2 as follows:

1. Replace single-package `core` handling with an ordered workspace list
   `[packages/canvas-core, packages/canvas-stage]`. Validate exact version parity
   against `plugins/pi-roam-canvas/package.json` `dependencies` and confirm built
   outputs exist (`dist/index.js` for both, plus `dist/stage.css` for
   `canvas-stage`).
2. Pack both tarballs into the stage directory and rewrite both entries in
   `manifest.dependencies` to `"file:./<filename>.tgz"`. Declaring both tarballs
   at the root ensures the nested `@nodetool-ai/canvas-core` edge inside
   `canvas-stage` resolves locally during both `setup -- --stage` and
   `pi-roam plugin install`.
3. Pass `--legacy-peer-deps` to `npm install` in both `--stage` and dev modes
   (matching Chord's own plugin installer flags). Dev mode still installs all
   regular dependencies of `@earendil-works/pi-roam`, including `react`.
4. Assert after `--stage` install that `target/node_modules/react` does not exist,
   no top-level package outside `@nodetool-ai/` (ignoring `.package-lock.json`)
   was installed, and `target/node_modules/@nodetool-ai/canvas-stage/node_modules`
   does not exist.
5. Update [plugins/pi-roam-canvas/test/stage.ts](../../plugins/pi-roam-canvas/test/stage.ts)
   to copy both `canvas-core` and `canvas-stage` (or all `@nodetool-ai/*` deps
   declared in `package.json`) when staging the browser test fixture.
6. Extend [scripts/__tests__/setup-pi-roam-canvas.test.mjs](../../scripts/__tests__/setup-pi-roam-canvas.test.mjs)
   with a synthetic `packages/canvas-stage` fixture (`dependencies` referencing
   `@nodetool-ai/canvas-core` and `peerDependencies` requiring `react`) and
   verify offline `--stage` succeeds with both an empty cache and a warm cache,
   produces no symlinks, no nested `node_modules`, and no `node_modules/react`.

## Rendering model and CSS architecture

Adopt the hybrid DOM model used by tldraw and validated in Pi's
[CardLayer.tsx](../../plugins/pi-roam-canvas/view/CardLayer.tsx):

1. **CSS-transformed HTML viewport.** A single stage layer applies
   `transform: translate(x, y) scale(zoom)` from camera state. Items render in a
   flat DOM list positioned at their resolved `absoluteRect` using
   `translate(x, y)`. Rich HTML content (text editing, video takes, live linked
   previews, buttons) works natively without `<foreignObject>` hacks, and culling
   a parent never unmounts non-culled children.
2. **Inline SVG only for vector primitives.** Ink strokes, arrows, pin lines,
   and SVG diagram cards render inline `<svg>` inside their own bounds. The
   canvas itself is not a monolithic SVG tree.
3. **Opt-in per-item viewport culling.** Items outside
   `inViewport(camera, size, marginPx)` unmount only when
   `spec.canCull?.(item, state)` returns `true`. The stage never culls items that
   are `selected`, `focused`, `editing`, `isPreviewing`, or the roving `tabStop`
   (`item.id === tabStop`, keeping keyboard entry reachable even when the
   viewport has `tabIndex={-1}` and the tab stop is off-screen). Host specs
   default to `canCull` returning `false` so stateful cards (video takes, inline
   editors, storyboard strips) never unmount silently. Core specs opt in when
   idle.
4. **Ref-driven stroke preview.** Active pen and arrow previews update an SVG
   overlay through DOM refs during `pointermove`, preserving web's 120Hz zero
   re-render drawing path from [CanvasInkLayer.tsx](../../web/src/components/creative_canvas/CanvasInkLayer.tsx).
   Hover and selection use CSS outlines. (No `<canvas>` `Path2D` indicator layer
   ships initially. Revisit only if a 1,000-item benchmark exceeds 16ms per
   frame under R4.)
5. **Plain prefixed CSS and `--nt-canvas-*` tokens (not CSS Modules).**
   Pi's bundler (`@earendil-works/chord/dist/node/plugins/build.js`) skips CSS
   Module scoping for any file inside `node_modules` (`place === "package"` or
   `"outside"`), falling back to esbuild's plain `"css"` loader so a dependency
   `.module.css` default export compiles to `{}` with zero build error while
   jsdom page tests falsely proxy class names. Because of this:
   - `@nodetool-ai/canvas-stage` ships **plain prefixed CSS** (`src/stage.css`),
     with `isolation: isolate` on `.nt-stage-root` and all selectors prefixed
     `.nt-stage-*`, reading every color, spacing, radius, shadow, and font value
     from `--nt-canvas-*` custom properties.
   - `packages/canvas-stage/package.json` declares `"sideEffects": ["**/*.css"]`,
     exports `"."`, `"./items"`, and
     `"./styles.css": { "nodetool-dev": "./src/stage.css", "default": "./dist/stage.css" }`
     (matching [packages/timeline-editor/package.json](../../packages/timeline-editor/package.json)),
     and includes `"dist/**/*.css"` in `"files"`.
   - Because [scripts/build-typescript-workspace.mjs](../../scripts/build-typescript-workspace.mjs)
     runs only `tsc --build`, `packages/canvas-stage/scripts/copy-assets.mjs`
     (modeled on [packages/timeline-editor/scripts/copy-resources.mjs](../../packages/timeline-editor/scripts/copy-resources.mjs))
     copies `src/**/*.css` to `dist/` and prunes removed CSS files as part of
     `"build": "node ../../scripts/build-typescript-workspace.mjs && node scripts/copy-assets.mjs"`.
   - [web/jest.config.ts](../../web/jest.config.ts) adds an explicit
     `"^@nodetool-ai/canvas-stage/styles\\.css$": "<rootDir>/src/__mocks__/styleMock.ts"`
     entry **before** the `^@nodetool-ai/canvas-stage/(.*)$` subpath mapper
     (matching the `harmony.css` rule in `web/jest.config.ts`), so the subpath
     mapper does not shadow the generic CSS rule and point to a nonexistent
     `src/styles.css`.
   - Hosts map `--nt-canvas-*` on the stage wrapper and on any portaled dialog
     root. Pi keeps its plugin-owned [board.module.css](../../plugins/pi-roam-canvas/view/board.module.css)
     (`place === "own"`, scoped by Chord) to map `--semantic-*` tokens to
     `--nt-canvas-*`. Web maps `--nt-canvas-*` to `theme.vars.palette.*` and
     `@nodetool-ai/ui` tokens.

### Slot layering

Inside `<CanvasStage>` (`.nt-stage-root`, `isolation: isolate`), layers paint
strictly bottom to top:

1. **Background grid:** CSS radial dots scaled by a coarsened power-of-two zoom
   grid.
2. **`underlay?: (ctx: StageSlotContext) => ReactNode`:** canvas-space
   (`translate(x, y) scale(zoom)`), behind items, `pointer-events: none` wrapper.
3. **Item layer:** canvas-space, flat DOM tiles positioned at resolved
   `absoluteRect` in deterministic paint order.
4. **`edges?: (ctx: StageSlotContext) => ReactNode`:** canvas-space **above
   items**, matching web's `Z_INDEX.dropdown` edge layer in
   [CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx)
   and [CanvasEdges.tsx](../../web/src/components/creative_canvas/CanvasEdges.tsx)
   and `captureBoard` drawing arrows after items in
   [canvasCapture.ts](../../web/src/components/creative_canvas/canvasCapture.ts).
   The wrapper uses `pointer-events: none`, SVG hit paths use `strokeWidth: 16`,
   `pointerEvents: "stroke"`, and `data-stage-interactive="drag select"`, and
   label chips use `pointerEvents: "auto"` with
   `data-stage-interactive="drag select keys"`. That opt-out stops clicks on an
   edge hit path from bubbling into empty-canvas drags or firing
   `onPointerIntent({ itemId: null })` (which would clear edge selection or spawn
   text in the text tool), while clicking empty canvas space fires
   `onPointerIntent({ kind: "click", itemId: null, ... })` so the host clears
   `selectedEdgeIds`.
5. **Active preview and marquee layer:** ref-driven 120Hz SVG stroke/arrow
   preview and marquee rectangle (`pointer-events: none`).
6. **`overlay?: (ctx: StageSlotContext) => ReactNode`:** canvas-space above items
   and edges (`pointer-events: none` container). Web mounts
   [CanvasTagLayer.tsx](../../web/src/components/creative_canvas/CanvasTagLayer.tsx)
   and the canvas-space parts of
   [AgentPresenceLayer.tsx](../../web/src/components/creative_canvas/AgentPresenceLayer.tsx)
   (pulse rings, generation ghosts, counter-scaled cursor), reading preview-resolved
   `ctx.items` and `ctx.absoluteRects` so tags and rings follow live drags.
7. **`screenOverlay?: (ctx: StageSlotContext) => ReactNode`:** unscaled
   screen-space (`position: absolute; inset: 0; pointer-events: none`, with
   interactive children setting `pointer-events: auto` and
   `data-stage-interactive="drag select wheel keys"`). Web mounts `SelectionBar`
   (replacing `NodeToolbar` at fixed screen size), `AnchoredComposer` from
   [CanvasSelectionUi.tsx](../../web/src/components/creative_canvas/CanvasSelectionUi.tsx),
   and the off-screen `AgentPresenceLayer` edge chip here.
8. **`emptyState?: ReactNode`:** centered overlay (`pointer-events: none`
   container, `pointer-events: auto` on interactive buttons).

## Core contracts

### Coordinate and paint-order invariants

- **Parent-local item coordinates.** Every `StageItem`, `ItemMove`, `ItemResize`,
  and `DragUpdate.positions` entry uses **parent-local** `x` and `y` (equal to
  board-absolute when `parentId` is omitted).
- **Board-absolute pointer and rect geometry.** Pointer coordinates (`pointer`,
  `at`), `StrokeCommit.points`, `ArrowCommit.start`/`end`, and `absoluteRects`
  entries are always **board-absolute**.
- **Indexed `absoluteRects`.** `@nodetool-ai/canvas-core/layout` exports
  `absoluteRects(items: readonly CanvasBox[]): Map<string, Rect>`, computing all
  board-absolute rectangles in one O(n) memoized pass with a cycle guard instead
  of quadratic per-item parent lookups.
- **Deterministic paint order (`sortPaintOrder`).** `@nodetool-ai/canvas-core/layout`
  exports `sortPaintOrder(items)`, a stable topological sort where (1) every
  parent precedes its descendants, (2) ready items sort ascending by
  `item.z ?? 0`, and (3) equal `z` preserves input array order. Selection never
  alters paint order. Hit-testing fallback uses the exact reverse order, and
  [canvasCapture.ts](../../web/src/components/creative_canvas/canvasCapture.ts)
  uses the same `sortPaintOrder`. Pi projects frames with negative `z`
  (such as `-1_000_000 + card.z`) instead of CSS `z-index: -1`, and web projects
  `z: Z_ORDER[item.type]`.
- **Containment predicate.** `beginCanvasDrag(items, ids, options?)` in
  `@nodetool-ai/canvas-core/gestures` accepts
  `options?: { carriesContained?: (box: CanvasBox) => boolean }` (defaulting to
  `box.type === "frame"`), resolving geometric containment via `absoluteRects`.
  The stage passes `(box) => Boolean(specs.get(box.type ?? "")?.carriesContained)`.

### Stage types and host port

Extends the host-port pattern in [ports.ts](../../plugins/pi-roam-canvas/board/ports.ts)
with explicit base snapshots, live drag updates, measured heights, commit results,
and camera/slot hooks:

```ts
import type {
  ClipboardEvent,
  DragEvent,
  FocusEventHandler,
  KeyboardEventHandler,
  PointerEvent,
  ReactNode,
  Ref,
  RefObject,
} from "react";
import type { Camera, Size } from "@nodetool-ai/canvas-core/camera";
import type { CanvasPoint, StrokePoint } from "@nodetool-ai/canvas-core/gestures";
import type { Rect } from "@nodetool-ai/canvas-core/layout";

export type BuiltinStageToolId = "select" | "pan" | "ink" | "arrow";
export type StageToolId = BuiltinStageToolId | (string & {});

export type CommitResult = "applied" | "rejected" | "consumed";

export interface StageLimits {
  readonly minCoordinate?: number;       // Pi: -1_000_000
  readonly maxCoordinate?: number;       // Pi:  1_000_000
  readonly minExtent?: number;           // Pi: 1
  readonly maxExtent?: number;           // Pi: 100_000
  readonly minZoom?: number;             // default: 0.1 (Pi: 0.00001)
  readonly maxZoom?: number;             // default: 4   (Pi: 5)
  /** Manual zoom-out floor so overview fitView does not jump during zoomAt. */
  readonly interactiveMinZoom?: number;  // default: 0.1
  /** Max recorded points per ink stroke (Pi: 2_048). */
  readonly maxStrokePoints?: number;
  /** Max items mutated in one commit (Pi: 64). */
  readonly maxCommitItems?: number;
}

export interface StageItem<TData = unknown> {
  readonly id: string;
  readonly type: string;
  /** Parent-local x and y (board-absolute when parentId is omitted). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** Positive height (fallback estimate for autoHeight items until measured). */
  readonly height: number;
  readonly parentId?: string;
  /** Paint band, defaulting to 0. */
  readonly z?: number;
  /** Optional host CAS version (Pi Card.version). */
  readonly version?: number;
  readonly locked?: boolean;
  readonly hidden?: boolean;
  readonly data: TData;
}

export type ResizeHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

export interface ItemResizeConfig {
  readonly handles: readonly ResizeHandle[];
  /** Lock aspect ratio always or while Shift is held. */
  readonly keepAspect?: boolean | "shift";
  /** Restrict resize axis (for example "x" for autoHeight text). Default: "both". */
  readonly axis?: "both" | "x" | "y";
  readonly min?: { readonly width?: number; readonly height?: number };
  readonly max?: { readonly width?: number; readonly height?: number };
}

export interface ItemCullState {
  readonly selected: boolean;
  readonly focused: boolean;
  readonly editing: boolean;
  readonly isPreviewing: boolean;
  /** True when this item is the current roving keyboard tabStop. */
  readonly isTabStop: boolean;
}

export interface StageLabels {
  readonly viewport: string;
  readonly viewportDescription?: string;
  readonly selected: string;
  readonly resize: string;
  readonly loadImageError: string;
  readonly retry: string;
  readonly itemKinds: Readonly<Record<string, string>>;
}

export interface ItemRenderContext<TData = unknown> {
  /** Resolved item with active drag, resize, or settling preview overlaid. */
  readonly item: StageItem<TData>;
  /** Resolved board-absolute rectangle. */
  readonly absoluteRect: Rect;
  readonly selected: boolean;
  readonly focused: boolean;
  readonly editable: boolean;
  readonly isPreviewing: boolean;
  readonly zoom: number;
}

export interface ItemSpec<TData = unknown> {
  readonly type: string;
  /** Omitted or returning null disables resize handles. */
  readonly resize?: ItemResizeConfig | ((item: StageItem<TData>) => ItemResizeConfig | null);
  /** True when DOM content drives height (web text, note, take). Triggers onMeasure. */
  readonly autoHeight?: boolean;
  /** Fixed minimum height in canvas px for autoHeight items (never item.height). */
  readonly minHeight?: number;
  /** Per-item culling predicate. Defaults to false for host specs. */
  canCull?(item: StageItem<TData>, state: ItemCullState): boolean;
  /** True when dragging this item geometrically carries top-level items centered inside it. */
  readonly carriesContained?: boolean;
  /**
   * Optional geometric hit test against board-absolute point and resolved absoluteRect
   * (such as ink and arrow stroke distance). Returning false falls through in reverse paint order.
   */
  hitTest?(
    item: StageItem<TData>,
    point: CanvasPoint,
    absoluteRect: Rect,
    zoom: number,
  ): boolean;
  /** Optional accessible label for the item tile (aria-label). */
  getAccessibleLabel?(item: StageItem<TData>, labels: StageLabels): string;
  render(ctx: ItemRenderContext<TData>): ReactNode;
}

export interface StrokeStyle {
  /** CSS color or custom property (for example "var(--nt-canvas-accent)"). */
  readonly color: string;
  /** Optional host semantic color token echoed on commit (Pi Palette or web InkColor). */
  readonly colorToken?: string;
  readonly width: number;
  readonly dashArray?: string;
}

export interface ItemMove {
  /** Snapshot captured at pointer-down or keyboard-step start (preserves version and origin). */
  readonly base: StageItem;
  /** New parent-local x and y. */
  readonly x: number;
  readonly y: number;
  readonly parentId?: string;
}

export interface MoveCommit {
  readonly moves: readonly ItemMove[];
  /** Board-absolute pointer position at drop (omitted for keyboard nudges). */
  readonly pointer?: CanvasPoint;
  readonly source: "pointer" | "keyboard";
}

export interface ItemResize {
  /** Snapshot captured at gesture start (preserves version and origin). */
  readonly base: StageItem;
  /** Full new parent-local rectangle (x and y shift on n, nw, ne, w, and sw handles). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly source: "pointer" | "keyboard";
}

export interface StrokeCommit {
  /** Board-absolute stroke points. */
  readonly points: readonly StrokePoint[];
  readonly pointerType: string;
  readonly style: StrokeStyle;
  /** Optional item returned by pickTarget for drawing attachment. */
  readonly targetItem?: StageItem;
  /** Maps any board-absolute point to client coordinates (used by web strokeOnTake). */
  canvasToScreen(point: CanvasPoint): CanvasPoint;
}

export interface ArrowCommit {
  readonly start: CanvasPoint;
  readonly end: CanvasPoint;
  readonly pointerType: string;
  readonly style: StrokeStyle;
  readonly sourceItem?: StageItem;
  readonly targetItem?: StageItem;
}

export interface DragUpdate {
  readonly phase: "start" | "move" | "end" | "cancel";
  readonly ids: readonly string[];
  /** Board-absolute pointer position (used by web shotAtPoint). */
  readonly pointer: CanvasPoint;
  /** Preview parent-local positions keyed by item id. */
  readonly positions: Readonly<Record<string, CanvasPoint>>;
  /** Resolved items with preview positions overlaid. */
  readonly items: readonly StageItem[];
}

export interface PointerModifiers {
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly ctrl: boolean;
}

export type PointerIntentKind =
  | "click"
  | "doubleClick"
  | "tap"
  | "hoverEnter"
  | "hoverLeave";

export interface PointerIntent {
  readonly kind: PointerIntentKind;
  /** Hit item id, or null for empty canvas space. */
  readonly itemId: string | null;
  /** Board-absolute canvas coordinates. */
  readonly at: CanvasPoint;
  /** Client coordinates. */
  readonly client: CanvasPoint;
  readonly pointerType: string;
  readonly modifiers: PointerModifiers;
}

export interface CameraChangeMeta {
  readonly source: "user" | "api" | "init";
  readonly phase: "start" | "move" | "end";
}

export interface StagePort {
  readonly items: readonly StageItem[];
  readonly camera: Camera | null;
  readonly selectedIds: readonly string[];
  readonly editingId?: string | null;
  readonly tool: StageToolId;
  readonly editable: boolean;
  readonly busy?: boolean;
  readonly limits?: StageLimits;
  readonly strokeStyle?: StrokeStyle;
  readonly labels: StageLabels;

  onCameraChange?(camera: Camera, meta: CameraChangeMeta): void;
  onSelectionChange(ids: string[]): void;
  onToolChange?(tool: StageToolId): void;

  /** Live drag notifications for host drop targets (such as web drag-to-shot highlight). */
  onDragUpdate?(update: DragUpdate): void;

  /** Atomic gesture commits carrying gesture-start base snapshots. */
  onCommitMove?(commit: MoveCommit): CommitResult | Promise<CommitResult>;
  onCommitResize?(resize: ItemResize): CommitResult | Promise<CommitResult>;
  onCommitStroke?(stroke: StrokeCommit): CommitResult | Promise<CommitResult>;
  onCommitArrow?(arrow: ArrowCommit): CommitResult | Promise<CommitResult>;
  onCommitError?(error: unknown): void;

  /**
   * Syncs DOM-measured height for autoHeight items (unscaled canvas px).
   * Host must never record an undo step or bump a document revision in response.
   */
  onMeasure?(id: string, height: number): void;

  /** Unified pointer intent for empty/item click, doubleClick, read-only tap, and hover. */
  onPointerIntent?(intent: PointerIntent): void;

  /** Raw DataTransfer so hosts handle files, plain text, and custom payloads. */
  onDrop?(dataTransfer: DataTransfer, at: CanvasPoint, event: DragEvent): void;
  onPaste?(clipboardData: DataTransfer, at: CanvasPoint, event: ClipboardEvent): void;

  /**
   * Optional drawing-tool target picker.
   * For arrow, called at start and end points. For ink, called at commit with the stroke bounds
   * and its center point (matching canvas-core gestures). Web wires hitTestCanvas; Pi omits.
   */
  pickTarget?(
    target: { readonly point: CanvasPoint; readonly bounds?: Rect },
    tool: "ink" | "arrow",
    items: readonly StageItem[],
    absoluteRects: ReadonlyMap<string, Rect>,
  ): StageItem | undefined;
}
```

### Custom tools, handle, slot context, and hooks

```ts
export interface StageToolContext {
  readonly camera: Camera;
  readonly size: Size;
  readonly items: readonly StageItem[];
  readonly absoluteRects: ReadonlyMap<string, Rect>;
  readonly selectedIds: readonly string[];
  readonly editable: boolean;
  screenToCanvas(clientPoint: CanvasPoint): CanvasPoint;
  canvasToScreen(canvasPoint: CanvasPoint): CanvasPoint;
  hitTestItem(clientTarget: EventTarget | null, canvasPoint: CanvasPoint): StageItem | undefined;
}

export interface StageToolHandler {
  readonly id: string;
  readonly cursor?: string;
  onPointerDown?(event: PointerEvent, ctx: StageToolContext): void;
  onPointerMove?(event: PointerEvent, ctx: StageToolContext): void;
  onPointerUp?(event: PointerEvent, ctx: StageToolContext): void;
  onCancel?(ctx: StageToolContext): void;
}

export interface StageInteractionOptions {
  /** Primary drag on empty space in select tool for mouse/pen. Default: "marquee" (Pi: "pan"). */
  readonly emptyDrag?: "pan" | "marquee";
  /** Single-finger drag on empty space in select tool for touch. Default: "pan". */
  readonly touchEmptyDrag?: "pan" | "marquee";
  /** Mouse button codes that pan from any tool. Default: [1] (middle); web sets [1, 2] (middle + right). */
  readonly panButtons?: readonly number[];
  /** Temporary Space-hold pan when no item has focus. Default: true. */
  readonly spacePan?: boolean;
  /** Movement threshold in screen px before capture. Default: { pointer: 3, touch: 5 }. */
  readonly dragThreshold?: { readonly pointer?: number; readonly touch?: number };
}

export interface CameraTransitionOptions {
  /** Animation duration in ms (0 or omitted is instant, skipped under prefers-reduced-motion). */
  readonly duration?: number;
}

export interface FitViewOptions extends CameraTransitionOptions {
  /** Subset of item IDs to frame, defaulting to all visible items. */
  readonly ids?: readonly string[];
  /** Fractional padding (0 to 0.45) forwarded to placeCamera paddingRatio. */
  readonly padding?: number;
  /** Pixel margin forwarded to placeCamera marginPx when padding is omitted. */
  readonly marginPx?: number;
  readonly maxZoom?: number;
}

export interface StageHandle {
  getCamera(): Camera;
  getSize(): Size;
  setCamera(camera: Camera, options?: CameraTransitionOptions): void;
  fitView(options?: FitViewOptions): void;
  screenToCanvas(clientPoint: CanvasPoint): CanvasPoint;
  canvasToScreen(canvasPoint: CanvasPoint): CanvasPoint;
  /** Mount if culled, reveal, and focus an item tile, or focus viewport when null. */
  focusItem(id: string | null): void;
}

export interface StageSlotContext {
  readonly items: readonly StageItem[];
  readonly itemsById: ReadonlyMap<string, StageItem>;
  readonly absoluteRects: ReadonlyMap<string, Rect>;
  readonly camera: Camera;
  readonly size: Size;
  readonly selectedIds: readonly string[];
  readonly isInteracting: boolean;
}

export interface CanvasStageProps {
  readonly ref?: Ref<StageHandle>;
  readonly port: StagePort;
  readonly specs: ReadonlyMap<string, ItemSpec<any>>;
  readonly tools?: ReadonlyMap<string, StageToolHandler>;
  readonly interaction?: StageInteractionOptions;
  readonly background?: "dots" | "none";
  readonly tabStop?: string;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
  readonly onFocus?: FocusEventHandler<HTMLElement>;
  readonly underlay?: (ctx: StageSlotContext) => ReactNode;
  readonly edges?: (ctx: StageSlotContext) => ReactNode;
  readonly overlay?: (ctx: StageSlotContext) => ReactNode;
  readonly screenOverlay?: (ctx: StageSlotContext) => ReactNode;
  readonly emptyState?: ReactNode;
}

export function useStageItems(): Pick<StageSlotContext, "items" | "itemsById" | "absoluteRects">;
export function useStageCamera(): {
  readonly camera: Camera;
  readonly size: Size;
  canvasToScreen(point: CanvasPoint): CanvasPoint;
  screenToCanvas(point: CanvasPoint): CanvasPoint;
};
```

Mounting `<CanvasStage>` passes all host chrome outside the viewport or through
its typed slots:

```tsx
<CanvasStage
  ref={stageRef}
  port={port}
  specs={specs}
  tools={customTools}
  interaction={interaction}
  background="dots"
  tabStop={keyboard.tabStop}
  onKeyDown={keyboard.onKeyDown}
  onFocus={keyboard.onFocus}
  underlay={renderUnderlay}
  edges={renderEdges}
  overlay={renderStageOverlay}
  screenOverlay={renderScreenOverlay}
  emptyState={emptyState}
/>
```

### Opt-in keyboard hook

`<CanvasStage>` attaches no global or capture keyboard shortcuts by default,
handling only active-gesture `Escape` cancellation and Space-pan hold when
enabled. Hosts opt into canvas keyboard bindings with `useStageKeyboard`:

```ts
export interface StageKeyboardBindings {
  readonly focusNavigation?: boolean; // Home, End, PageUp, PageDown, roving tabStop
  readonly toggleSelection?: boolean; // Space on a focused item
  readonly nudgeAndResize?: boolean;  // Arrow keys for pan, move, and Alt+Arrow resize
  readonly activate?: boolean;        // Enter on a focused or single selected item
  readonly deleteSelection?: boolean; // Backspace and Delete
  readonly history?: boolean;         // Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z
  readonly escape?: boolean;          // Escape when idle (reset tool or clear selection)
}

export interface StageKeyboardOptions {
  readonly port: StagePort;
  readonly stage: RefObject<StageHandle | null>;
  readonly bindings: StageKeyboardBindings;
  readonly onDeleteSelection?: () => void;
  readonly onHistory?: (direction: "undo" | "redo") => void;
  readonly onEscapeIdle?: () => void;
  readonly onActivateItem?: (id: string) => void;
}

export function useStageKeyboard(options: StageKeyboardOptions): {
  readonly tabStop: string | undefined;
  readonly onKeyDown: KeyboardEventHandler<HTMLElement>;
  readonly onFocus: FocusEventHandler<HTMLElement>;
  focusItem(id: string): void;
};
```

- **Pi** enables all seven bindings, matching [useBoardKeyboard.ts](../../plugins/pi-roam-canvas/view/useBoardKeyboard.ts).
- **Web** keeps `useGlobalCombo` in [CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx)
  for undo/redo, select-all, Escape, tool shortcuts, decisions, grouping,
  `fitView`, and composers, and **adds** Delete and Backspace to
  `useGlobalCombo` (migrating React Flow's `deleteKeyCode` and `onDelete`
  handler, which cancels slot jobs, skips `storyboard-shot` items, and removes
  selected edges, so Delete keeps working after `Cmd/Ctrl+A` select-all, after
  paste, or after clicking a `SelectionBar` button in `screenOverlay` when focus
  is outside the stage viewport). Web enables
  `{ focusNavigation: true, toggleSelection: true, nudgeAndResize: true }` in
  `useStageKeyboard` (leaving `activate` disabled so `Enter` has one owner in
  `useGlobalCombo`), preventing duplicate undo, Delete, `Enter`, or Escape
  firing.

### Core item specs data, media, and i18n contract

`@nodetool-ai/canvas-stage/items` exports typed data shapes and a factory
`createCoreItemSpecs(options)` with zero hardcoded UI or accessibility strings:

```ts
export interface CoreNoteData  { readonly text: string; readonly color?: string }
export interface CoreTextData  { readonly text: string; readonly color?: string }
export interface CoreFrameData { readonly title: string; readonly color?: string }
export interface CoreImageData { readonly mediaId: string; readonly alt: string; readonly color?: string }
export interface CoreInkData {
  readonly points: readonly CanvasPoint[];
  /** "normalized" (0..1, Pi) or "local" (item-local px, web). Default: "normalized". */
  readonly coordinateSpace?: "normalized" | "local";
  readonly strokeWidth: number;
  readonly color?: string;
}
export interface CoreArrowData {
  readonly from: CanvasPoint;
  readonly to: CanvasPoint;
  readonly coordinateSpace?: "normalized" | "local";
  readonly strokeWidth: number;
  readonly color?: string;
}

export interface CoreItemSpecsOptions {
  /** Host-injected image renderer (Pi wraps readImage + retry, web wraps ResponsiveImage). */
  renderImage(ctx: ItemRenderContext<CoreImageData>, labels: StageLabels): ReactNode;
  readonly labels: StageLabels;
  readonly resize?: Partial<
    Record<"note" | "text" | "frame" | "image" | "ink" | "arrow", ItemResizeConfig | null>
  >;
}
```

Core specs set `canCull: (_item, s) => !s.selected && !s.focused && !s.editing && !s.isPreviewing && !s.isTabStop`,
`frame` sets `carriesContained: true`, and both `ink` and `arrow` provide
segment-distance `hitTest` against `absoluteRect`. Hosts use the specs directly,
wrap them (for example adding web's decision badge and inline editors), or
register additional host-only specs.

## Interaction rules

### Preview settlement lifecycle

1. **Active preview:** During drag, resize, or draw, the stage keeps ephemeral
   preview state locally (`phase: "active"`). Slots and `useStageItems()` read
   the preview-resolved geometry on every frame.
2. **Settling commit:** On pointer-up past the drag threshold, `phase` transitions
   to `"settling"` with a monotonic `gestureToken`, keeping the final preview
   visible while awaiting `CommitResult | Promise<CommitResult>`.
3. **Commit resolution:** When the commit settles (if still mounted and
   `settlingToken === gestureToken`):
   - `"applied"` clears the preview (synchronous returns clear immediately, and
     async resolves clear after the host write has updated `port.items`, avoiding
     snap-back flicker and matching [view.test.tsx](../../plugins/pi-roam-canvas/test/view.test.tsx)).
   - `"rejected"` or `"consumed"` clears the preview immediately so items return
     to `port.items` (covering Pi CAS conflict rollback, web drag-to-shot
     consumption, and unchanged shot reorders).
4. **Throw or rejection:** A `try / finally` clears the preview when
   `settlingToken === gestureToken` and forwards the error to
   `port.onCommitError?.(err)` so the stage never stays stuck in preview mode.
5. **Interrupted settling:** Starting a new gesture while settling invalidates
   `settlingToken` and clears the previous preview immediately (matching
   [useGestures.ts](../../plugins/pi-roam-canvas/view/useGestures.ts)).
6. **Unmount:** Mounted-ref guards suppress state updates after unmount.

### Hit-testing and target picking

- **Select hit-testing (DOM-first with geometric refinement and miss fallback):**
  1. Pass the portaled event guard and check `data-stage-interactive` for the
     `select` token. If the target opts out of `select`, let the target handle
     the click without resolving an item or firing empty-canvas intents.
  2. Resolve `const tileEl = event.target.closest<HTMLElement>("[data-stage-item-id]")`.
  3. **Above-tile slop scan:** Before accepting a matched `tileEl`, scan
     `hitTest`-bearing items painted **above** `tileEl` in reverse
     `sortPaintOrder` (so attached ink or arrows lying over an image tile still
     receive the 6px screen-space slop). If one matches, return it.
  4. **Own-tile refinement, HTML-child bypass, and miss fallback:** If `tileEl`
     matched and its spec defines `hitTest`, bypass that tile's own
     `spec.hitTest` and accept `tileEl` when `event.target` is a non-SVG HTML
     child inside `tileEl` (such as inline ink words inside an ink item in
     [CanvasNodes.tsx](../../web/src/components/creative_canvas/CanvasNodes.tsx)).
     Otherwise run `spec.hitTest(item, canvasPoint, absRect, zoom)` and accept
     `tileEl` if it returns `true`. If `tileEl` matched and its spec defines no
     `hitTest`, accept `tileEl`. If `tileEl` matched and its own `spec.hitTest`
     returned `false` (empty interior of a diagonal stroke), or if `tileEl` is
     `null` (near-miss over empty canvas), scan items painted below `tileEl` (or
     all items when `tileEl` is `null`) in reverse `sortPaintOrder` checking
     `spec.hitTest ? spec.hitTest(item, canvasPoint, absRect, zoom) : pointInRect(absRect, canvasPoint)`
     and return the first match.
  5. Core `ink` and core `arrow` both set `pointer-events: none` on their outer
     wrappers, `pointer-events: visibleStroke` on their `<path>`/`<line>`
     elements, and implement segment-distance
     `hitTest(item, point, absoluteRect, zoom)` converting `point` into
     `absoluteRect`-local coordinates with tolerance
     `Math.max(6 / zoom, strokeWidth / 2)` (`strokeWidth` is already in canvas
     units, while `6 / zoom` keeps a 6px screen-space minimum hit zone). Empty
     interior space of diagonal strokes and arrows is never clickable, and thick
     strokes stay clickable at high zoom.
- **Drawing target picking (`pickTarget`):** Kept separate from select
  hit-testing. For `arrow`, the stage calls
  `port.pickTarget?.({ point }, "arrow", resolvedItems, absoluteRects)` at the
  start and end points. For `ink`, the stage calls
  `port.pickTarget?.({ point: boundsCenter, bounds: strokeBounds }, "ink", resolvedItems, absoluteRects)`
  at commit using the stroke bounding-box center (matching `canvas-core`
  gestures). Web wires `hitTestCanvas` (updated in Phase 1 to accept
  `CanvasBox[]` and pre-computed `absoluteRects`), and Pi omits `pickTarget` for
  free ink and arrows.

### Event opt-outs, portaled guard, and deferred capture

- **`data-stage-interactive` tokens:** Space-separated subset of `"drag"`,
  `"select"`, `"wheel"`, and `"keys"` (empty `""` or `"all"` enables all four):
  - `drag`: opts out of stage pointerdown drag, pan, and marquee capture **while
    preserving click selection of the enclosing item**. This matches React
    Flow's `nodrag nopan` behavior around media and 3D views in
    [LinkedNodeView.tsx](../../web/src/components/creative_canvas/LinkedNodeView.tsx).
  - `select`: opts out of stage item selection and empty-canvas click intents on
    pointerdown (used on edge hit paths, label chips, action buttons, and
    `screenOverlay` controls). Native `button`, `input`, `textarea`, `select`,
    `a[href]`, and `[contenteditable="true"]` implicitly opt out of both `drag`
    and `select` (and text inputs and `contenteditable` also opt out of `keys`).
  - `wheel`: skips stage `event.preventDefault()` on wheel events when
    `!ctrlKey && !metaKey`, so scrollable areas in
    [CanvasNodes.tsx](../../web/src/components/creative_canvas/CanvasNodes.tsx),
    [LinkedNodeView.tsx](../../web/src/components/creative_canvas/LinkedNodeView.tsx),
    and [CanvasSelectionUi.tsx](../../web/src/components/creative_canvas/CanvasSelectionUi.tsx)
    scroll natively.
  - `keys`: skips stage keyboard handlers (`useStageKeyboard` and Space-pan).
- **Portaled event guard:** Every viewport React handler checks
  `event.target instanceof Node && viewportEl.contains(event.target)` first,
  ignoring synthetic React events bubbling from portaled dialogs such as
  `SceneClipDialog` in
  [StoryboardStripNode.tsx](../../web/src/components/creative_canvas/StoryboardStripNode.tsx),
  MUI `Menu`/`Dialog`, and Pi `SheetFrame`.
- **Deferred pointer capture and lost pointer-up guard:** In `select` pointing
  state, the stage does not call `setPointerCapture` on `pointerdown`. Capture
  starts only once movement exceeds `dragThreshold` (`3px` pointer, `5px`
  touch), or immediately for explicit drag gestures (`pan`, `ink`, `arrow`,
  resize handles, `panButtons` drags, or a second touch contact). Normal clicks
  and double-clicks reach their real DOM targets without retargeting. If a
  `pointermove` arrives with `event.buttons === 0` while in `pointing` (pointer
  released outside the window before capture), reset immediately to `idle`
  without emitting a click or commit.
- **Drawing tools over interactive items:** When the active tool is `ink` or
  `arrow`, primary `pointerdown` anywhere inside the viewport starts drawing and
  captures immediately, ignoring item-level `drag` and `select` opt-outs so
  strokes can cross over videos, cards, and card buttons (matching
  [CanvasInkLayer.tsx](../../web/src/components/creative_canvas/CanvasInkLayer.tsx)
  and Pi's draw mode, where host toolbars sit outside `<CanvasStage>`). Only
  portaled dialogs outside the viewport and `screenOverlay` controls carrying
  `data-stage-interactive="select"` stay outside drawing capture.

### Tool state machine and Pi/web parity

Explicit tool states replace ad-hoc gesture flags:

- `select`: `idle` -> `pointing` -> `dragging` | `resizing` | `marquee` | `panning`
- `pan`: `idle` -> `panning` (also reachable via any button in `panButtons`,
  Space-pan hold, or two-finger touch pinch from any tool. When `panButtons`
  includes `2`, the viewport calls `event.preventDefault()` unconditionally on
  `contextmenu` across the viewport, including over items, while exempting
  native editable text targets `input`, `textarea`, and
  `[contenteditable="true"]`. This intentionally expands React Flow's
  empty-pane-only suppression so right-button pan starts reliably over items as
  well on macOS and Linux, where `contextmenu` fires on `mousedown`)
- `ink`: `idle` -> `drawing` (ref-driven SVG path, commits `StrokeCommit` on
  pointer-up, respecting `limits.maxStrokePoints`)
- `arrow`: `idle` -> `drawing` (commits `ArrowCommit` on pointer-up)

Key behavioral rules shared across Pi and web:

- **Empty-space drag:** Controlled by `interaction.emptyDrag` (mouse/pen) and
  `interaction.touchEmptyDrag` (touch). Pi sets both to `"pan"`. Web sets
  `emptyDrag: "marquee"` and `touchEmptyDrag: "pan"`.
- **Space-pan vs focused card:** Space enters temporary pan hold only when
  `spacePan` is enabled, no `[data-stage-item-id]` element has DOM focus, and
  focus is not inside `data-stage-interactive~="keys"` or an editable/activatable
  control. When a card has focus, Space falls through to `useStageKeyboard` to
  toggle selection.
- **Read-only tap:** When `!port.editable`, a primary `pointerdown` on an item
  records `tapItemId`. Moving past the touch threshold (`5px`) or adding a
  second contact transitions to `panning` or `pinching` and clears `tapItemId`.
  Releasing within `5px` emits `onPointerIntent({ kind: "tap", itemId, ... })`
  (Pi opens `CardReader`).
- **Cancellation and second finger:** `pointercancel`, `lostpointercapture`,
  `Escape` during an active gesture, or a second touch contact
  (`contacts.size >= 2`) during `pointing`, `dragging`, `resizing`, `marquee`,
  or `drawing` aborts the active gesture without committing, clears previews and
  ref SVG paths, emits `onDragUpdate({ phase: "cancel", ... })` when dragging,
  and (for a second touch contact) transitions into `pinching` with 3+-contact
  rebase.
- **Camera animation interruption:** Any user wheel, pointer, or touch input
  cancels a running `setCamera` or `fitView` animation and emits
  `onCameraChange(cam, { source: "user", phase: "start" })`.
- **`autoHeight` measurement:** When `spec.autoHeight` is true, the item wrapper
  sets `width: item.width`, `height: "auto"`, and a fixed `minHeight` from the
  spec (`spec.minHeight ?? resolvedResize?.min?.height`, never `item.height`) so
  cards both grow and shrink when text is deleted or width widens. A shared
  `ResizeObserver` reads `el.offsetHeight` (unscaled canvas px inside the
  transformed layer) and calls `port.onMeasure?.(id, height)` when
  `Math.abs(height - item.height) > 0.5`.

## Decisions

- **D1. Keep `@nodetool-ai/canvas-stage` free of UI frameworks.** Its only
  runtime dependency is `@nodetool-ai/canvas-core` and its only peer dependency
  is non-optional `react`. Layer `FS` checks in
  [scripts/check-editor-boundaries.mjs](../../scripts/check-editor-boundaries.mjs)
  and post-install checks in
  [scripts/setup-pi-roam-canvas.mjs](../../scripts/setup-pi-roam-canvas.mjs)
  enforce this boundary for both web and Pi Roam.
- **D2. Render with CSS-transformed HTML DOM and per-item inline SVG.** Do not
  use full SVG (poor scaling and broken HTML embeds) and do not standardize on
  React Flow (port/edge overhead and awkward drawing/touch overrides).
- **D3. Keep live gesture previews local to the stage and commit atomically on
  completion.** Commit callbacks carry gesture-start base snapshots and return
  `CommitResult | Promise<CommitResult>`, while slots and `useStageItems()`
  receive preview-resolved geometry on every frame.
- **D4. Theme strictly via `--nt-canvas-*` CSS custom properties and plain
  prefixed CSS.** No CSS-in-JS runtime, no CSS Modules inside the stage package,
  and no hardcoded hex colors.
- **D5. Use an `ItemSpec` registry with typed resize, measurement, culling,
  containment, and host-injected media/labels.** Core items (`note`, `text`,
  `frame`, `image`, `ink`, `arrow`) ship through `createCoreItemSpecs` with
  typed data contracts and host-injected `renderImage` and `StageLabels`.
  NodeTool-only items (`storyboard-strip`, `storyboard-shot`, `linked`, `slot`,
  `take`, `svg`) remain in web.
- **D6. Keep document storage, undo history, and media resolution in host
  adapters.** Pi keeps flat versioned cards and board-local images, and web keeps
  `.canvas.json` (and can later migrate to `DocumentBackend` without changing
  the stage).
- **D7. Leave the workflow `NodeEditor` on React Flow.** This architecture
  covers Creative Canvas and Pi Roam Canvas only.
- **D8. Declare `@nodetool-ai/canvas-stage` as headless React layer `FS`.** Add
  `FS: ["F0"]` and `F3: ["F0", "F1", "F2", "FS"]` to `BROWSER_LAYERS` in
  [scripts/lib/editor-packages.mjs](../../scripts/lib/editor-packages.mjs),
  enforce a `react`-only external allowlist, `react`-only peer, and network guard
  in [scripts/check-editor-boundaries.mjs](../../scripts/check-editor-boundaries.mjs),
  exclude `FS` from `F4` installs in
  [scripts/editor-packed-consumer.mjs](../../scripts/editor-packed-consumer.mjs),
  and wire `packages/canvas-stage` into
  [scripts/test-affected.mjs](../../scripts/test-affected.mjs) and
  [.github/workflows/editor-packed.yml](../../.github/workflows/editor-packed.yml).
- **D9. Limit scope to shared stage and interaction code now, and defer board
  interchange.** NodeTool's `.canvas.json` graph and Pi's flat versioned cards
  have different semantics. Keep the six core `ItemSpec`s (`note`, `text`,
  `frame`, `image`, `ink`, `arrow`) aligned, and add a lossless-subset
  import/export mapper only when a concrete cross-app transfer workflow is
  requested.
- **D10. Proceed directly through Phases 1–3 with a Phase 2 web spike, and gate
  Phase 4 on an explicit item-model decision.** Handover F1 in
  [editor-packages-handover.md](editor-packages-handover.md) is already complete
  on the Pi branch, and Gates A/B in
  [creative-canvas-vision.md](creative-canvas-vision.md#the-first-proof) test
  agent sight and lesson transfer rather than stage contracts. Mark
  `@nodetool-ai/canvas-stage` `@experimental` during Phase 2 until both the Pi
  suite and the 5-item web spike pass, then proceed into Phase 3. Phases 1–2
  and the 5-item web spike
  ([canvasStageSpike.test.tsx](../../web/src/components/creative_canvas/__tests__/canvasStageSpike.test.tsx))
  are complete. **Phase 4 item-model decision:** all 11 existing web item types
  (`image`, `text`, `note`, `frame`, `ink`, `svg`, `slot`, `linked`,
  `storyboard-strip`, `storyboard-shot`, `take`) plus bound `relationship`
  edges (`annotation`, `derived_from`) remain in web's `ItemSpec` map for full
  parity.
- **D11. Render web's bound edges in the raised `edges` slot above items.** Pi
  uses free spatial arrows, not bound graph edges. Web renders `annotation` and
  `derived_from` relationships in the raised canvas-space `edges` slot above the
  item layer using `arrowGeometry` and `StageSlotContext.absoluteRects`, with
  SVG stroke hit paths carrying `data-stage-interactive="drag select"` and label
  chips carrying `data-stage-interactive="drag select keys"`. Promote bound
  edges into an optional `@nodetool-ai/canvas-stage/edges` subpath only when a
  second host needs them.

## Migration plan

### Phase 1. Consolidate pure math in `@nodetool-ai/canvas-core`

- Add the `"./camera"` export in `packages/canvas-core/package.json`
  (`nodetool-dev: "./src/camera.ts"`, `types: "./dist/camera.d.ts"`,
  `import`/`default: "./dist/camera.js"`) and re-export from `src/index.ts`.
- Move parameterized camera transforms from
  [plugins/pi-roam-canvas/board/geometry.ts](../../plugins/pi-roam-canvas/board/geometry.ts)
  into `@nodetool-ai/canvas-core/camera`:
  - Types `Camera`, `Size`, `ZoomLimits` (`{ minZoom, maxZoom, interactiveMinZoom? }`),
    and `FitCameraOptions` (`{ minZoom?, maxZoom?, marginPx?, paddingRatio? }`).
  - `scenePoint(camera, point)`, `screenPoint(camera, point)`,
    `zoomAt(camera, factor, cursor, limits)` (guarding non-finite and `<= 0`
    factors and honoring `interactiveMinZoom` without jumping an overview),
    `inViewport(camera, size, marginPx = 160)`, and
    `placeCamera(rects: readonly Rect[], size: Size, options?: FitCameraOptions)`
    accepting pre-resolved `Rect[]` so callers with `parentId` pass
    `absoluteRects(items)` while Pi passes cards directly.
- Add `CoordinateLimits`, `clampCoordinate`, `clampExtent`,
  `clampGroupDelta(origins, delta, limits)` (from
  [changes.ts](../../plugins/pi-roam-canvas/board/changes.ts)), indexed
  O(n) `absoluteRects(items)`, and `sortPaintOrder(items)` to
  `@nodetool-ai/canvas-core/layout`. Update `beginCanvasDrag` and
  `hitTestCanvas` in `@nodetool-ai/canvas-core/gestures` to accept
  `{ carriesContained? }` and pre-computed `absoluteRects`.
- Keep [plugins/pi-roam-canvas/board/limits.ts](../../plugins/pi-roam-canvas/board/limits.ts)
  in Pi (because [contract.ts](../../plugins/pi-roam-canvas/contract.ts) cannot
  import `@nodetool-ai/canvas-core`) and pass its constants and Pi zoom limits
  (`minZoom: 0.00001`, `interactiveMinZoom: 0.1`, `maxZoom: 5`) as arguments.
- Keep `/commands` and `/document` on separate subpaths so Pi never imports
  NodeTool-specific document reducers.
- Update [scripts/__tests__/pi-roam-canvas.test.mjs](../../scripts/__tests__/pi-roam-canvas.test.mjs)
  in Phase 1 to allow `canvas-core/camera` in `board/` and add `"camera"` to the
  checked `canvas-core` subpath list.
- Preserve all completed handover F1 invariants (shared limits, group clamping,
  extreme bounds, and portaled sheet swatches).
- **Exit criteria:** Pure unit tests cover extreme zoom, non-finite inputs,
  group clamping, indexed `absoluteRects`, `sortPaintOrder`, `carriesContained`,
  and viewport culling. Existing web tests and the full Pi unit and Chromium
  suite (including extreme-value and portaled-swatch checks) pass.

### Phase 2. Extract `@nodetool-ai/canvas-stage` (`@experimental`) and run the web spike

- Register `packages/canvas-stage` in root [package.json](../../package.json)
  `workspaces`, [tsconfig.build.json](../../tsconfig.build.json), and
  [web/package.json](../../web/package.json) (the boundary audit scans listed
  workspaces only). Implement layer `FS` enforcement across
  [scripts/lib/editor-packages.mjs](../../scripts/lib/editor-packages.mjs),
  [scripts/check-editor-boundaries.mjs](../../scripts/check-editor-boundaries.mjs),
  [scripts/editor-packed-consumer.mjs](../../scripts/editor-packed-consumer.mjs),
  [scripts/__tests__/check-editor-boundaries.test.mjs](../../scripts/__tests__/check-editor-boundaries.test.mjs),
  [scripts/test-affected.mjs](../../scripts/test-affected.mjs),
  [scripts/__tests__/test-affected.test.mjs](../../scripts/__tests__/test-affected.test.mjs),
  [.github/workflows/editor-packed.yml](../../.github/workflows/editor-packed.yml),
  [web/jest.config.ts](../../web/jest.config.ts), and
  [docs/editor-packages-design.md](../editor-packages-design.md).
- Create `packages/canvas-stage` (marked `@experimental` until the web spike
  passes) from Pi's viewport, gesture, keyboard, and culling code
  ([useViewport.ts](../../plugins/pi-roam-canvas/view/useViewport.ts),
  [useGestures.ts](../../plugins/pi-roam-canvas/view/useGestures.ts),
  [useBoardKeyboard.ts](../../plugins/pi-roam-canvas/view/useBoardKeyboard.ts),
  [CardLayer.tsx](../../plugins/pi-roam-canvas/view/CardLayer.tsx)), shipping
  the vertical slice needed by Pi and the 5-item web spike:
  - Plain prefixed `src/stage.css`, `scripts/copy-assets.mjs`,
    `"sideEffects": ["**/*.css"]`, and `"."`, `"./items"`, `"./styles.css"`
    exports.
  - `StagePort` with base snapshots, `CommitResult` settlement lifecycle,
    `onDragUpdate`, `onMeasure` (without `item.height` floor so cards shrink),
    `onPointerIntent`, `onDrop`/`onPaste`, `onCameraChange` metadata,
    `useStageItems`, `useStageCamera`, opt-in `useStageKeyboard`,
    `data-stage-interactive` (`drag`, `select`, `wheel`, `keys`), portaled event
    guard, deferred pointer capture with `buttons === 0` reset, non-cullable
    roving `tabStop`, `parentId` parent-local layout with `carriesContained`,
    single- and 8-handle resize, `edges` and `screenOverlay` slots, and
    `createCoreItemSpecs` (including segment-distance `hitTest` for `ink` and
    `arrow`).
- Refactor [plugins/pi-roam-canvas/view/Board.tsx](../../plugins/pi-roam-canvas/view/Board.tsx)
  to mount `<CanvasStage>` with Pi's Elanor `Toolbar`, `ZoomBar`, `CardEditor`,
  `CardReader`, and plugin-owned [board.module.css](../../plugins/pi-roam-canvas/view/board.module.css).
- Update [scripts/setup-pi-roam-canvas.mjs](../../scripts/setup-pi-roam-canvas.mjs),
  [scripts/__tests__/setup-pi-roam-canvas.test.mjs](../../scripts/__tests__/setup-pi-roam-canvas.test.mjs),
  [plugins/pi-roam-canvas/test/stage.ts](../../plugins/pi-roam-canvas/test/stage.ts),
  and [scripts/__tests__/pi-roam-canvas.test.mjs](../../scripts/__tests__/pi-roam-canvas.test.mjs)
  for offline two-tarball staging (`--legacy-peer-deps`, no `react` in staged
  `node_modules`, `view/` importing `canvas-stage` only).
- **Web spike before freezing the API:** Mount `<CanvasStage>` in a lightweight
  web test page with five representative web items exercising every
  web-only contract:
  1. `image`: aspect-locked 8-handle resize, `ResponsiveImage`, and drag-to-shot
     `onDragUpdate` plus `"consumed"` commit rollback.
  2. `note`: `autoHeight: true`, `onMeasure` without an undo step (both grow and
     shrink), pinned `parentId` on the image, and inline `<textarea>` with
     `data-stage-interactive="drag select wheel keys"`.
  3. `frame`: `carriesContained: true` and `z: 0`, dragging the contained image
     and its pinned note together.
  4. `storyboard-strip` with 2 child `storyboard-shot` items: parent-local
     `parentId` layout, `canCull: () => false`, `data-stage-interactive="drag select"`
     buttons, and a portaled dialog proving the portaled event guard.
  5. Raised annotation arrow in the `edges` slot (following live preview via
     `StageSlotContext.absoluteRects`, selectable via `data-stage-interactive="drag select"`
     hit path without triggering empty-canvas click, double-click label edit)
     plus an unscaled `screenOverlay` action bar.
- **Exit criteria:** `check-editor-boundaries` negative and positive `FS`
  fixtures pass. Stage unit tests verify an off-screen roving `tabStop` stays
  mounted and focusable. Pi unit tests, page tests, Chromium desktop + touch
  tests (including [server.browser.test.ts](../../plugins/pi-roam-canvas/test/server.browser.test.ts)
  asserting computed styles from bundled `stage.css`), offline archive install
  into a disposable Pi profile with zero `react` in `node_modules`, and the
  5-item web spike all pass. Remove `@experimental` only after the spike passes.

### Phase 3. Complete web stage capabilities

- Add the remaining web-scale capabilities and edge-case polish on top of the
  Phase 2 vertical slice: marquee box selection, ref-driven 120Hz pen/arrow
  preview (with `pointerType`, `canvasToScreen`, and `pickTarget`), eased camera
  animations (`duration`, `prefers-reduced-motion`, user interruption),
  `underlay` and `overlay` slot polish, and complete `StageHandle` (`fitView`
  with `ids`/`padding`, `setCamera`, `getCamera`, `getSize`, `screenToCanvas`,
  `canvasToScreen`, `focusItem` un-cull and reveal).
- Verify `StageHandle`, `useStageCamera()`, `StageSlotContext.absoluteRects`,
  and `useStageItems()` cover every current `@xyflow/react` hook and provider
  caller in web:
  [CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx),
  [CreativeCanvasPage.tsx](../../web/src/components/creative_canvas/CreativeCanvasPage.tsx)
  (`ReactFlowProvider`),
  [CanvasEdges.tsx](../../web/src/components/creative_canvas/CanvasEdges.tsx)
  (`useInternalNode`),
  [AgentPresenceLayer.tsx](../../web/src/components/creative_canvas/AgentPresenceLayer.tsx),
  [CanvasAgentOverlay.tsx](../../web/src/components/creative_canvas/CanvasAgentOverlay.tsx),
  [CanvasInkLayer.tsx](../../web/src/components/creative_canvas/CanvasInkLayer.tsx),
  [CanvasTagLayer.tsx](../../web/src/components/creative_canvas/CanvasTagLayer.tsx),
  [CanvasSelectionUi.tsx](../../web/src/components/creative_canvas/CanvasSelectionUi.tsx),
  [CanvasToolbar.tsx](../../web/src/components/creative_canvas/CanvasToolbar.tsx),
  and [useShowTakes.ts](../../web/src/components/creative_canvas/useShowTakes.ts)
  ([canvasCapture.ts](../../web/src/components/creative_canvas/canvasCapture.ts)
  already reads store state directly without React Flow).
- **Exit criteria:** Stage browser tests verify nested frames, parent-local
  coordinates, marquee selection, 120Hz stroke preview, multi-handle resize,
  stroke-only ink and arrow hit-testing (including thick strokes at high zoom
  and 6px near-miss slop over empty canvas and underlying items), right-button
  pan starting on both empty canvas and items with unconditional viewport
  `contextmenu` suppression (preserving native context menus in text inputs),
  off-screen `tabStop` focus, pinch-zoom with 2nd-finger cancellation, and
  keyboard focus with zero duplicate shortcut firing.

### Phase 4. Port web Creative Canvas off React Flow

- **Prerequisites before porting:**
  1. Record the explicit item-model decision under D10. Decided: keep all 11
     existing web item types (`image`, `text`, `note`, `frame`, `ink`, `svg`,
     `slot`, `linked`, `storyboard-strip`, `storyboard-shot`, `take`) plus
     bound `relationship` edges (`annotation`, `derived_from`) in web's
     `ItemSpec` map for full parity. Phases 1–2 and the 5-item web spike are
     complete.
  2. Move `StoryboardStripNode`'s `syncStoryboardShots` effect out of
     [StoryboardStripNode.tsx](../../web/src/components/creative_canvas/StoryboardStripNode.tsx)
     into `CanvasLinkedStoryboards` in
     [CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx)
     so strip sync stays mounted outside the item layer.
  3. Write a **Playwright browser parity suite** against the current React Flow
     canvas before changing the renderer, covering nine end-to-end flows:
     1. Drag-to-shot highlight, `"consumed"` drop commit, and image snap-back.
     2. Storyboard shot reorder within and across lanes plus unchanged-slot
        snap-back.
     3. Nested wheel scrolling inside `LinkedNodeView` and `Note` textareas,
        clicking a `LinkedNodeView` video card to select it without starting a
        drag, and portaled `SceneClipDialog` event isolation.
     4. Inline text and note editing with `autoHeight` growth and shrinking
        (deleting text or widening the card, with no dropped keystrokes or focus
        loss) plus live arrow and tag repositioning.
     5. Pen stroke on a `TakeNode` (`canvasToScreen` + `pointerType`) and
        attached ink stroke (stroke-only hit-testing including thick strokes at
        `zoom: 2`, empty interior non-hit, and clickable inline ink words).
     6. Raised edges above frames and items, clicking an edge hit path to select
        it without triggering an empty-canvas click or drag, clicking empty
        canvas to clear edge selection, double-click label editing, and Delete
        removal.
     7. Screen-to-capture pixel alignment (`canvasCapture.ts` vs rendered DOM
        and `CanvasTagLayer`) across zoom levels `0.5`, `1`, and `2`.
     8. Single undo step per gesture, pressing `Space` on a focused unselected
        item toggles its selection, pressing `Enter` on a focused unselected
        item selects it and opens the composer for that item, Delete working
        after `Cmd/Ctrl+A` select-all, after paste, and after clicking a
        `SelectionBar` button in `screenOverlay`, and zero duplicate
        `Cmd/Ctrl+Z`, `Delete`, `Enter`, or `Escape` firing.
     9. Right-button pan (`panButtons: [1, 2]`) starting on empty canvas with
        `contextmenu` suppressed while native context menus stay available
        inside text inputs (over-item right-button pan on `<CanvasStage>` is
        covered in Phase 3 stage browser tests).
- **Port behind a feature flag, then remove React Flow:**
  - Register all 11 NodeTool `ItemSpec`s in `web/src/components/creative_canvas/`
    (`image`, `svg`, `text`, `note`, `frame`, `ink`, `slot`, `linked`,
    `storyboard-strip`, `storyboard-shot`, `take`) per D10.
  - Render `derived_from` and annotation relationships in the raised `edges`
    slot using `arrowGeometry` and `StageSlotContext.absoluteRects` (eliminating
    `HiddenHandles` and `BaseEdge`).
  - Mount `CanvasTagLayer` and canvas-space `AgentPresenceLayer` markers in
    `overlay`, mount `SelectionBar`, `AnchoredComposer`, and the off-screen
    agent chip in `screenOverlay`, configure `interaction` with
    `panButtons: [1, 2]`, wire `useStageKeyboard` with
    `{ focusNavigation: true, toggleSelection: true, nudgeAndResize: true }`
    (adding Delete/Backspace to `useGlobalCombo` to preserve React Flow's
    `onDelete` behavior: canceling slot jobs, skipping `storyboard-shot` items,
    and removing selected edges), and map `--nt-canvas-*` tokens from the MUI
    theme.
  - Update `activeWidgetOwnsFocus` in
    [KeyPressedStore.ts](../../web/src/stores/KeyPressedStore.ts) and
    `matchesInteractiveControl` in
    [CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx)
    to exempt `[data-stage-item-id]` elements (replacing the `react-flow__node`
    check once React Flow is removed), and update `handleOpenComposerShortcut`
    in [CreativeCanvas.tsx](../../web/src/components/creative_canvas/CreativeCanvas.tsx)
    to select the focused `[data-stage-item-id]` item before calling
    `openComposer()` (keeping `activate` disabled in `useStageKeyboard` so
    `Enter` has one owner).
  - Run the identical Playwright parity suite against both renderers behind the
    flag, then remove the flag and all `@xyflow/react` imports from
    `web/src/components/creative_canvas/`.
  - Migrate the nine unit test files that mock `@xyflow/react`
    (`canvasInteractions.test.tsx`, `CreativeCanvasPage.test.tsx`,
    `dragToShot.test.tsx`, `imageUploads.test.tsx`, `LinkedNodeView.test.tsx`,
    `placeInShot.test.ts`, `recoverableCompletions.test.tsx`,
    `SvgNodeView.test.tsx`, `TakeNode.test.tsx`).
- **Exit criteria:** The Playwright browser parity suite passes identically on
  `<CanvasStage>`, and every test file in
  `web/src/components/creative_canvas/__tests__/` passes after mock migration,
  explicitly including `CreativeCanvasPage.test.tsx`,
  `canvasInteractions.test.tsx`, `dragToShot.test.tsx`, `TakeNode.test.tsx`,
  `SvgNodeView.test.tsx`, `imageUploads.test.tsx`,
  `recoverableCompletions.test.tsx`, `LinkedNodeView.test.tsx`,
  `placeInShot.test.ts`, `agentPresence.test.ts`, `agentView.test.ts`, and
  `performance.test.ts`.

### Phase 5. Optional F3 `@nodetool-ai/canvas-editor` (deferred)

- Extract a full NodeTool editor package only once Creative Canvas moves from
  prototype `.canvas.json` persistence to a `DocumentBackend` live kind or a
  second NodeTool host needs the full linked-document canvas UI.

## Risks

- **R1. Pointer, wheel, and keyboard regressions in web's rich cards.** Inline
  text editors, nested scroll areas, portaled dialogs, storyboard strip
  controls, and drag-to-shot targets rely on React Flow's `nodrag`/`nopan`/`nowheel`
  behavior and `useGlobalCombo`. Mitigation: land
  `data-stage-interactive="drag select wheel keys"`, the portaled event guard,
  deferred pointer capture, and opt-in `useStageKeyboard` in Phase 2, validate
  them in the 5-item web spike, and gate Phase 4 on the dual-renderer Playwright
  parity suite.
- **R2. Pi offline archive bloat, React leakage, or unstyled dependency CSS.**
  Packing a second workspace tarball could pull `react` into `node_modules`,
  fail offline resolution, or drop stage styles if CSS Modules were used in a
  dependency. Mitigation: enforce layer `FS` (`react`-only peer and external
  allowlist), pass `--legacy-peer-deps` with both root tarballs in
  [scripts/setup-pi-roam-canvas.mjs](../../scripts/setup-pi-roam-canvas.mjs),
  assert zero `react` and zero nested `node_modules` in
  [scripts/__tests__/setup-pi-roam-canvas.test.mjs](../../scripts/__tests__/setup-pi-roam-canvas.test.mjs),
  ship plain prefixed `stage.css` with `"sideEffects": ["**/*.css"]`, and assert
  computed stage styles in Chromium via
  [server.browser.test.ts](../../plugins/pi-roam-canvas/test/server.browser.test.ts).
- **R3. Coordinate and layer drift between screen view and agent capture.**
  [canvasCapture.ts](../../web/src/components/creative_canvas/canvasCapture.ts)
  and [CanvasTagLayer.tsx](../../web/src/components/creative_canvas/CanvasTagLayer.tsx)
  must match rendered pixel coordinates and edge layering exactly. Mitigation:
  share `canvas-core/camera`, indexed `absoluteRects`, and `sortPaintOrder`
  between `<CanvasStage>` and `canvasCapture.ts`, render arrows in the raised
  `edges` slot above items, and assert pixel alignment at `0.5`, `1`, and `2`
  zoom in the Phase 4 parity suite.
- **R4. High-density board performance.** DOM selection outlines and large ink
  counts can drop frames near 1,000 items. Mitigation: keep opt-in off-screen
  culling active for idle items, use O(n) `absoluteRects`, keep stroke drawing
  ref-driven, and add a batched `<canvas>` indicator layer only if a 1,000-item
  benchmark exceeds 16ms per frame.
- **R5. Missing CSS variables in portaled host dialogs.** Dialogs portaled
  outside `.nt-stage-root` lose `--nt-canvas-*` tokens defined only on the stage
  wrapper. Mitigation: map `--nt-canvas-*` on both the stage wrapper and
  portaled dialog classes (such as Pi's `.composer` in
  [board.module.css](../../plugins/pi-roam-canvas/view/board.module.css)) and
  keep Chromium assertions for portaled swatches and borders in both hosts.
- **R6. Premature schema unification.** Merging `.canvas.json` and Pi's `Card`
  schema during stage extraction would block both apps. Mitigation: under D9,
  keep storage adapters separate, and add a narrow interchange mapper later only
  if importing or exporting the six shared item types between NodeTool and Pi is
  requested.
