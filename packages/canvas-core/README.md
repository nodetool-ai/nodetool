# Creative Canvas core

`@nodetool-ai/canvas-core` provides geometry, placement and document edits for
the [web canvas](../../web/src/components/creative_canvas/CreativeCanvasStore.ts)
and the [Pi Roam board](../../plugins/pi-roam-canvas/board/geometry.ts).
The host owns storage, ID allocation, undo history, media and permissions.
The core compiles against the ECMAScript standard library alone.

Use `@nodetool-ai/canvas-core/layout` for rectangles and placement, and
`@nodetool-ai/canvas-core/gestures` for drag and stroke calculations. Both
accept plain coordinates. The Pi board imports only these modules. Hosts
that own a NodeTool canvas document can also use `/commands` and `/document`.

## Edit a web canvas

Allocate IDs in the host before applying a command. Replaying a command on
the same input then produces the same item IDs and tags.

```ts
import { applyCanvasCommand, emptyDocument } from "@nodetool-ai/canvas-core";

const board = emptyDocument("study");
const marked = applyCanvasCommand(board, {
  type: "ink",
  id: "mark",
  points: [[10, 30], [20, 15], [40, 35]]
});
```

A successful command returns a new document with one revision increment.
A no-op returns the original object. Use `planCanvasCommand` when the host
already commits revisions and history.

## Move cards in Pi Roam

Project each card to a `CanvasBox` with its ID, bounds and type. At pointer
down, call `beginCanvasDrag(boxes, selectedIds)` and keep the original cards
and versions. Pass absolute targets for the dragged cards to
`resolveCanvasDrag(drag, targets)` on each move. It also moves cards inside a
dragged frame. The [Pi adapter](../../plugins/pi-roam-canvas/board/changes.ts)
updates positions on the original cards and submits one version-checked edit.

Check the [Pi limits](../../plugins/pi-roam-canvas/contract.ts) before saving.
A board holds up to 1,000 cards. A single edit can change up to 64 cards,
including those carried by a frame. Keep an oversized edit local and ask for
a smaller selection. Splitting it across requests loses atomicity.

## Document formats

The [web file](../../web/src/components/creative_canvas/canvasPersistence.ts)
stores a graph of items, parent-relative offsets, relationships, linked
resources and generation history. Images refer to media stored separately.
Pi stores flat cards with stacking order, versions and board-local media IDs.
Its free arrows and normalized strokes differ from web annotations and ink.
Use the shared geometry for editing. A projection to boxes discards content
and cannot round-trip either format.
