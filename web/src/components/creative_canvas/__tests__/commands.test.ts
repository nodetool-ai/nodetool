import { applyCanvasCommand, type CanvasCommand } from "@nodetool-ai/canvas-core";
import {
  createCreativeCanvasStore,
  emptyDocument,
  serializeDocument
} from "../CreativeCanvasStore";

it("applies the portable command stream in one undo step per change", () => {
  const initial = emptyDocument("shared");
  const first = createCreativeCanvasStore(initial);
  const second = createCreativeCanvasStore(initial);
  const commands: CanvasCommand[] = [
    { type: "place", item: {
      id: "image", type: "image", mediaKey: "asset", createdBy: "agent",
      x: 10, y: 30, width: 120, height: 100
    } },
    { type: "pin", id: "note", parentId: "image", at: { x: 60, y: 40 } },
    { type: "group", id: "group", ids: ["image"] },
    { type: "move", ids: ["group"], dx: 100, dy: 20 },
    { type: "ink", id: "ink", points: [[130, 70], [141, 80]] }
  ];
  let document = initial;
  for (const command of commands) {
    document = applyCanvasCommand(document, command);
    expect(first.getState().runCommand(command)).toBe(true);
    expect(serializeDocument(first.getState())).toMatchObject({
      items: document.items,
      relationships: document.relationships,
      tags: document.tags,
      revision: document.revision
    });
  }
  expect(first.getState().itemsById.ink).toMatchObject({ parentId: "image" });
  expect(first.getState().runCommand(commands[0])).toBe(false);
  expect(first.getState().past).toHaveLength(commands.length);
  first.getState().undo();
  expect(first.getState().itemsById.ink).toBeUndefined();
  first.getState().undo();
  expect(first.getState().itemsById.image.x).toBe(10);
  first.getState().redo();
  expect(first.getState().itemsById.image.x).toBe(110);
  expect(second.getState().items).toHaveLength(0);
});
