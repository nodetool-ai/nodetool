import { expect } from "vitest";

import type { MemoryHost } from "@nodetool-ai/editor-host-memory";
import type { ServerHost } from "@nodetool-ai/editor-host-server";
import { attachSketch, createSketchInstance } from "@nodetool-ai/sketch-editor/session";

/** Both transports must preserve canvas pixels, bindings and shared history. */
export async function exerciseSketchEditor(host: ServerHost | MemoryHost, id: string) {
  const instance = createSketchInstance();
  const first = attachSketch(instance, host, id);
  try {
    await first.ready;
    const revisions = [first.getConfirmedRevision()];
    const layerId = instance.editor.getState().document.layers[0].id;
    const readLayer = () => instance.editor.getState().document.layers[0];
    const pixels = readLayer().data;
    instance.editor.getState().renameLayer(layerId, "Clouds");
    instance.session.getState().upsertBinding({
      kind: "text-to-image", layerId, prompt: "clouds", status: "draft", versions: []
    });
    await first.flush();
    revisions.push(first.getConfirmedRevision());
    await host.documents.applyOp({
      id, kind: "image_document", userId: host.userId ?? "current",
      editingInstance: "a".repeat(32), mutationId: "b".repeat(32),
      expectedRevision: first.getConfirmedRevision(),
      op: { op: "setLayerOpacity", layerId, opacity: 0.6 }
    });
    await first.reconcile();
    expect(readLayer().opacity).toBe(0.6);
    revisions.push(first.getConfirmedRevision());
    await first.undo();
    expect(readLayer().opacity).toBe(1);
    revisions.push(first.getConfirmedRevision());
    await first.redo();
    revisions.push(first.getConfirmedRevision());
    await first.checkpoint();
    first.dispose();

    const reopened = createSketchInstance();
    const next = attachSketch(reopened, host, id);
    try {
      await next.ready;
      revisions.push(next.getConfirmedRevision());
      expect(revisions.map((revision) => revision - revisions[0])).toEqual([0, 1, 2, 3, 4, 4]);
      expect(reopened.session.getState().bindings[layerId].prompt).toBe("clouds");
      const layer = reopened.editor.getState().document.layers[0];
      expect(layer).toMatchObject({ name: "Clouds", opacity: 0.6, data: pixels });
      const { undoDepth, redoDepth, canUndo, canRedo } = next.getHistory();
      return { layer, revisions, undoDepth, redoDepth, canUndo, canRedo };
    } finally {
      next.dispose();
    }
  } finally {
    first.dispose();
  }
}
