# Headless UI and Editor Package Decoupling Architecture

Status: canonical specification (revised after Opus `#88`, Astra `#101`, and
Opus closure sign-off `#105` `B1`–`B4` / `N1`–`N3`). Builds on
[editor packages design](../editor-packages-design.md),
[shared headless canvas stage design](shared-canvas-stage-design.md), and
[Design System](../DESIGN.md).

## Problem

NodeTool's eight editors and shared kit live in workspace packages
(`packages/ui`, `packages/editor-kit`, `packages/*-editor`, `packages/canvas-stage`),
and `web/editor-boundary-baseline.json` sits at `{}` with `DECOUPLE-1` already
landed on `feat/editor-packages` (legacy compatibility shims removed, timeline
CSS relocated, `BatchedColorInput` decoupled, `attachLiveDocument` deduplicated,
and `@webgpu/types`, `three`/`meshoptimizer`, and Monaco manifest leaks fixed).
Four structural couplings still block standalone installation, visual
portability, and framework independence:

1. **MUI and Emotion coupling inside `F2` and `F3`, both direct and indirect.**
   Although `design-tokens/no-raw-mui` eliminated raw MUI component imports in
   `F2` and `F3`, those nine packages still carry direct `@mui/*`,
   `@mui/icons-material/*`, and `@emotion/react` imports, Emotion
   `@jsxImportSource` pragmas, a package-wide `jsxImportSource: "@emotion/react"`
   setting in [packages/timeline-editor/tsconfig.json](../../packages/timeline-editor/tsconfig.json),
   dynamic and static `sx` props, `.Mui*` DOM class selectors, MUI-shaped slot
   props (`slotProps.*.sx`, `anchorOrigin`, `inputProps`, `*Sx`), and 12 raw
   MUI passthroughs imported through `@nodetool-ai/ui`.
2. **Workspace-only wildcards and cross-host coupling in `web/`.**
   `@nodetool-ai/timeline-editor` still exposes 4 `nodetool-dev` wildcard
   aliases consumed across production code, test helpers, `web/src` tests/mocks,
   and `web/tests` benchmarks. Sibling `web/src/editor_host/*` adapters still
   cross-import both statically and lazily, and `web/src/components/creative_canvas/`
   reaches directly into `editor_host/{storyboard,sketch,timeline}/`.
3. **Reusable UI trapped inside `web/src/editor_host/`.** Roughly half of the
   reusable editor UI and pure parsers for timeline, storyboard, document,
   script, sketch, and jsScript still sit inside `web/src/editor_host/`, carrying
   their own MUI, Emotion, and web-adapter media dependencies.
4. **MUI and Emotion baked into `@nodetool-ai/ui` internals and public `.d.ts` files.**
   `packages/ui` wraps MUI and Emotion across its own source and emitted
   declaration files, while `web/src/components/` passes thousands of `sx` props
   and icon imports through the shared barrel. Without an explicit `web/`
   compatibility boundary (`@nodetool-ai/ui-mui-compat`), `@nodetool-ai/ui`
   cannot drop MUI without breaking the web app.

This specification defines the target 4-tier architecture, the audited coupling
surfaces (measured live by `node scripts/audit-editor-decoupling.mjs --json`),
four AST migration scripts, strict rename-aware lint and CI enforcement, and an
ordered wave plan where tokens, CSS cascade layers, overlays, and visual
baselines land before any style or host-extraction wave begins.

---

## 1. Target 4-Layer Editor and UI Architecture

The architecture groups the repository's existing `nodetool.layer` tags
(`F0`, `FS`, `F1`, `F2`, `F3`, `F4`, `F5`) into four tiers. Every workspace
package declares `"nodetool": { "layer": "<tag>" }` in `package.json`, and
boundary/ESLint globs derive package membership strictly from that metadata
rather than hardcoded directory lists or `-editor` name regexes.

```mermaid
flowchart TB
  subgraph T1["Tier 1 — Core and Headless Stages (F0, FS)"]
    F0["F0: protocol, document-client, document-cores-wasm,\ncanvas-core, timeline-core, timeline, storyboard, image-editor, model3d"]
    FS["FS: @nodetool-ai/canvas-stage\nReact-only peer, plain .nt-stage-* CSS, --nt-canvas-* tokens"]
  end

  subgraph T2["Tier 2 — Sole UI Facade (F1)"]
    F1["F1: @nodetool-ai/ui\nBase UI (@base-ui/react) + layered .nt-* CSS + Material SVG icons\n(legacy MUI/Emotion isolated in @nodetool-ai/ui/legacy and ui-mui-compat)"]
  end

  subgraph T3["Tier 3 — Editor Kit and Editor Packages (F2, F3)"]
    F2["F2: @nodetool-ai/editor-kit\nHost context, live sessions, dock, locale, media hooks"]
    F3["F3: jsscript, script, storyboard, document, model3d, audio, sketch, timeline\nZero MUI, Emotion, @base-ui/react, or third-party icon imports"]
  end

  subgraph T4["Tier 4 — Host Adapters and Apps (F4, F5)"]
    F4["F4: editor-host-memory, editor-host-server\nFramework-free runtime adapters (F0 deps only)"]
    F5["F5: web/src/editor_host/*, ui-mui-compat, electron, marketing iframe, headless render, Pi Roam\nThin app adapters: tRPC, auth, AI jobs, agent bridges, tabs"]
  end

  FS --> F0
  F1 --> F0
  F2 --> F0
  F2 --> F1
  F3 --> F0
  F3 --> F1
  F3 --> F2
  F3 --> FS
  F4 --> F0
  F5 --> F0
  F5 --> FS
  F5 --> F1
  F5 --> F2
  F5 --> F3
  F5 --> F4
```

### Tier 1: Pure Core (`F0`) and Headless React Stages (`FS`)

- **`F0` packages** (`protocol`, `document-client`, `document-cores-wasm`,
  `canvas-core`, `timeline-core`, `timeline`, `storyboard`, `image-editor`,
  `model3d`, `gpu`, `presets`, `app-runtime`) own pure TypeScript geometry,
  codecs, WASM bridges, and host port interfaces. They never import React,
  Zustand, DOM-on-load globals, MUI, Emotion, or UI libraries.
- **`FS` packages** (`@nodetool-ai/canvas-stage`) declare only `react` in
  `peerDependencies` and import only `F0` workspaces plus `react` and
  `react/jsx-runtime`. They ship plain prefixed CSS (`.nt-stage-*`) driven by
  `--nt-canvas-*` custom properties (never CSS Modules, which Pi's Chord
  bundler strips inside `node_modules`). Zustand stores, toolbars, and UI-kit
  controls such as `CreativeCanvasStore` and `CanvasToolbar` never belong in
  `F0` or `FS`. They live in `F3` or `F5`.
- **Token alignment without coupling (`FS` vs `F1`).** `FS` stays completely
  independent of `F1` so Pi Roam never pulls `@nodetool-ai/ui`. To eliminate
  hand-written partial mappings (like `CreativeCanvas.tsx` omitting
  `font-family`, `space-*`, and `handle-size`), `F1` ships an opt-in
  `.nt-canvas-theme` class in `@nodetool-ai/ui/styles.css` that maps `--nt-*`
  tokens onto every `--nt-canvas-*` custom property (including note and text
  font sizes exposed as `--nt-canvas-note-font-size` and
  `--nt-canvas-text-font-size`). Package CSS lint reserves `--nt-canvas-*` and
  `.nt-stage-*` exclusively for `FS`.

### Tier 2: `@nodetool-ai/ui` (`F1`) — Sole UI Facade and Internal Migration

`@nodetool-ai/ui` is the sole package permitted to import UI behavior
primitives (`@base-ui/react`), positioning engines, styling runtimes, or icon
sets for `F2` and `F3`. No `F2` or `F3` package may import `@base-ui/react`,
`lucide-react`, `@radix-ui/*`, `@floating-ui/*`, `@mui/*`, or `@emotion/*`.

#### Public Entry Points and Strict Declaration Hygiene

| Export path | Responsibility | MUI/Emotion in emitted `.d.ts` |
| --- | --- | --- |
| `@nodetool-ai/ui` | Framework-free semantic primitives, `EditorThemeScope`, `PortalContainerProvider`, `OverlayStackProvider`, `useColorScheme`, `useBreakpointDown`, `useDrawPalette` | Forbidden after Wave 7 (ratcheted down from Wave 2) |
| `@nodetool-ai/ui/icons` | Material Outlined inline SVG icons via `createIcon` (`.nt-icon`, `1em` sizing, `size`/`tone`/`className`/`aria-label`, zero `sx`) plus role aliases (`DeleteIcon`, `CloseIcon`, `AddIcon`, `CloseButton` icons) and `type IconComponent` | Forbidden |
| `@nodetool-ai/ui/tokens` | `SPACING`, `GAP`, `PADDING`, `MARGIN`, `TYPOGRAPHY`, `EYEBROW`, `FONT_WEIGHT`, `BORDER_RADIUS`, `CONTROL`, `ICON_SIZE`, `MOTION`, `Z_INDEX`, `BREAKPOINTS`, `withAlpha`, `useDrawPalette` | Forbidden |
| `@nodetool-ai/ui/layers.css` | First-loaded single cascade layer declaration (`@layer reset, vendor, app, mui, nt.tokens, nt.stage, nt.components, nt.editors, nt.overrides;`) | N/A |
| `@nodetool-ai/ui/styles.css` | Generated `@layer nt.tokens` (`--nt-*` variables), `@layer nt.components` (`.nt-*` primitive rules), and opt-in `.nt-canvas-theme` bridge | N/A |
| `@nodetool-ai/ui/editor` | Editor-density controls (`NodeTextField`, `NodeSwitch`, `NodeSelect`, `EditorMenu`, `EditorButton`) | Forbidden after Wave 7 |
| `@nodetool-ai/ui/themes` | Theme builders (`tokenSource.ts`, `createNodetoolTheme`, `TEXT_SIZE_SCALES`, contrast presets) | Isolated to `createNodetoolTheme` until Wave 7 |
| `@nodetool-ai/ui/media` | Media display controls (`ResponsiveImage`, `VideoPlayer`, `AudioPlayback`, `HoverVideoPreview`) taking `ResolvedMediaUrl` | Forbidden after Wave 7 |
| `@nodetool-ai/ui/fonts` | Opt-in `@fontsource/inter` and `@fontsource/jetbrains-mono` loaders | N/A |
| `@nodetool-ai/ui/legacy` | `@deprecated` transitional barrel holding `useTheme`, `Theme`, `SxProps` during Waves 2–5 only. Never exported from root `@nodetool-ai/ui` | Permitted only here, ratcheted to 0 consumers by end of Wave 5 and deleted in Wave 7 |

Declaration hygiene gate: a build test asserts that no file under
`packages/ui/dist/**/*.d.ts` outside `legacy` (and `themes` while MUI
coexists) imports `@mui/*` or `@emotion/*`, reaching zero across the entire
package at Wave 7. `SystemCssProperties` is not exported anywhere (its single
call site in `sketch-editor` is fixed directly). The four standalone editor
fallback wrappers (`JsScriptEditor.tsx`, `ScriptEditor.tsx`,
`StoryboardEditor.tsx`, `TimelineEditor.tsx`) switch from `ThemeProvider` to a
framework-neutral `EditorThemeScope` component taking no `theme` prop.

#### Single Token Source and Coexistence Aliasing

Today tokens are split across three files: `ThemeNodetool.tsx` (`--palette-*`,
`--fontSize*`, `--rounded-*` emitted only by `MuiCssBaseline`),
`web/src/styles/vars.css` (`--spacing-*`, `--motion-*`, `--shadow-*`), and
`packages/ui/src/ui_primitives/tokens.ts`. Wave 0.5 consolidates all of them
into one pure TypeScript module, `packages/ui/src/themes/tokenSource.ts`:

- Owns dark, light, dark-soft, and light-soft palettes, `TEXT_SIZE_SCALES`
  (`small`, `default`, `large`, `larger` — matching
  [packages/ui/src/themes/textSizes.ts](../../packages/ui/src/themes/textSizes.ts)),
  `SPACING`, `BORDER_RADIUS`, `CONTROL`, `SHADOW`, `MOTION`, `BREAKPOINTS`,
  `--nt-focus-ring`, and `Z_INDEX`.
- Generates both `web/src/styles/vars.css` and
  `packages/ui/src/styles/tokens.css` via a checked codegen script.
- Separates token emission from global element resets. Disabling resets
  (`injectGlobalBaseline={false}`) suppresses only bare element normalization
  and never drops `--rounded-*`, `--spacing-*`, `--shadow-*`, or `--nt-*`.
- **Single scheme selector during coexistence.** Because
  [ThemeRoot.tsx](../../packages/ui/src/ui_primitives/ThemeRoot.tsx) and
  `InitColorSchemeScript` write only `.dark` and `.light` classes on first
  paint, `@layer nt.tokens` keys scheme rules on `.dark` and `.light` during
  coexistence (never splitting state between `.dark` and `data-nt-scheme` on
  first paint). During coexistence, `--nt-*` variables alias MUI's live custom
  properties (for example `--nt-color-divider: var(--palette-divider)`) so
  migrated and unmigrated primitives cannot drift across scheme, soft-contrast,
  or text-size changes. Nested theme scopes inherit parent tokens unless a host
  explicitly sets a scheme class. Wave 7 reverses the direction so `--nt-*`
  values become primary and introduces `data-nt-scheme` / `data-nt-contrast` /
  `data-nt-text-size` (`small | default | large | larger`).

#### Explicit CSS Cascade Layer Order

Unlayered normal rules always beat `@layer` rules regardless of class prefix.
Moving only bare resets leaves third-party vendor stylesheets (React Flow,
Puck, Tabulator, Prism, markdown CSS) and `web/src/styles/` class rules
unlayered, which would outrank `@layer mui` Emotion `sx`/`css` overrides (for
example `OutputNode.tsx` and `PreviewNode.tsx` overriding
`.react-flow__node .node-body { padding: 0 }` in `nodes.base.css`) and invert
layered vs unlayered `!important` rules. Wave 0.5 establishes one global
cascade layer order in `@nodetool-ai/ui/layers.css`, imported first by every
host entry point:

```css
@layer reset, vendor, app, mui, nt.tokens, nt.stage, nt.components, nt.editors, nt.overrides;
```

Seven rules keep precedence invariant across every wave:

1. `ThemeRoot` mounts MUI 7's `<StyledEngineProvider enableCssLayer>` so
   cached Emotion and MUI styles (including `css` props on the shared cache)
   emit into `@layer mui`, and `web/.storybook/preview.tsx` mounts `ThemeRoot`
   (instead of raw `ThemeProvider`) so Storybook exercises the same cascade.
2. Bare element resets (`a`, `hr`, `kbd`, scrollbar defaults) in
   `web/src/styles/index.css` and `base.css` move into `@layer reset`.
3. Third-party vendor stylesheets (React Flow, Puck, Tabulator, Prism,
   markdown CSS) import into `@layer vendor`, and `web/src/styles/` class rules
   wrap in `@layer app` (both ordered before `@layer mui`). Before enabling
   `enableCssLayer`, audit any `web/src/styles/` rules that intentionally beat
   Emotion (moving them to `@layer nt.overrides`) and resolve `!important`
   conflicts where layered `!important` reverses against unlayered `!important`.
4. `packages/canvas-stage/src/stage.css` stays **unlayered at source** (and
   `FS` is exempt from `@layer` membership lint) so Pi Roam and standalone
   hosts never get nested `nt.stage.nt.stage` double-layering. Web replaces the
   JS CSS import in `web/src/components/creative_canvas/CreativeCanvas.tsx`
   with a CSS `@import "@nodetool-ai/canvas-stage/styles.css" layer(nt.stage);`
   so stage defaults sit above `@layer reset`/`vendor`/`app`/`mui` while
   remaining overridable by `@layer nt.editors` and `@layer nt.overrides`.
5. Every migrated `F1` primitive stylesheet wraps its rules in
   `@layer nt.components`, and every `F2`/`F3` editor stylesheet wraps its
   rules in `@layer nt.editors`.
6. Browser tests verify computed styles of an editor class override on a
   primitive before and after that primitive migrates from Emotion to static
   CSS, under both CSS insertion orders.
7. Wave 0 visual baselines include node-canvas, Puck, Tabulator, and markdown
   surfaces alongside `packages/ui` primitives and editors so vendor/app layer
   changes are verified before `enableCssLayer` ships.

#### Unified Overlay Stack and Portal Ownership

Numeric z-index tiers cannot make MUI `ModalManager` and Base UI popups
interoperate safely: `OverlayLayer.tsx` returns `undefined` at top level,
`Popover.tsx` defaults to `99990`, `Tooltip` sits at `1500` (painting under
popovers), `Modal` and `Popover` allow caller z-index overrides, and MUI's
`ModalManager` owns its own focus trap and `aria-hidden` state unaware of Base
UI popups. Unregistered legacy web modals also sit at `10000`–`20000`
(`ColorPickerModal` 10000, `TextEditorModal`/`DataframeEditorModal` 10001,
`NodeMenu`/`FindInWorkflowDialog` 20000) alongside raw `Select`/`Menu`/`Drawer`/`Modal`
passthroughs.

Wave 0.5 replaces ad-hoc overlay layering with two paired contexts in
`packages/ui`:

- **`OverlayStackProvider`:** Tracks an ordered runtime stack of mounted
  overlays. In Wave 0.5, either register the legacy `10000`–`20000` web modals
  and raw MUI passthroughs (`Select`, `Menu`, `Drawer`, `Modal`) with the stack
  OR start the stack base above the legacy range (`20100+`, incrementing
  monotonically per open layer) until those legacy surfaces migrate, so
  popovers opened from inside `TextEditorModal` or `NodeMenu` never paint
  behind them. Both MUI wrappers (`Dialog`, `ConfirmDialog`, `Popover`,
  `ContextMenu`, `EditorMenu`, `SelectField`, `Autocomplete`, `Tooltip`,
  `MobileBottomSheet`) and Base UI wrappers register on mount and unregister on
  unmount. The coordinator owns:
  1. Paint order (each registered overlay receives its computed layer z-index,
     and arbitrary caller `zIndex` overrides on portaled overlays are disallowed).
  2. Topmost `Escape` dispatch (only the topmost registered overlay handles
     `Escape`, stopping one keypress from closing both a Base UI popover and a
     parent MUI dialog).
  3. Outside-press dismissal policy per primitive: menus and popovers over
     interactive canvas, sketch, or timeline surfaces consume the dismissing
     pointer press so dismissing a menu never seeks the timeline or paints a
     dab.
  4. Focus-trap, inertness, scroll-lock, and focus-restoration handoff when a
     Base UI layer opens inside a MUI modal (disabling MUI's enforceFocus while
     a higher registered Base UI layer is active, restoring focus to the exact
     trigger on close).
  `Z_INDEX` tokens remain strictly for in-surface stacking (sticky headers,
  canvas tags, resize handles), never for portaled overlays. Wave 0.5 adds a
  Playwright regression test for a popover opened inside `TextEditorModal`.
- **`PortalContainerProvider`:** Supplies the target DOM element for all
  portals (defaulting to `document.body`). Wave 0.5 wraps fullscreen
  `PreviewArea` in `PortalContainerProvider` targeting the fullscreen element
  so volume popovers and tooltips render inside the browser top layer. Raw
  `createPortal` calls in `F3` (`ControlMenu.tsx`,
  `DocumentPersistentSelectionPlugin.tsx`) are ratcheted and routed through
  `PortalContainerProvider`.

#### Material SVG Icons and Narrow Hook Contracts

- **Icons (`@nodetool-ai/ui/icons`):** `docs/DESIGN.md` specifies Material
  Outlined glyphs and fixed role icons. Switching to stroke-based Lucide would
  alter glyph weight across every toolbar and break visual parity, so Wave 2
  generates inline SVG components directly from Material Outlined SVG paths
  (with Apache-2.0 attribution) using one shared `createIcon` helper
  (`.nt-icon`, `width: 1em; height: 1em; fill: currentColor`). Adopting Lucide
  remains a separate future design decision. The icon API exposes only
  `size?: "xs" | "sm" | "md" | "lg" | "inherit"`, `tone`, `className`, and
  `aria-label` (no `sx` prop), plus role exports (`DeleteIcon`, `CloseIcon`,
  `AddIcon`) and `type IconComponent`. The icon catalog covers all current
  `F2`/`F3` glyphs (195 unique default imports), the 105 additional glyphs
  currently in `web/src/editor_host/`, and the 80 icon imports inside
  `packages/ui/src/`.
- **Breakpoints (`useBreakpointDown`):** `theme.breakpoints.down("md")`
  returns `"@media (max-width:...)"`, which `window.matchMedia` silently
  rejects unless stripped. `@nodetool-ai/ui` exports
  `useBreakpointDown("sm" | "md" | "lg")` backed by `BREAKPOINTS` in
  `tokenSource.ts` (replacing the 3 `useMediaQuery` call sites directly). Any
  low-level `useMediaQuery(query)` helper normalizes a leading `@media `
  prefix, subscribes to `MediaQueryList` `change` events, handles SSR safely,
  and carries unit tests against MUI breakpoint strings.
- **Canvas and WebGPU literal colors (`useDrawPalette`):** Named to avoid
  confusion with `--nt-canvas-*`, `useDrawPalette()` returns a memoized
  literal-color palette object per theme scope that invalidates on scheme or
  soft-contrast changes (so Canvas2D and WebGPU draw paths never call
  `getComputedStyle` during zoom or scroll). It covers all literal-color
  readers across `F2`/`F3`: direct `theme.palette.*` readers (such as
  `useOverlayRenderer.ts` and `JsScriptEditorPane.tsx`'s Monaco `palette.mode`
  check) and `theme.colorSchemes[mode].palette` readers (`ClipBody.tsx`,
  `TimeRuler.tsx`, `regionColors.ts`).

#### Surface Asset Contracts (Web, Electron, Marketing Iframe, Headless Render, Shadow DOM)

Each consumer surface has a distinct build and CSS contract:

1. **Web app and Electron (`F5`):** Loads `@nodetool-ai/ui/layers.css`,
   `@nodetool-ai/ui/styles.css`, editor `./styles.css` exports, and
   `AppThemeRoot`. During coexistence, `web/vite.config.ts`'s global Emotion
   `jsxImportSource` is scoped away from migrated `F2`/`F3` packages so dev
   builds match packed `tsc` output, and Electron verification covers packaged
   renders. Before Wave 6 begins migrating interactive primitives off MUI,
   `web/` mounts an `F5` compatibility provider and wrappers from
   `@nodetool-ai/ui-mui-compat` (preserving legacy MUI context, `--palette-*`,
   `sx`, and slot props) until the parallel `web/` drain completes.
2. **Marketing timeline embed (`web/vite.timeline-embed.config.ts`):** Renders
   inside an iframe (`marketing/src/components/TimelineEditorDemo.tsx`) with
   its own document root. It keeps its base CSS and `/api/assets/...` ->
   `/embed/timeline/...` font URL rewriting, verified by an iframe asset test.
3. **Headless video render page (`packages/video-nodes/src/nodes/timeline/renderPage.ts`):**
   Hardcodes `web/src/editor_host/timeline/components/render/headless/renderPage.ts`
   into a single-module esbuild bundle shipped by Electron and Docker. It stays
   in `F5` (or updates all build references atomically) with a bundled smoke
   test asserting zero UI CSS imports and zero emitted extra assets.
4. **Shadow DOM embeds (deferred until Wave 7 unless a named consumer ships earlier):**
   Shadow DOM isolation requires a full per-root environment (`ownerDocument`,
   `shadowRoot`, stylesheet injection into the shadow root, theme class target
   on the shadow wrapper instead of `documentElement`, `PortalContainerProvider`
   targeting a shadow container, Emotion cache targeting the shadow root if
   needed pre-Wave-7, shadow-aware `activeElement` handling in
   [StablePanelHost.tsx](../../packages/editor-kit/src/dock/StablePanelHost.tsx),
   and zero raw `document.body` portals). When enabled, a browser test mounts
   two differently themed shadow widgets on one page and asserts host page
   computed styles stay unchanged.

### Tier 3: Editor Kit (`F2`) and Editor Packages (`F3`)

- **Zero framework and third-party UI imports.** No `F2` or `F3` source file
  may import `@mui/*`, `@mui/icons-material/*`, `@emotion/*`, `@base-ui/*`,
  `lucide-react`, `@radix-ui/*`, or `@floating-ui/*` (via static import,
  re-export, `import =`, `import()` dynamic call, `require()`, or `import()`
  type query), carry `/** @jsxImportSource @emotion/react */`, or inherit
  `"jsxImportSource": "@emotion/react"` in resolved `tsconfig.json`.
- **Strict styling hierarchy (no `style={{}}` dumping).** When replacing `sx`
  or Emotion `css`, authors follow one ordered hierarchy:
  1. Semantic prop on an `@nodetool-ai/ui` primitive (`gap`, `padding`,
     `align`, `density`, `tone`, `size`).
  2. New semantic variant or part hook (`data-nt-part="*"`) added to `F1` when
     a pattern recurs across editors (field surface, compact toggle, swatch,
     inspector setting row, slider track background).
  3. Package stylesheet rule inside `@layer nt.editors` using a
     `.nt-<package>-*` class prefix and `--nt-*` custom properties.
  4. Inline `style={{ ... }}` ONLY for runtime-computed geometry (`transform`,
     `width`, `left`, zoom-scaled coordinates) or dynamic `--nt-*` CSS variable
     overrides. Static inline style literals are ratcheted like `sx`.
- **Explicit per-editor CSS build and export contract.**
  - A shared build helper (`scripts/build-package-css.mjs`) concatenates
    ordered source stylesheets into `dist/styles.css`, copies any explicit
    standalone CSS assets (`fonts.css`, `fablesynth-editor.css`), and emits
    `dist/*.css.d.ts` so `tsconfig.base.json`'s `noUncheckedSideEffectImports`
    and `composite` stay green.
  - Every `F1`/`F2`/`F3` package emitting CSS sets `"sideEffects": ["**/*.css"]`
    (replacing `"sideEffects": false`) and declares:
    `"./styles.css": { "nodetool-dev": "./src/styles/index.css", "types": "./dist/styles.css.d.ts", "default": "./dist/styles.css" }`.
  - Side-effect CSS imports inside `F2`/`F3` are banned (with one tracked
    exemption for vendored FableSynth CSS until consolidated). Hosts import
    each editor's `./styles.css` explicitly.
  - [web/jest.config.ts](../../web/jest.config.ts) maps every
    `^@nodetool-ai/<pkg>/styles\\.css$` to `styleMock.ts` **ahead** of any
    `^@nodetool-ai/<pkg>/(.*)$` subpath mapper.
- **Zero workspace-only wildcard exports.** No `F3` package may declare
  `nodetool-dev`-only wildcard aliases. Deleting `@nodetool-ai/timeline-editor`'s
  4 wildcards requires 0 unresolved references across production code, test
  helpers, `web/src` tests/mocks, and `web/tests` benchmarks, plus removal of
  broad Timeline subpath mappers from `web/jest.config.ts`.
- **Four-part peer and singleton policy** in
  [scripts/lib/editor-packages.mjs](../../scripts/lib/editor-packages.mjs)
  (replacing the single flat 11-entry `SHARED_PEERS` check):
  1. **Singleton runtimes:** `react`, `react-dom`, `zustand`, `i18next`,
     `react-i18next`, `three`, `meshoptimizer`, `monaco-editor`,
     `@monaco-editor/react`, `lexical`, `@lexical/*` (plus transitional
     MUI/Emotion while present). Forbidden in `F3` `dependencies` and
     `optionalDependencies`, and verified against duplicates in installed
     `node_modules` and emitted Vite bundles by
     [scripts/editor-packed-consumer.mjs](../../scripts/editor-packed-consumer.mjs).
  2. **Mandatory peer obligations:** Derived from direct source imports PLUS
     consumed optional feature entry points' peer contracts (for example,
     `timeline-editor` dynamically importing `@nodetool-ai/model3d/render`
     preserves required `three` and `meshoptimizer` peers, and `packages/ui`
     preserves optional `@fontsource/*` peers for `fonts.js`). Unused peers
     such as `zustand` on `audio-editor`, `document-editor`, and
     `model3d-editor` are dropped.
  3. **Permitted optional feature entries:** Explicit allowlist of lazy/opt-in
     entries (`@nodetool-ai/model3d/render`, `@nodetool-ai/ui/fonts`) tested
     with dedicated packed fixtures (3D clip decoder, Monaco workers, Lexical
     plugins, opt-in fonts).
  4. **Version range alignment:** Every declared peer range must match
     `web/package.json` where present, and `@types/*` / `@webgpu/types` are
     banned from `dependencies` across all browser layers.

### Tier 4: Standalone Hosts (`F4`) and Thin App Adapters (`F5`)

- **`F4` packages** (`editor-host-memory`, `editor-host-server`) remain
  framework-free with runtime dependencies limited to `F0`.
- **`F5` adapters** (`web/src/editor_host/<editor>/`) own tRPC, auth, AI
  generation hooks/stores, agent bridges, workspace tabs, desktop bridges
  (such as `TimelineServices.vst` for Electron `window.api`), and cross-editor
  composition modules.
- **Zero sibling-host imports (static or lazy).** `web/src/editor_host/<A>/`
  may not import `web/src/editor_host/<B>/` directly or through root-level
  bridging adapters (`StoryboardPreview.tsx` -> `WebStoryboardPlayer.tsx`), and
  `web/src/components/creative_canvas/` may not import `web/src/editor_host/*`.
  Explicit cross-editor composition lives in dedicated `F5` workspace route
  shells that compose public `F3` packages and `EditorHost.navigation`.
- **Zero production files in retired shim directories.** Non-workflow
  `WEB_EDITORS` directories under `web/src/{components,hooks,stores}/` ban any
  new production source file while preserving existing `__tests__`, README, and
  LICENSE files until tests migrate into their owning packages.

---

## 2. Audited Coupling Inventory and Classification

Current live counts are generated directly from the working tree by
`node scripts/audit-editor-decoupling.mjs --json` rather than maintained as
static prose snapshots. The baseline snapshot recorded below reflects the
`feat/editor-packages` working tree after `DECOUPLE-1` landed (#94/#100) and
identifies every coupling category the tooling must track and drain.

### 2.1 `F2`/`F3` Framework, DOM, and Styling Dimensions

Measured across all production source files in `packages/editor-kit` (`F2`) and
all eight `packages/*-editor` packages (`F3`), excluding tests, mocks, stories,
and `.d.ts` files (re-measure with `node scripts/audit-editor-decoupling.mjs --json`):

| Dimension | Initial audit snapshot | Why it must be tracked separately |
| --- | --- | --- |
| Core `@mui/*` bindings (declarations) | 123 bindings across 112 declarations (50 type-only, 62 value, 11 multi-binding) | Tracking declarations alone lets agents append bindings to an existing import without tripping the ratchet |
| `@mui/icons-material*` imports | 370 declarations = 369 default glyph imports (195 unique glyphs) + 1 named type-only `SvgIconComponent` (`trackVisuals.ts`) | Type imports (`SvgIconComponent`) must not be rewritten as runtime glyph components |
| `@emotion/react` imports | 43 `css` imports (184 `css={}` JSX props, 134 `css(...)` calls, 0 `styled`, 0 Emotion `keyframes`) | Requires static CSS + `@layer nt.editors` migration |
| `@jsxImportSource @emotion/react` pragmas | 58 total (42 with local import, 13 dead removable immediately, **3 active without local import**: `DocumentEditor.tsx`, `AddTextButton.tsx`, `AutomationLaneHeader.tsx`) | Removing the 3 active pragmas breaks TS under `react-jsx` until their companion style modules migrate |
| Resolved `tsconfig.json` `jsxImportSource` | 1 (`packages/timeline-editor/tsconfig.json`, checked via `ts.getParsedCommandLineOfConfigFile` to catch inherited configs) | Silently injects `@emotion/react/jsx-runtime` into every `.tsx` file in `timeline-editor` |
| `sx` JSX attributes (recursive AST classification) | 480 total across 88 files: 5 direct callbacks, 7 nested callbacks inside objects, 131 dynamic objects (calls/spreads/conditionals), 3 arrays, 44 identifier/forwarded expressions, plus 290 static-literal objects | Top-level syntax check misses nested functions, named callbacks, spreads, and forwarded `SxProps` |
| MUI DOM class selectors (`.Mui*`) | 65 occurrences across 55 expressions in 14 `F3` files (`ColorPickerPopover.tsx`, `sketchStyles.ts`, `ScriptLineRow.tsx`, etc.) | Moving a primitive to Base UI silently breaks `.MuiSlider-rail` and similar overrides with zero compile errors |
| MUI-shaped slot and style props | `slotProps.*.sx`, `paperSx`, `anchorOrigin`, `inputProps`, `*Sx`, and 44 `sx` attrs directly on imported icons | Must migrate to neutral semantic `F1` props and `data-nt-part="*"` before Wave 6 |
| Raw MUI barrel passthroughs (`muiReexports.ts`) | 12 of 44 passthrough symbols consumed across 13 `F2`/`F3` files (including `Fab` in `SketchEditor.tsx`) | Blocks retiring `muiReexports.ts` in Wave 7 |
| Static inline `style={{ ... }}` literals | 152 `style={}` sites (ratcheted for non-geometry, non-`--nt-*` literals) | Prevents dumping `sx` into `style={{}}` to bypass the ratchet |
| Raw `createPortal` calls in `F3` | 2 (`ControlMenu.tsx`, `DocumentPersistentSelectionPlugin.tsx`) | Bypasses `PortalContainerProvider` and fullscreen top-layer ownership |

Incoming `web/` coupling tracked alongside `F2`/`F3`:
- `web/src/editor_host/` (479 production TS files): 127 core `@mui/*`, 423
  `@mui/icons-material/*` (195 unique glyphs, **105 absent** from current
  `F2`/`F3`), 46 `@emotion/*`, 63 Emotion pragmas, 797 `sx` attributes, 218
  `ui_primitives` imports + 3 re-exports.
- `packages/ui/src/` (221 production TS files): 285 core `@mui/*` imports, 80
  `@mui/icons-material/*` imports, 22 MUI re-exports, 41 `@emotion/*` imports,
  246 `sx` attributes, and 114 emitted `dist/**/*.d.ts` files referencing
  `@mui/*` or `@emotion/*`.
- `web/src/components/` (outside `editor_host/`): ~2,929 `sx` attributes across
  553 files and ~1,858 `@mui/icons-material` imports across 512 files — owned
  by the `@nodetool-ai/ui-mui-compat` split and parallel `web/` drain track.

### 2.2 Per-Binding Classification of `F2`/`F3` Framework Symbols

Classification operates **per imported binding** (not per declaration) so mixed
imports such as `import { useTheme, type Theme, type SxProps }` split cleanly:

- **Class M1 — Mechanically codemod-able immediately** (no new `F1` runtime
  primitive needed).
- **Class M2 — Mechanically codemod-able once the narrow Wave 2 `F1` export lands**.
- **Class M3 — Requires structural refactor** (static CSS, semantic `F1` props,
  or reactive palette/mode hooks).

| Source module | Binding | Kind | Class | Target and retirement contract |
| --- | --- | --- | --- | --- |
| `@mui/material/SvgIcon` | `SvgIconProps` | type | **M1** | Already on `@nodetool-ai/ui`, then replaced by `IconComponent` in Wave 2/5 |
| _(JSX pragma)_ | `@jsxImportSource @emotion/react` (13 files with zero `@emotion/*` imports and zero `css={}` attrs) | pragma | **M1** | Strip pragma and verify under `react-jsx` (leave the 3 active consumers for Wave 5) |
| `@mui/icons-material/*` (369 defaults) | 195 unique `F2`/`F3` glyphs (+ 105 host + 80 `F1` glyphs) | value | **M2** | Material Outlined inline SVG components from `@nodetool-ai/ui/icons` (`createIcon`, narrow `size`/`tone`/`className`/`aria-label`, codemod `sx={{ fontSize: ICON_SIZE.x }}` -> `size="x"`) |
| `@mui/icons-material` (1 named) | `SvgIconComponent` (`trackVisuals.ts`) | type | **M2** | `import type { IconComponent } from "@nodetool-ai/ui/icons"` |
| `@mui/material/styles` | `Theme` (48 bindings) | type | **M2** | `import type { Theme } from "@nodetool-ai/ui/legacy"` (`@deprecated`, ratcheted to 0 by Wave 5, never exported from root `@nodetool-ai/ui`) |
| `@mui/material/styles` | `SxProps` (4 bindings, all sharing a declaration with `Theme`) | type | **M2** | `import type { SxProps } from "@nodetool-ai/ui/legacy"` (`@deprecated`, ratcheted to 0 by Wave 5) |
| `@mui/material/styles` | `useTheme` (59 bindings) | value | **M2** (chrome) / **M3** (canvas/mode) | Transitional `import { useTheme } from "@nodetool-ai/ui/legacy"` for chrome until Wave 5 static CSS removes it. Migrate all Canvas2D/WebGPU/Monaco readers (`useOverlayRenderer.ts`, `JsScriptEditorPane.tsx`, `ClipBody.tsx`, `TimeRuler.tsx`, `regionColors.ts`) to `useDrawPalette()` / `useColorScheme()` |
| `@mui/material/styles` | `ThemeProvider` (4 bindings) | value | **M2** | Replace with `<EditorThemeScope>` from `@nodetool-ai/ui` (no `theme` prop) |
| `@mui/material` | `useMediaQuery` (3 bindings) | value | **M2** | Replace with `useBreakpointDown("sm" \| "md")` from `@nodetool-ai/ui` (`JsScriptEditorPane.tsx`, `useSketchIsMobile.ts`, `useTimelineIsMobile.ts`) |
| `@mui/material/styles` | `useColorScheme` (2 bindings) | value | **M2** | Export `useColorScheme` from `@nodetool-ai/ui` (`ClipBody.tsx`, `TimeRuler.tsx`) |
| `@mui/material/styles` | `alpha` (1 binding) | value | **M2** | Export pure TS `withAlpha(color, opacity)` from `@nodetool-ai/ui/tokens` (`useOverlayRenderer.ts`) |
| `@mui/system` | `SystemCssProperties` (1 binding) | type | **M3** | Fix the single `sketch-editor` call site directly (do not export from `F1`) |
| `@emotion/react` | `css` (43 imports + 45 active pragmas + `timeline-editor/tsconfig.json`) | value + pragma | **M3** | Convert to `@layer nt.editors` `.css` files reading `--nt-*` variables or semantic `F1` props |
| _(JSX / CSS)_ | `sx` (480 sites), `.Mui*` selectors (65 sites), `slotProps.*.sx` / `*Sx`, `muiReexports.ts` (12 symbols) | JSX / CSS | **M3** (assisted by `migrate-sx.mjs`) | Drain via `scripts/migrate-sx.mjs`, new semantic `F1` props/`data-nt-part="*"`, and `@layer nt.editors` CSS |

### 2.3 Decoupling Scope Status (`DECOUPLE-1`..`DECOUPLE-9`)

#### A. Landed vs Remaining Boundary Coupling

| Dimension | Current state on `feat/editor-packages` | Target | Wave |
| --- | --- | --- | --- |
| `DECOUPLE-1` items (727 shims, timeline `fonts.css` & `fablesynth-editor.css`, `BatchedColorInput`, `attachLiveDocument`, 4 dead stubs, `@webgpu/types`, `three`/`meshoptimizer`, Monaco peers) | **Landed (#94/#100)** (0 production shims remain, 521 test files preserved in legacy dirs until migrated) | Lock in with permanent production-source hard bans + peer/singleton policy | Wave 1 (enforcement completion) |
| `@nodetool-ai/timeline-editor` `nodetool-dev` wildcard aliases (4 families) | **693 total refs**: 207 `editor_host/timeline`, 13 other prod, 1 test helper, **469** `web/src` tests/mocks (235 files: 290 imports, 154 `jest.mock`, 13 `jest.requireActual`, 12 type queries), **3** `web/tests` benchmarks | 0 aliases, 0 refs across all consumer classes, remove broad `web/jest.config.ts` subpath mappers | Wave 3 (`DECOUPLE-2`, `DECOUPLE-3`) |
| Cross-`editor_host` sibling imports | **33 edges across 22 files** (31 static + 2 lazy: `TimelineEmbed.tsx`, `StoryboardCutTimeline.tsx`) plus root bridging adapters (`StoryboardPreview.tsx` -> `WebStoryboardPlayer.tsx`) | 0 sibling-host edges | Waves 3–4 (`DECOUPLE-3`..`5`) |
| `creative_canvas -> editor_host/*` imports | **47 production refs** (43 Storyboard, 3 Sketch, 1 Timeline) | 0 `editor_host/*` refs | Wave 4 (`DECOUPLE-6`) |
| Unused `zustand` peer on `audio-editor`, `document-editor`, `model3d-editor` | Still forced by uniform `SHARED_PEERS` | Removed by 4-part peer policy | Wave 1 |

#### B. Trapped Reusable UI/Logic Extraction Map (Waves 3–4)

- **Timeline (`DECOUPLE-2`, `DECOUPLE-3`):** Extract `pianoRoll/`,
  `stepSequencer/`, `stepEditor/`, pure `daw/`, `transcript/`, pure
  `render/perf/preview/dock/`, core `Inspector/`, and the reusable layout body
  of `web/src/editor_host/timeline/components/TimelineEditor.tsx` under a **new**
  module name (for example `TimelineWorkspaceLayout.tsx`) without touching the
  existing [packages/timeline-editor/src/TimelineLayout.tsx](../../packages/timeline-editor/src/TimelineLayout.tsx)
  used by `TimelineViewer.tsx`. Keep the desktop Electron `window.api`
  implementation of `daw/devices/vstBridge.ts` in `F5` injected via
  [TimelineServices.vst](../../packages/timeline-editor/src/services.ts). Keep
  `render/headless/renderPage.ts` in `F5`. Before moving `transcript/`, remove
  MUI `styled` from `TranscriptEditor.tsx`/`SceneBreakNode.tsx`/`SlashCommandNode.tsx`,
  replace the web keyboard store with an `editor-kit` hook, and declare Lexical
  peers + TS references cleanly in `packages/timeline-editor/package.json`.
- **Storyboard (`DECOUPLE-4`):** Move pure parsers from
  `web/src/lib/storyboard/` (assigning `papaparse` and camera-option ownership
  explicitly for `parseShotlistCsv.ts`) and reusable board, beat-sheet,
  shot-card, viewer, mask-painter, slideshow, `clipEdit/`, and `text/` UI into
  `packages/storyboard-editor/src/`, adding thumbnail and batch media hooks to
  `@nodetool-ai/editor-kit/media` before moving `ShotCard.tsx` and
  `ShotTakesGallery.tsx`.
- **Document, Script, Sketch, JsScript (`DECOUPLE-5`):** Extract reusable
  document chrome/snapshots, script chrome (`extractScript.ts` routed through
  F0 `@nodetool-ai/timeline/transcript` — never F3-to-F3), sketch pure/inspector
  files, and jsScript test grading logic.
- **Creative Canvas (`DECOUPLE-6`):** Move pure Bézier math (`inkCurve.ts`)
  into `packages/canvas-core` (`F0`). Keep host-neutral stage interactions in
  `packages/canvas-stage` (`FS`). Keep Zustand/UI-kit components
  (`CreativeCanvasStore`, `CanvasToolbar`, `CanvasNodes`, `CanvasEdges`,
  `SvgNodeView`, `CanvasTagLayer`) in `F3` or `F5` (never `F0`/`FS`), clearing
  all 47 `editor_host/*` imports across Storyboard, Sketch, and Timeline.

#### C. Canonical Monolith Decomposition Target Table (Parallel Track P1)

One canonical table governs `DECOUPLE-7`, `DECOUPLE-8`, and `DECOUPLE-9`. The
audit enforces the exact per-file entry and module limits below rather than a
single 1,000-line threshold:

| Target file | Current lines | Target entry max | Target extracted module/slice max | Wave |
| --- | ---: | ---: | ---: | --- |
| `packages/canvas-stage/src/CanvasStage.tsx` | 2,832 | <=450 | <=600 | `DECOUPLE-7` |
| `packages/document-client/src/session.ts` | 2,901 | <=500 | <=600 | `DECOUPLE-7` |
| `packages/timeline-editor/src/stores/TimelineStore.ts` | 7,227 | <=500 | <=900 | `DECOUPLE-8` |
| `packages/storyboard-editor/src/StoryboardStore.ts` | 4,248 | <=400 | <=900 | `DECOUPLE-8` |
| `packages/script-editor/src/ScriptStore.ts` | 1,911 | <=350 | <=900 | `DECOUPLE-8` |
| `packages/jsscript-editor/src/JsScriptStore.ts` | 1,197 | <=350 | <=900 | `DECOUPLE-8` |
| `packages/model3d-editor/src/Model3DEditor.tsx` | 2,852 | <=500 | <=700 | `DECOUPLE-9` |
| `packages/timeline-editor/src/components/preview/PreviewCompositor.tsx` | 2,834 | <=700 | <=700 | `DECOUPLE-9` |
| `packages/timeline-editor/src/components/Tracks/TracksRegion.tsx` | 2,705 | <=700 | <=700 | `DECOUPLE-9` |
| `packages/timeline-editor/src/components/preview/AudioGraph.ts` | 2,153 | <=700 | <=700 | `DECOUPLE-9` |
| `packages/sketch-editor/src/components/rendering/WebGPURuntime.ts` | 1,868 | <=700 | <=700 | `DECOUPLE-9` |

FableSynth consolidation (`DECOUPLE-9`): FableSynth's `Knob.tsx` is a
specialized synth control (parameter binding, modulation destinations,
drag-and-drop routing, context menu, modulation ring) whereas `@nodetool-ai/ui`
`Knob` is a generic numeric input. Extract only the shared low-level rotary
pointer/keyboard/numeric core hook (`useRotaryControl`) into `@nodetool-ai/ui`,
keep a thin FableSynth `SynthKnob` adapter on top of it, unify the 5 duplicated
bass/drum panels (`EnvPanel`, `FilterSection`, `Header`, `LfoPanel`,
`OscSection`, `presetBrowser`), and verify with interaction tests covering
modulation drops, double-click reset, keyboard step, gesture batching, and ring
rendering.

---

## 3. Mechanical Migration Tooling Design

All four scripts live in `scripts/`, run as Node.js ESM using the repository's
installed `typescript` compiler API and Node built-ins (zero external codemod
dependencies), and share one canonical AST dependency visitor in
`scripts/lib/editor-ast.mjs` (covering static imports, re-exports, `import =`,
`import("...")` type queries, dynamic `import()`, `require()`, and
`jest.mock`/`vi.mock`/`jest.requireActual`).

### 3.1 `scripts/audit-editor-decoupling.mjs`

Authoritative scorecard and monotonic ratchet engine.

**CLI interface:**

```bash
node scripts/audit-editor-decoupling.mjs
node scripts/audit-editor-decoupling.mjs --json
node scripts/audit-editor-decoupling.mjs --check-baseline --base <sha-or-ref>
node scripts/audit-editor-decoupling.mjs --update-baseline [--package <path>]
node scripts/audit-editor-decoupling.mjs --bootstrap-baseline   # explicit one-time Wave 0 creation only
```

**Audited scope and dimensions:**
- Scans `F2`, `F3`, and `web/src/editor_host/**` production files, plus a
  **shim-independent export-consumer scan** covering production files, test
  helpers, `web/src` tests/mocks/stories, and `web/tests` benchmarks for any
  `F3` wildcard export (`webAliasPattern` plus dev-vs-installed export parity).
- Inspects `tsconfig.json` via `ts.getParsedCommandLineOfConfigFile` (catching
  inherited `jsxImportSource: "@emotion/react"`).
- Tracks per-file normalized binding sets and counts across:
  `muiCoreBindings`, `muiIconBindings`, `emotionImports`, `emotionPragmas`,
  `sxDynamic` (direct callbacks, nested callbacks, arrays, spreads,
  conditionals, forwarded `SxProps`, `slotProps.*.sx`, `*Sx`), `sxStatic`,
  `muiClassSelectors` (`.Mui*`), `muiSlotProps`, `rawBarrelImports`,
  `staticInlineStyles`, `rawPortals`, `legacyUiImports` (`@nodetool-ai/ui/legacy`),
  `webOnlyAliasRefs` (prod + test/mock/benchmark), `crossEditorHost` (static,
  lazy, and root-adapter indirection, resolved via TS module resolution before
  owner assignment), and `creativeCanvasHostRefs`.
- Audits `packages/ui/dist/**/*.d.ts` (outside `legacy`) for leaked `@mui/*` or
  `@emotion/*` type references.
- Audits monolith targets against the exact limits in §2.3 C once each
  `DECOUPLE-7`..`9` slice locks in.

**Versioned baseline schema (`scripts/editor-architecture-baseline.json`):**

```json
{
  "version": 1,
  "files": {
    "packages/timeline-editor/src/TimelineEditor.tsx": {
      "muiCoreBindings": 2,
      "sxStatic": 2
    },
    "web/src/editor_host/timeline/components/TimelineEditor.tsx": {
      "webOnlyAliasRefs": 4,
      "crossEditorHost": 2
    }
  },
  "tsconfigEmotion": [
    "packages/timeline-editor/tsconfig.json"
  ]
}
```

Strict validation rules:
- Rejects `0` counts, negative or non-integer values, unknown top-level or
  dimension keys, unnormalized paths (`\` or `./`), and duplicate entries in
  `tsconfigEmotion`.
- **Bidirectional stale and deleted-file check:** fails if any baselined file
  was deleted, if any dimension dropped below baseline, or if `tsconfigEmotion`
  contains an entry no longer using Emotion JSX.
- **Scoped updates:** `--update-baseline --package <path>` updates only files
  under `<path>` and preserves all other entries untouched.
- **Rename-aware move accounting:** When a diff moves a file from `oldPath`
  (baselined under `web/src/editor_host/`) to `newPath` (under `packages/*-editor/`),
  `--check-baseline` matches `git diff -M` rename pairs or allows net-zero
  transfers only when `oldPath`'s count drops by at least `newPath`'s count in
  the same diff AND total repo counts per dimension strictly stay equal or
  decrease. Brand-new non-moved `F2`/`F3` files always have allowance `0`.
- **Same-file `muiCoreBindings -> legacyUiImports` transfer rule (`B1`):**
  During Wave 2, codemodding `useTheme`, `Theme`, and `SxProps` moves bindings
  from `muiCoreBindings` into `legacyUiImports` on the same file. The ratchet
  permits `legacyUiImports` to increase on a file if and only if
  `muiCoreBindings` decreases by at least the same amount on that same file
  (preserving a non-increasing `muiCoreBindings + legacyUiImports` sum both per
  file and repo-wide). Direct increases to `legacyUiImports` without a
  matching `muiCoreBindings` drop remain forbidden.
- **Fail-closed anti-inflation in CI:** CI passes the explicit PR base SHA (or
  parent branch SHA for stacked branches) via `--base <sha>` with sufficient
  git history (fetching the base commit in shallow `fetch-depth: 1` lint jobs).
  If `--base` is passed and cannot resolve `merge-base`, the check exits `1`
  rather than silently skipping comparison.

### 3.2 `scripts/migrate-mui-to-ui.mjs`

Format-preserving AST rewriter for **M1** and **M2** bindings in `F2`/`F3` and
extracted `editor_host/` files.

**CLI interface:**

```bash
node scripts/migrate-mui-to-ui.mjs --dry-run --report
node scripts/migrate-mui-to-ui.mjs --write --package packages/model3d-editor
node scripts/migrate-mui-to-ui.mjs --write --only icons,hooks,types,pragmas
```

**Safety invariants:**
1. **UTF-16 string slicing, never UTF-8 byte offsets.** TypeScript AST
   `node.getStart(sf)` and `node.getEnd()` are UTF-16 code-unit indices. Edits
   slice JavaScript strings directly in descending offset order (preventing
   corruption on files containing em dashes or box-drawing characters such as
   `EditableTimecode.tsx` and `InspectorPrimitives.tsx`) and assert zero
   overlapping edit ranges.
2. **Per-binding splitting.** Mixed declarations such as
   `import { useTheme, type Theme, type SxProps } from "@mui/material/styles"`
   split cleanly across `@nodetool-ai/ui`, `@nodetool-ai/ui/legacy`, and
   `@nodetool-ai/ui/tokens`, preserving local aliases and `import type` /
   inline `type` modifiers.
3. **Icon type vs glyph separation and `sx` prop rewrite.** Rewrites default
   glyph imports to `@nodetool-ai/ui/icons`, rewrites `SvgIconComponent` to
   `import type { IconComponent } from "@nodetool-ai/ui/icons"`, converts
   `<SomeIcon sx={{ fontSize: ICON_SIZE.sm }} />` to `<SomeIcon size="sm" />`,
   and fails preflight (non-zero exit) if any referenced glyph is absent from
   `packages/ui/src/icons.ts`.
4. **Active-pragma protection.** Removes `/** @jsxImportSource @emotion/react */`
   only when the file has zero `@emotion/*` imports, zero `css={...}` JSX
   attributes (including spread props carrying typed `css`), and compiles clean
   under standard `react-jsx`.
5. **Pre-write in-memory semantic typecheck and idempotency check.** Before
   writing any file to disk, the codemod compiles all transformed files inside
   an in-memory `ts.createProgram` using the target package's `tsconfig.json`,
   verifying every rewritten binding resolves to an actual export on the target
   entry point, zero new semantic diagnostics (`TS2305`, `TS2322`, etc.) appear,
   and running the transform a second time produces 0 edits.

### 3.3 `scripts/migrate-sx.mjs`

Dedicated AST helper for Wave 5 and pre-move style conversion (`OPUS-12`).

**CLI interface:**

```bash
node scripts/migrate-sx.mjs --dry-run --report [--package <path>]
node scripts/migrate-sx.mjs --write --package packages/sketch-editor
```

**Behavior:**
- Converts token-only `sx={{ p: SPACING.md, gap: GAP.tight, alignItems: "center" }}`
  objects on `@nodetool-ai/ui` layout primitives (`FlexRow`, `FlexColumn`,
  `Stack`, `Box`) into direct semantic primitive props.
- Resolves MUI shorthands (`px`, `py`, `mt`, `mb`, palette path strings like
  `"divider"` or `"text.secondary"`, numeric spacing units) into `--nt-*`
  custom properties and emits candidate `@layer nt.editors` `.nt-<pkg>-*` CSS
  rules for review when an `sx` object carries hover/focus/media selectors.
- Reports dynamic callbacks, nested functions, `.Mui*` selectors, and
  `slotProps.*.sx` for manual refactor or `F1` primitive promotion, and flags
  repeated style blocks across editors so shared patterns move into `F1`.

### 3.4 `scripts/migrate-host-to-package.mjs`

Moves reusable subsystems from `web/src/editor_host/<editor>/` into
`packages/<editor>-editor/src/` safely.

**CLI interface:**

```bash
node scripts/migrate-host-to-package.mjs \
  --from web/src/editor_host/timeline/components/pianoRoll \
  --to packages/timeline-editor/src/components/pianoRoll \
  --export ./piano-roll \
  --dry-run
```

**Preflight and rewrite pipeline (fails closed before touching disk):**
1. **Strongly connected move-set check and collision guard.** Computes the
   import graph around `--from`. Fails preflight if any destination path already
   exists (preventing collisions with `packages/timeline-editor/src/TimelineLayout.tsx`
   or `daw/devices/vstBridge.ts`) or if bidirectional edges link `--from` to
   unselected host modules (such as `pianoRoll` <-> `stepEditor`/`stepSequencer`),
   printing the minimal strongly connected move set.
2. **Per-symbol behavior migration table (no blind path swaps).** Maps web
   adapters cleanly by symbol:
   - `web/src/components/ui_primitives` -> `@nodetool-ai/ui` for plain
     primitives, and `@nodetool-ai/editor-kit/media` for media primitives
     (`ResponsiveImage`, `VideoPlayer`, `AudioPlayback`), rewriting
     `preferThumbnail` -> `thumbnail` where semantics match and failing on any
     unmapped prop.
   - `useResolvedMediaUri`, `useResolvedMedia`, `useResolvedMediaUris`,
     `MediaLocator` -> `@nodetool-ai/editor-kit/media` (after Wave 2/3 adds the
     missing hooks to `editor-kit/media`).
   - Target package's own `nodetool-dev` wildcard aliases -> relative `./...js`
     paths inside `packages/<editor>-editor/src/`.
   - Rejects any remaining `web/` import (`stores`, `trpc`, `serverState`,
     `editor_host/*`, `components/*`, `config/*`, `utils/*`) lacking an
     explicit transform.
3. **Manifest, peer, and `tsconfig` reference audit.** Detects third-party
   packages imported by moved files (for example `lexical`, `papaparse`),
   checks whether the destination package declares them and has matching
   `tsconfig.json` project references, and blocks any illegal `F3`-to-`F3` edge.
4. **Destination architecture audit.** Runs `audit-editor-decoupling.mjs` on
   the proposed post-move files in memory so prohibited `@mui/*`, `@emotion/*`,
   or `sx` constructs are converted before or atomically with the move.
5. **Symbol-level caller rewrite.** Preserves intra-move relative imports
   (never creating circular package self-imports), supports named, default,
   and namespace exports (detecting `src/index.ts` vs `src/index.tsx`), rewrites
   all production, test, story, `jest.mock`/`jest.requireActual`, dynamic
   `import()`, and type-query callers across the repo, and fails on ambiguous
   default-export collisions when combining multiple files behind one barrel.
6. **Atomic execution.** Preflights every file and runs in-memory TS validation
   before issuing `git mv` and writing updates, with rollback on error.

---

## 4. Automated Lint, CSS, and CI Enforcement

### 4.1 Monotonic Ratchet and Hard Bans

Wired into [scripts/check-editor-boundaries.mjs](../../scripts/check-editor-boundaries.mjs)
and root `npm run lint`:

- **Ratcheted dimensions** (`scripts/editor-architecture-baseline.json`):
  `muiCoreBindings`, `muiIconBindings`, `emotionImports`, `emotionPragmas`,
  `tsconfigEmotion`, `sxDynamic`, `sxStatic`, `muiClassSelectors`,
  `muiSlotProps`, `rawBarrelImports`, `staticInlineStyles`, `rawPortals`,
  `legacyUiImports`, `webOnlyAliasRefs`, `crossEditorHost`, and
  `creativeCanvasHostRefs`. Every unlisted file has allowance `0`. Stale
  entries and baseline inflation against `--base <sha>` fail CI.
- **Hard bans (zero baseline allowed):**

| Rule | Scope | Enforcement | Activation |
| --- | --- | --- | --- |
| No production files in retired shim dirs | Non-workflow `WEB_EDITORS` dirs in `web/src/` (preserving `__tests__`, README, LICENSE) | `check-editor-boundaries.mjs` | Wave 1 (already at 0 prod files) |
| No `ui_primitives -> F3` imports | `web/src/components/ui_primitives/**`, `packages/ui/src/**` | `check-editor-boundaries.mjs` + `web/editor-boundaries.eslint.mjs` (using `nodetool.layer === "F3"`, never `-editor` regex) | Wave 1 (already at 0) |
| No misplaced type or singleton runtime deps | All `F0`–`F4` manifests (`dependencies` and `optionalDependencies`) | 4-part peer/singleton check in `check-editor-boundaries.mjs` + `editor-packed-consumer.mjs` | Wave 1 |
| No non-`react` deps/imports in `FS` | `packages/canvas-stage` and future `FS` packages | Active today | Active |
| UI/icon/positioning libraries reserved for `F1` | `F2`/`F3` manifests and universal AST visitor (`@base-ui/*`, `lucide-react`, `@radix-ui/*`, `@floating-ui/*`) | `check-editor-boundaries.mjs` + ESLint | Wave 0 |
| No `nodetool-dev` wildcards or dev-vs-installed export drift on `F3` | `packages/*-editor/package.json` | `check-editor-boundaries.mjs` | Wave 0 for 7 clean editors, Wave 3 for `timeline-editor` |
| No side-effect CSS imports in `F2`/`F3` | `packages/{editor-kit,*-editor}/src/**` (explicit tracked exemption for vendored FableSynth CSS) | `check-editor-boundaries.mjs` | Wave 0.5 |
| No `packages/ui/dist/**/*.d.ts` refs to `@mui/*` or `@emotion/*` outside `legacy` | Emitted declarations | Build verification test | Wave 2 (ratcheted) -> Wave 7 (0) |

### 4.2 ESLint and Package CSS Linting

1. **[eslint.design.editors.config.mjs](../../eslint.design.editors.config.mjs):**
   - Derive `editorSourceGlobs` dynamically from `workspaces()` where
     `layer === "F2" || layer === "F3"` so new editor packages never escape
     linting.
   - Separate architecture rules from `editorTokenIgnores` so color-as-data
     files (`Model3DEditor.tsx`, `PreviewCompositor.tsx`, Sketch tools) still
     run `no-raw-mui` and all architecture checks.
   - Add custom AST rule `design-tokens/no-framework-imports` (covering static
     imports, re-exports, `import =`, dynamic `import()`, `require()`, and
     `import()` type queries — unlike core `no-restricted-imports`),
     `design-tokens/no-emotion-pragma`, `design-tokens/no-dynamic-sx`
     (recursive check covering nested functions, arrays, spreads, `slotProps.*.sx`,
     `*Sx`), `design-tokens/no-mui-class-selector` (`.Mui*`), and
     `design-tokens/no-static-inline-style` on every non-baselined `F2`/`F3`
     and `editor_host` file.
2. **[web/editor-boundaries.eslint.mjs](../../web/editor-boundaries.eslint.mjs):**
   - Resolve target paths rather than matching raw strings so relative
     `../timeline/...` and lazy `import(...)` cross-host edges are caught.
   - Cover `web/src/editor_host/<editor>/**`, `web/src/components/creative_canvas/**`,
     and `web/src/components/ui_primitives/**` (deriving `F3` names from
     `nodetool.layer === "F3"` so F0 `@nodetool-ai/image-editor` is never
     falsely flagged).
3. **Package CSS linter (`scripts/lint-package-css.mjs`, wired into `npm run lint`):**
   - Extends spacing, font-size, color, radius, and motion (+ required
     `@media (prefers-reduced-motion: reduce)` pairing) checks to
     `packages/{ui,canvas-stage,editor-kit,*-editor}/src/**/*.css` (discovered
     dynamically via `nodetool.layer`).
   - Enforces declared `@layer` membership (`nt.tokens`, `nt.components`,
     `nt.editors`, `nt.overrides`) on `F1`/`F2`/`F3` stylesheets while
     **exempting `FS`** (`packages/canvas-stage/src/stage.css` stays unlayered
     at source so hosts can wrap it with `@import ... layer(nt.stage)` without
     nested `nt.stage.nt.stage`). Uses a monotonic per-file CSS baseline
     (`scripts/package-css-baseline.json`) covering the 20 existing unlayered
     `timeline-editor` CSS files until Wave 0.5 wraps them.
   - Enforces `.nt-<package>-` selector prefixes, `--nt-*` token references
     (reserving `--nt-canvas-*`/`.nt-stage-*` for `FS`), zero bare global
     element resets, and flags duplicate CSS declaration blocks across editors.

### 4.3 CI Workflow Wiring and Synchronized Agent Documentation

- **CI workflows (`.github/workflows/quality-checks.yml`, `.github/workflows/editor-packed.yml`):**
  - The CI lint job in `quality-checks.yml` currently runs with
    `fetch-depth: 1`, so the PR adding `--base` must fetch the PR base commit
    (or pass `--base ${{ github.event.pull_request.base.sha }}` after
    `git fetch --no-tags --depth=1 origin <base-sha>` / sufficient history) so
    baseline anti-inflation fails closed on shallow clones and stacked PRs.
  - Add `scripts/audit-editor-decoupling.mjs`, `scripts/editor-architecture-baseline.json`,
    `scripts/package-css-baseline.json`, `scripts/migrate-*.mjs`,
    `scripts/build-package-css.mjs`, and `scripts/lint-package-css.mjs` to
    workflow path filters.
  - Run the Pi Roam browser and installed-plugin checks whenever `canvas-core`,
    `canvas-stage`, or `creative_canvas` change.
  - Upgrade [scripts/editor-packed-consumer.mjs](../../scripts/editor-packed-consumer.mjs)
    to use strict offline cache installs (never `--prefer-offline` registry
    fallback), assert computed CSS styles in dev and packed Chromium runs,
    compile every public package entry in an external TypeScript consumer, and
    enforce zero `@mui/*` or `@emotion/*` packages in installed `node_modules`
    and emitted Vite bundles at Wave 7.
- **Synchronized documentation updates:** In the same PR that activates each
  enforcement rule, update [AGENTS.md](../../AGENTS.md),
  [docs/DESIGN.md](../DESIGN.md),
  [web/src/components/ui_primitives/STRATEGY.md](../../web/src/components/ui_primitives/STRATEGY.md),
  [web/src/components/AGENTS.md](../../web/src/components/AGENTS.md), and
  [docs/editor-packages-design.md](../editor-packages-design.md) so guidance
  never contradicts active lint rules (for example replacing `sx={(theme) => selectableRowStyles(...)}`
  and `BoxProps` examples with the new styling hierarchy).

---

## 5. Phased Rollout Plan and Exit Criteria

Waves follow strict dependency order so every later wave builds on live tokens,
cascade layers, overlay coordination, and visual baselines. Two independent
parallel tracks (**Track P1** monolith decomposition and **Track P2** `web/`
drain) proceed concurrently without blocking the UI migration.

### Wave 0: Tooling, Rename-Aware Ratchet, CSS Linting, and Visual Baselines

**Scope:**
- Build `scripts/lib/editor-ast.mjs`, `scripts/audit-editor-decoupling.mjs`,
  `scripts/migrate-mui-to-ui.mjs`, `scripts/migrate-sx.mjs`,
  `scripts/migrate-host-to-package.mjs`, and `scripts/lint-package-css.mjs`
  with unit tests under `scripts/__tests__/`.
- Generate `scripts/editor-architecture-baseline.json` (with rename-aware move
  and `B1` `muiCoreBindings -> legacyUiImports` same-file transfer rules) and
  `scripts/package-css-baseline.json` (exempting `FS` `stage.css` from `@layer`
  membership and baselining the 20 existing `timeline-editor` CSS files until
  Wave 0.5).
- Wire fail-closed `--base` CI enforcement (updating `quality-checks.yml` to
  fetch the PR base commit alongside `fetch-depth: 1`), ESLint rules, and
  shim-independent wildcard-consumer scanning (including all 472
  test/mock/benchmark refs).
- Add Storybook coverage for `packages/ui` primitives (dark, light,
  soft-contrast, `small`/`default`/`large` text sizes) and capture
  deterministic Playwright visual baselines (every primitive, one screen per
  editor, plus node-canvas, Puck, Tabulator, and markdown surfaces, covering
  hover, `:focus-visible`, disabled, and reduced-motion).

**Exit criteria:**
- `node scripts/audit-editor-decoupling.mjs --check-baseline --base <sha>`
  passes with 0 regressions and 0 stale entries.
- Negative tests prove single-binding additions, mixed-import splits, dynamic
  `import()`/`import()` type queries, nested `sx` callbacks, `.Mui*`
  selectors, static `style={{}}` literals, excluded-file leaks, new packages,
  and baseline inflation all fail lint and CI, while valid `B1` transfers and
  rename moves pass.
- Visual baseline suite runs deterministically in Chromium.

### Wave 0.5: Token Source, Cascade Layer Order, CSS Build Pipeline, and Overlay Stack

**Scope:**
- Land `packages/ui/src/themes/tokenSource.ts` generating `web/src/styles/vars.css`
  and `packages/ui/src/styles/tokens.css`, aliasing `--nt-*` onto live MUI
  tokens keyed on `.dark`/`.light` during coexistence, separating token
  emission from global resets, and adding `--nt-focus-ring` plus `.nt-canvas-theme`.
- Land `@nodetool-ai/ui/layers.css`
  (`@layer reset, vendor, app, mui, nt.tokens, nt.stage, nt.components, nt.editors, nt.overrides;`),
  mount `StyledEngineProvider enableCssLayer` in `ThemeRoot` (and mount
  `ThemeRoot` in `web/.storybook/preview.tsx`), wrap web bare element resets in
  `@layer reset`, assign vendor CSS (React Flow, Puck, Tabulator, Prism,
  markdown) to `@layer vendor` and `web/src/styles/` class rules to `@layer app`
  (auditing intentional overrides and `!important` inversions), and replace the
  JS CSS import in `CreativeCanvas.tsx` with CSS
  `@import "@nodetool-ai/canvas-stage/styles.css" layer(nt.stage);`.
- Land `scripts/build-package-css.mjs`, `"sideEffects": ["**/*.css"]`, explicit
  `./styles.css` exports, `.css.d.ts` emission, and exact Jest CSS mappers in
  `web/jest.config.ts`.
- Land `OverlayStackProvider` (registering legacy `10000`–`20000` web modals
  and raw MUI passthroughs or starting the stack base at `20100+` until
  migrated) and `PortalContainerProvider`, wire all existing `packages/ui`
  overlays plus fullscreen `PreviewArea`, and preserve marketing iframe and
  headless `renderPage.ts` asset contracts.

**Exit criteria:**
- Visual baselines (including node-canvas, Puck, Tabulator, and markdown) show
  zero unintended diff across dark, light, soft-contrast, and text-size modes.
- Browser tests verify `@layer nt.editors` overrides on `@layer mui` and
  `@layer nt.components` under both insertion orders, first-paint theme
  switching, fullscreen volume popover visibility, a popover opened inside
  `TextEditorModal`, marketing iframe `/embed/timeline/` asset loading, and
  headless `renderPage.ts` single-module zero-CSS bundling.

### Wave 1: Complete `DECOUPLE-1` Enforcement and Peer/Singleton Hygiene

**Scope:**
- Activate production-source hard bans on retired shim directories (preserving
  521 test files and docs/licenses), `ui_primitives -> F3` imports, and
  misplaced `@types/*`/`@webgpu/types` or singleton runtime deps.
- Replace uniform `SHARED_PEERS` with the 4-part peer/singleton policy in
  `scripts/lib/editor-packages.mjs`, removing unused `zustand` peers from
  `audio-editor`, `document-editor`, and `model3d-editor` while preserving
  feature-required peers (`three`/`meshoptimizer` for Timeline 3D clips,
  `@fontsource/*` for `ui/fonts`).
- Add packed fixtures exercising lazy Timeline 3D clips, Monaco workers,
  Lexical plugins, and opt-in fonts.

**Exit criteria:**
- `npm run check:editor-boundaries -- --report --base <sha>`, `npm run lint`,
  and `npm run test:editor:packed` pass across all editors with duplicate
  singleton checks covering `three`, `meshoptimizer`, Monaco, and Lexical.

### Wave 2: Clean `F1` Facade, Material SVG Icons, and Zero Direct `@mui/*` in `F2`/`F3`

**Scope:**
- Add `@nodetool-ai/ui/icons` (Material Outlined inline SVGs via `createIcon`,
  narrow prop contract, full `F2`/`F3` + incoming host + `F1` glyph catalog,
  `type IconComponent`), `@nodetool-ai/ui/legacy` (`@deprecated` `useTheme`,
  `Theme`, `SxProps`), `EditorThemeScope`, `useBreakpointDown`, `useColorScheme`,
  `useDrawPalette`, and `withAlpha`.
- Fix the single `SystemCssProperties` call site in `sketch-editor`.
- Run `node scripts/migrate-mui-to-ui.mjs --write` across `F2`/`F3` (verifying
  every file via in-memory TS program and idempotency check).
- Migrate all Canvas2D/WebGPU/Monaco palette and `colorSchemes` readers to
  `useDrawPalette()` and `useColorScheme()`, and add missing thumbnail/batch
  media hooks to `@nodetool-ai/editor-kit/media`.

**Exit criteria:**
- Direct `@mui/*` core bindings in `F2`/`F3`: `0`.
- Direct `@mui/icons-material/*` bindings in `F2`/`F3`: `0`.
- Dead `@jsxImportSource @emotion/react` pragmas removed: all 13 verified files
  pass `react-jsx` typecheck (3 active consumers tracked for Waves 3–5).
- `npm run build:packages`, `npm run lint`, `npm run typecheck:web`, and
  `npm run test:editor:packed` pass.

### Wave 2.5: Migrate Stateless Layout and Text Primitives in `packages/ui`

**Scope:**
- Convert stateless `F1` primitives (`Box`, `FlexRow`, `FlexColumn`, `Stack`,
  `Text`, `Label`, `Caption`, `Divider`, `Surface`, `Card`, `Chip`,
  `StatusDot`, `Toolbar`, `EmptyState`, `LoadingSpinner`, `ProgressBar`) to
  semantic HTML + `@layer nt.components` `.nt-*` rules, routing through an
  Emotion wrapper only when a caller actually passes `sx`.
- Add semantic `F1` props and `data-nt-part="*"` hooks needed to replace `.Mui*`
  overrides (`Slider` `trackBackground`/`thumbColor`/`hideFill`, `TextInput`
  `density="micro"`/`align`, `ToggleGroup` `density="compact"`).

**Exit criteria:**
- Visual baselines pass with zero regressions, and browser cascade tests prove
  `@layer nt.editors` class overrides behave identically before and after
  primitive migration.

### Waves 3–5: Per-Editor Style Conversion, Extraction, Wildcard Removal, and Peer Drop

Execute editor by editor (combining `DECOUPLE-2`..`DECOUPLE-6`, Emotion/`sx`/`.Mui*`/slot
draining, and large view-file splitting in one pass per editor so view files
are never rewritten twice):

- **Wave 3 — Timeline (`DECOUPLE-2`, `DECOUPLE-3`):** Convert styles in
  extracted subsystems before or atomically with moves using
  `migrate-sx.mjs` + `migrate-mui-to-ui.mjs` + `migrate-host-to-package.mjs`,
  extract reusable layout body under a distinct name preserving
  `TimelineLayout.tsx`/`TimelineViewer.tsx` and keeping `vstBridge.ts` +
  `headless/renderPage.ts` in `F5`, resolve Lexical peers and remove `styled`
  in `transcript/`, move white-box tests into `packages/timeline-editor`,
  migrate all 693 wildcard refs (including 472 test/mock/benchmark refs) to
  public exports, remove broad Timeline subpath mappers from `web/jest.config.ts`,
  and delete all 4 `nodetool-dev` wildcard aliases.
- **Wave 4 — Storyboard, Document, Script, Sketch, JsScript, Creative Canvas (`DECOUPLE-4`, `DECOUPLE-5`, `DECOUPLE-6`):**
  Extract trapped UI with styles already converted, route `extractScript.ts`
  through F0 `@nodetool-ai/timeline/transcript`, clear all 33 sibling-host
  edges and 47 `creative_canvas -> editor_host/*` refs, move `inkCurve.ts` into
  `canvas-core`, and verify Pi Roam browser + installed-plugin CI checks.
- **Wave 5 — Final `F2`/`F3` Cleanup and Peer Drop:** Drain remaining Emotion
  `css` files, active pragmas, `packages/timeline-editor/tsconfig.json`'s
  `jsxImportSource`, `sx` attributes, `.Mui*` selectors, `slotProps.*.sx`,
  raw `muiReexports.ts` usages, `rawPortals`, and `@nodetool-ai/ui/legacy`
  imports to `0`. Scope `web/vite.config.ts`'s global Emotion JSX transform off
  `F2`/`F3`, and remove `@mui/*` and `@emotion/*` from all `F2`/`F3`
  `peerDependencies`.

**Exit criteria:**
- `scripts/editor-architecture-baseline.json` reaches `files: {}`,
  `tsconfigEmotion: []` across all `F2`/`F3` packages (and `0` wildcard,
  `0` cross-host, `0` Creative Canvas host refs).
- Every `F2`/`F3` package builds under standard `react-jsx` with zero MUI or
  Emotion peers and passes `npm run lint`, visual baselines, and
  `npm run test:editor:packed`.

### Wave 5.5: Extract `@nodetool-ai/ui-mui-compat` Before Wave 6 (`N1`)

**Scope:**
- Create the private `F5` support package `@nodetool-ai/ui-mui-compat` BEFORE
  Wave 6 begins migrating interactive primitives (`Button`, `Dialog`, etc.) to
  Base UI, moving `muiReexports.ts`, MUI `sx` / slot-prop compatibility
  wrappers, and web-only MUI theme helpers into it so `web/`'s remaining `sx`
  and MUI slot-prop callers stay covered continuously throughout Wave 6.

**Exit criteria:**
- `web/` and Electron build and pass visual/Playwright checks via
  `@nodetool-ai/ui` + `@nodetool-ai/ui-mui-compat` while `F2`/`F3` have zero
  references to `@nodetool-ai/ui-mui-compat`.

### Wave 6: Interactive Primitives on `@base-ui/react` and `F1` Icon Internals

**Scope:**
- Migrate interactive and overlay primitives inside `packages/ui` in small
  batches onto `@base-ui/react` (`Button`, `IconButton`, `Tooltip`, `Popover`,
  `Menu`, `ContextMenu`, `EditorMenu`, `Dialog`, `ConfirmDialog`, `TabGroup`,
  `SelectField`, `Autocomplete`, `LabeledSwitch`, `Checkbox`, `RadioSet`,
  `Slider`, `NodeSlider`, `CollapsibleSection`, `ScrollArea`, `NumberField`),
  all wired into `OverlayStackProvider` and `PortalContainerProvider`.
- Migrate the 80 direct `@mui/icons-material/*` imports inside `packages/ui/src/`
  to `@nodetool-ai/ui/icons`.

**Exit criteria:**
- Playwright overlay matrix passes for every batch: MUI-in-Base and Base-in-MUI
  nesting (paint order, single-layer `Escape`, Tab focus trap, outside-press
  consumption over canvas/timeline, focus restoration, ARIA tree, fullscreen
  top-layer portal, popover inside `TextEditorModal`).
- Visual parity baselines pass across dark, light, soft-contrast, text sizes,
  hover, `:focus-visible`, disabled, and reduced-motion.

### Wave 7: Remove MUI and Emotion from `@nodetool-ai/ui`

**Scope:**
- Finish moving `ThemeNodetool.tsx` MUI theme construction and `MuiCssBaseline`
  into `@nodetool-ai/ui-mui-compat` (created in Wave 5.5) for `web/` until
  Parallel Track P2 finishes draining `web/src/components/`.
- Reverse CSS variable alias direction so `@layer nt.tokens` defines `--nt-*`
  values directly (introducing `data-nt-scheme`/`data-nt-contrast`/`data-nt-text-size`),
  while `@nodetool-ai/ui-mui-compat` keeps legacy `--palette-*` vars alive for
  unmigrated `web/` screens.
- Remove `@mui/material`, `@mui/system`, `@mui/icons-material`,
  `@emotion/react`, and `@emotion/styled` from `packages/ui/package.json` and
  delete `@nodetool-ai/ui/legacy`.

**Exit criteria:**
- `packages/ui/package.json` declares zero `@mui/*` or `@emotion/*` peers or
  deps, and zero files in `packages/ui/dist/**/*.d.ts` reference `@mui` or
  `@emotion`.
- `npm run test:editor:packed` installs strictly offline with zero `@mui/*` or
  `@emotion/*` packages in `node_modules` or emitted bundles, compiles every
  public entry in a clean external TypeScript consumer, and passes Chromium
  computed-style + interactive checks.
- Web app and packaged Electron render cleanly using `@nodetool-ai/ui` +
  `@nodetool-ai/ui-mui-compat`.

### Independent Parallel Tracks

- **Track P1 — Store, Session, and Runtime Monolith Decomposition (`DECOUPLE-7`, `DECOUPLE-8`, `DECOUPLE-9`):**
  Splits `CanvasStage.tsx`, `document-client/src/session.ts`, the four editor
  stores (`TimelineStore`, `StoryboardStore`, `ScriptStore`, `JsScriptStore`),
  `AudioGraph.ts`, `WebGPURuntime.ts`, and FableSynth panels/`useRotaryControl`
  in parallel with Waves 2–7 against the canonical limits in §2.3 C. Large view
  monoliths (`Model3DEditor.tsx`, `PreviewCompositor.tsx`, `TracksRegion.tsx`)
  split in the same Wave 3–5 slice that converts their styles.
- **Track P2 — `web/` F5 Drain:** Maintains a separate `web/` ratchet draining
  `web/src/components/**` off `sx`, `@mui/icons-material`, and
  `@nodetool-ai/ui-mui-compat` until the compatibility package retires.

---

## 6. Review Disposition Map

Every finding from Opus review `#88` (`OPUS-1`..`OPUS-21`), Astra review `#101`
(`ASTRA-ARCH-1`..`ASTRA-ARCH-32`), and Opus closure sign-off `#105`
(`B1`–`B4`, `N1`–`N3`) is resolved in the sections above:

| Review ID | Resolution in this specification |
| --- | --- |
| `OPUS-1` | Moved token source and `--nt-*` coexistence aliases to Wave 0.5 (§1, Wave 0.5) |
| `OPUS-2`, `ASTRA-ARCH-18`, `B3` | Single cascade order `@layer reset, vendor, app, mui, nt.tokens, nt.stage, nt.components, nt.editors, nt.overrides`, `StyledEngineProvider enableCssLayer`, `ThemeRoot` in Storybook, vendor/app layer assignment + `!important` audit, node-canvas/Puck/Tabulator/markdown visual baselines, browser override test (§1, Waves 0 & 0.5) |
| `OPUS-3`, `ASTRA-ARCH-1`, `B1` | Baselined `web/src/editor_host/**` in Wave 0, rename-aware ratchet, same-file `muiCoreBindings -> legacyUiImports` transfer rule, pre-move/atomic style conversion, destination preflight audit (§3.1, §3.4, Waves 0 & 3–5) |
| `OPUS-4`, `ASTRA-ARCH-19`, `N1`, `N2` | Created `@nodetool-ai/ui-mui-compat` in Wave 5.5 before Wave 6 for `web/`/`Electron`, scoped Vite global Emotion JSX off migrated packages, aligned `data-nt-text-size` to `textSizes.ts`, unified Wave 7 naming, added Parallel Track P2 (§1, Waves 5.5 & 7, Track P2) |
| `OPUS-5`, `ASTRA-ARCH-16` | Added `muiClassSelectors`, `muiSlotProps`, `rawBarrelImports`, and `dist/**/*.d.ts` checks plus semantic `F1` props and `data-nt-part="*"` (§1, §2.1, Wave 2.5, Wave 7) |
| `OPUS-6`, `OPUS-20`, `ASTRA-ARCH-3` | Isolated transitional `useTheme`/`Theme`/`SxProps` in `@nodetool-ai/ui/legacy` (`@deprecated`), fixed single `SystemCssProperties` site, added `EditorThemeScope`, added `.d.ts` hygiene gate and per-binding splitting (§1, §2.2, §3.2, Wave 2) |
| `OPUS-7`, `ASTRA-ARCH-20`, `B4` | Replaced numeric overlay z-index with `OverlayStackProvider` registering legacy `10000`–`20000` web modals/passthroughs (or starting base at `20100+`), owning paint order, single-layer `Escape`, focus-trap/inertness handoff, press-consuming dismissal, and popover-inside-`TextEditorModal` test (§1, Wave 0.5, Wave 6) |
| `OPUS-8` | Consolidated `SHADOW`, `SPACING`, `BORDER_RADIUS`, `CONTROL`, `--nt-focus-ring`, and `Z_INDEX` into `tokenSource.ts` generating `vars.css` + `tokens.css`, decoupled resets from token emission (§1, Wave 0.5) |
| `OPUS-9`, `ASTRA-ARCH-4` | Separated icon glyph/type/prop inventory (including 105 host + 80 `F1` glyphs and `SvgIconComponent`), adopted Material Outlined SVGs via `createIcon` (deferring Lucide), narrow prop contract + `size` codemod (§1, §2.1–2.2, §3.2, Wave 2 & 6) |
| `OPUS-10`, `ASTRA-ARCH-26` | Added `useBreakpointDown("sm" \| "md" \| "lg")` from `BREAKPOINTS` and required `@media ` normalization + `matchMedia` subscription/SSR handling on any `useMediaQuery` helper (§1, §2.2, Wave 2) |
| `OPUS-11`, `B2` | Defined strict styling hierarchy, ratcheted static `style={{}}` literals, extended CSS token lints to packages with `scripts/package-css-baseline.json` (exempting unlayered `FS` `stage.css`), replaced `CreativeCanvas.tsx` JS CSS import with `@import ... layer(nt.stage)`, and synced `DESIGN.md`, `STRATEGY.md`, `web/src/components/AGENTS.md`, `editor-packages-design.md`, and `AGENTS.md` (§1, §4.2–4.3, Wave 0 & 0.5) |
| `OPUS-12`, `ASTRA-ARCH-11` | Added `scripts/migrate-sx.mjs` and recursive AST classification separating dynamic vs static `sx`, nested functions, arrays, spreads, `slotProps.*.sx`, and `*Sx` (§2.1, §3.3, §4.2) |
| `OPUS-13`, `ASTRA-ARCH-17` | Defined shared `scripts/build-package-css.mjs`, `"sideEffects": ["**/*.css"]`, explicit `./styles.css` exports + `.css.d.ts`, banned `F2`/`F3` side-effect CSS imports, exact Jest CSS mocks, and computed-style packed checks (§1, Wave 0.5) |
| `OPUS-14` | Renamed reactive helper to `useDrawPalette()`, covered both `theme.palette.*` and `theme.colorSchemes[mode].palette` readers via AST behavior classification, invalidated on scheme/contrast change (§1, §2.2, Wave 2) |
| `OPUS-15` | Keyed coexistence tokens strictly on `.dark`/`.light` classes (avoiding first-paint flash), preserved nested scope inheritance, deferred `data-nt-*` to Wave 7 (§1, Wave 0.5, Wave 7) |
| `OPUS-16` | Added `PortalContainerProvider` wrapping fullscreen `PreviewArea`, ratcheted raw `createPortal` in `F3`, added fullscreen Playwright check (§1, §2.1, Wave 0.5) |
| `OPUS-17`, `ASTRA-ARCH-29` | Kept `FS` (`stage.css` unlayered at source) and Pi Roam independent of `F1`, shipped opt-in `.nt-canvas-theme` bridge from `F1`, reserved `--nt-canvas-*`/`.nt-stage-*` for `FS`, kept `CreativeCanvasStore`/`CanvasToolbar` out of `F0`/`FS`, required Pi browser CI checks (§1, §2.3 B, §4.3, Wave 4) |
| `OPUS-18`, `ASTRA-ARCH-30` | Captured deterministic Playwright + Storybook visual baselines in Wave 0 (primitives, editors, node-canvas, Puck, Tabulator, markdown across dark, light, soft-contrast, text sizes, hover/`:focus-visible`/disabled/reduced-motion) and added `scripts/lint-package-css.mjs` (§4.2, Wave 0) |
| `OPUS-19` | Moved store/session monolith splits to Parallel Track P1 and paired view splits with Waves 3–5 style conversion (Waves 3–5, Track P1) |
| `OPUS-21`, `ASTRA-ARCH-25` | Updated inventory to reflect landed `DECOUPLE-1` work (#94/#100), linked live audit command, scoped shim ban to production source (preserving 521 test files and licenses), corrected marketing iframe description (Problem, §2.3 A, Wave 1) |
| `ASTRA-ARCH-2` | Added shim-independent wildcard consumer audit covering all 693 refs (including 469 `web/src` tests/mocks and 3 `web/tests` benchmarks), white-box test moves, and `web/jest.config.ts` cleanup (§2.3 A, §3.1, Wave 3) |
| `ASTRA-ARCH-5` | Corrected mechanical pragma target from 16 to 13, tracked the 3 active style-consumer files for Waves 3–5, and required `react-jsx` compile verification (§2.1–2.2, §3.2, Wave 2) |
| `ASTRA-ARCH-6`, `ASTRA-ARCH-7` | Replaced flat `SHARED_PEERS` with 4-part peer/singleton policy covering direct + feature-entry peers (`three`, `meshoptimizer`, Monaco, Lexical, `@fontsource/*`), `optionalDependencies`, installed tree/bundle duplicate checks, and feature packed fixtures (§1, §4.1, Wave 1) |
| `ASTRA-ARCH-8`, `N3` | Required explicit PR/parent `--base <sha>` with fetched base commit in `quality-checks.yml` (`fetch-depth: 1`), fail-closed `merge-base` resolution, one-time `--bootstrap-baseline`, and workflow path filter updates (§3.1, §4.3) |
| `ASTRA-ARCH-9` | Tracked per-file normalized bindings + edges, split dynamic/static style ratchets, decoupled architecture ESLint rules from `editorTokenIgnores`, derived globs from `nodetool.layer` (§3.1, §4.2) |
| `ASTRA-ARCH-10` | Shared universal AST dependency visitor (`scripts/lib/editor-ast.mjs`) across audit/boundary/ESLint (including dynamic `import()`, `require()`, type queries, mocks) and reserved `@base-ui/*`/icon/positioning libs for `F1` (§1, §3, §4.1–4.2) |
| `ASTRA-ARCH-12` | Upgraded `migrate-host-to-package.mjs` to compute strongly connected move sets, keep intra-move relative imports, preserve named/default/namespace/mock identity, detect `index.tsx`, and fail on ambiguity (§3.4) |
| `ASTRA-ARCH-13` | Replaced string path swaps with a per-symbol media/behavior migration table (`preferThumbnail` -> `thumbnail`, adding `useResolvedMedia`, `useResolvedMediaUris`, `MediaLocator` to `editor-kit/media`) and rejected unmapped `web/` imports (§3.4, Wave 2 & 4) |
| `ASTRA-ARCH-14` | Required manifest/peer/`tsconfig` reference updates per extraction, routed `extractScript.ts` through F0 `@nodetool-ai/timeline/transcript`, assigned `papaparse`/camera ownership, and defined Lexical peer + `styled` removal before moving `transcript/` (§2.3 B, §3.4, Waves 3–4) |
| `ASTRA-ARCH-15` | Failed preflight on occupied destinations, extracted Timeline workspace layout under a new module name preserving `TimelineLayout.tsx`/`TimelineViewer.tsx`, kept desktop `vstBridge.ts` in `F5` via `TimelineServices.vst` (§2.3 B, §3.4, Wave 3) |
| `ASTRA-ARCH-21` | Deferred Shadow DOM until Wave 7 (or required full per-root environment: `ownerDocument`, `shadowRoot`, shadow stylesheet injection, theme target, shadow-aware `StablePanelHost`, portal audit, two-widget isolation test) (§1) |
| `ASTRA-ARCH-22` | Resolved targets before owner assignment across all 33 sibling-host edges (31 static + 2 lazy), root bridging adapters, and 47 Creative Canvas refs, and derived `F3` from `nodetool.layer` so F0 `image-editor` is never misclassified (§2.3 A, §3.1, §4.2) |
| `ASTRA-ARCH-23` | Specified strict versioned baseline schema (no `0` counts, unknown-key rejection), bidirectional stale/deleted checks, set-compared `tsconfigEmotion`, scoped `--package` updates, resolved `tsconfig` inspection, and dev-vs-installed export parity (§3.1, §4.1) |
| `ASTRA-ARCH-24` | Switched codemods to UTF-16 string slicing, non-overlapping range checks, pre-write in-memory TS program semantic validation, idempotency verification, and atomic rollback (§3.2, §3.4) |
| `ASTRA-ARCH-27` | Upgraded `editor-packed-consumer.mjs` to strict offline cache install, zero MUI/Emotion installed-tree + emitted-bundle check at Wave 7, full-export external TS compile check, and computed-style + lazy-feature fixtures (§4.3, Wave 7) |
| `ASTRA-ARCH-28` | Defined distinct asset contracts for web/Electron, marketing iframe (`/embed/timeline/` font rewriting), and headless `renderPage.ts` (kept in `F5` with single-module zero-CSS smoke test) (§1, Wave 0.5) |
| `ASTRA-ARCH-31` | Unified §2.3 C into one canonical target table (correcting `CanvasStage.tsx` to 2,832L) with exact per-file entry and slice limits enforced by the audit (§2.3 C, §3.1, Track P1) |
| `ASTRA-ARCH-32` | Preserved FableSynth's specialized modulation/routing/context-menu `SynthKnob` adapter over a shared `useRotaryControl` hook with full interaction tests (§2.3 C, Track P1) |
