# `@nodetool-ai/canvas-stage`

Headless React infinite canvas stage, interaction engine, and core item specs
shared between NodeTool Web Creative Canvas and the Pi Roam Canvas plugin.

## Layer contract (`FS`)

- Runtime dependencies: `@nodetool-ai/canvas-core` only.
- Peer dependencies: `react` only (non-optional).
- No UI framework, router, network, or Node runtime imports.
- Plain prefixed CSS (`@nodetool-ai/canvas-stage/styles.css`) themed through
  `--nt-canvas-*` CSS custom properties with `isolation: isolate` on
  `.nt-stage-root`.

## Exports

- `@nodetool-ai/canvas-stage`: `<CanvasStage>`, `useStageItems`,
  `useStageCamera`, `useStageKeyboard`, `createCoreItemSpecs`, and all stage
  contract types.
- `@nodetool-ai/canvas-stage/items`: `createCoreItemSpecs` and core item data
  types (`CoreNoteData`, `CoreTextData`, `CoreFrameData`, `CoreImageData`,
  `CoreInkData`, `CoreArrowData`).
- `@nodetool-ai/canvas-stage/styles.css`: plain prefixed stage stylesheet.
