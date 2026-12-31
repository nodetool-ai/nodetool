import { describe, expect, it, vi } from "vitest";

import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { decodeSketchLayerData, encodeSketchLayerData } from "@nodetool-ai/protocol/api-schemas/sketch.js";

import { attachSketch, type SketchAttachmentOptions } from "../src/attachSketch.js";
import { createSketchInstance } from "../src/stores/SketchInstance.js";
import { createDefaultDocument } from "../src/components/types/index.js";

const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+p5VNhAAAAABJRU5ErkJggg==";
const bounds = { x: 2, y: 1, width: 1, height: 1 };
const id = "1".repeat(32);
const otherId = "2".repeat(32);

function seed(documentId: string) {
  const sketch = createDefaultDocument(8, 8);
  sketch.layers[0].data = encodeSketchLayerData(pixel, bounds);
  return { id: documentId, kind: "image_document" as const, document: { sketch, layerBindings: [] } };
}

describe("attached sketch instances", () => {
  it("can resolve an external title and a binding on the same layer independently", async () => {
    const host = createMemoryHost({ documents: [seed(id)] });
    const local = createSketchInstance();
    const external = createSketchInstance();
    const onConflicts = vi.fn<NonNullable<SketchAttachmentOptions["onConflicts"]>>();
    const reader = attachSketch(local, host, id, { onConflicts });
    const writer = attachSketch(external, host, id);
    try {
      await Promise.all([reader.ready, writer.ready]);
      const layerId = local.editor.getState().document.layers[0].id;
      const setBinding = (view: typeof local, prompt: string) => view.session.getState().upsertBinding({
        layerId, kind: "text-to-image", prompt, status: "draft", versions: []
      });
      setBinding(external, "Original prompt");
      await writer.flush();
      await vi.waitFor(() => expect(local.session.getState().bindings[layerId]?.prompt).toBe("Original prompt"));
      local.editor.getState().renameLayer(layerId, "Local title");
      setBinding(local, "Local prompt");
      external.editor.getState().renameLayer(layerId, "Remote title");
      setBinding(external, "Remote prompt");
      await writer.flush();
      await vi.waitFor(() => expect(onConflicts).toHaveBeenCalled());
      const [offers, actions] = onConflicts.mock.lastCall!;
      expect(offers.map((offer) => offer.unit.kind)).toEqual(["layer", "binding"]);
      expect(offers[0].unit.id).not.toBe(offers[1].unit.id);
      actions.onAccept(offers[0].unit.id);
      await expect(reader.flush()).rejects.toThrow(/conflict/i);
      actions.onDiscard(offers[1].unit.id);
      await reader.flush();
      expect(local.editor.getState().document.layers[0].name).toBe("Remote title");
      await vi.waitFor(() => expect(external.session.getState().bindings[layerId]?.prompt).toBe("Local prompt"));
    } finally {
      reader.dispose();
      writer.dispose();
      host.dispose();
    }
  });

  it.each(["callback", "headless"])("preserves the external layer chosen by the %s client", async (mode) => {
    const host = createMemoryHost({ documents: [seed(id)] });
    const local = createSketchInstance();
    const external = createSketchInstance();
    const reader = attachSketch(local, host, id, mode === "headless" ? undefined : {
      onConflicts(conflicts, actions) {
        for (const offer of conflicts) {
          actions.onAccept(offer.unit.id);
        }
      }
    });
    const writer = attachSketch(external, host, id);
    try {
      await Promise.all([reader.ready, writer.ready]);
      const layerId = local.editor.getState().document.layers[0].id;
      local.editor.getState().renameLayer(layerId, "Local");
      external.editor.getState().renameLayer(layerId, "Remote");
      await writer.flush();
      if (mode === "headless") {
        await vi.waitFor(() => expect(local.session.getState().hasConflict).toBe(true));
        for (const offer of reader.getConflicts()) {
          reader.resolveConflict(offer.unit.id, "accept");
        }
      }
      await vi.waitFor(() => expect(local.editor.getState().document.layers[0].name).toBe("Remote"));
      await reader.flush();
      expect(external.editor.getState().document.layers[0].name).toBe("Remote");
    } finally {
      reader.dispose();
      writer.dispose();
      host.dispose();
    }
  });

  it("holds a conflicting layer until the user chooses the external value or keeps their edit", async () => {
    const host = createMemoryHost({ documents: [seed(id)] });
    const local = createSketchInstance();
    const external = createSketchInstance();
    const onConflicts = vi.fn();
    const reader = attachSketch(local, host, id, { onConflicts });
    const writer = attachSketch(external, host, id);
    try {
      await Promise.all([reader.ready, writer.ready]);
      const layerId = local.editor.getState().document.layers[0].id;
      local.editor.getState().renameLayer(layerId, "Local title");
      external.editor.getState().renameLayer(layerId, "Remote title");
      await writer.flush();
      await vi.waitFor(() => expect(onConflicts).toHaveBeenCalled());
      expect(local.editor.getState().document.layers[0].name).toBe("Local title");
      await expect(reader.flush()).rejects.toThrow(/conflict/i);
      expect(external.editor.getState().document.layers[0].name).toBe("Remote title");
      onConflicts.mock.lastCall?.[1].onAccept(layerId);
      await reader.flush();
      expect(local.editor.getState().document.layers[0].name).toBe("Remote title");
      local.editor.getState().renameLayer(layerId, "Mine");
      external.editor.getState().renameLayer(layerId, "Theirs");
      await writer.flush();
      await vi.waitFor(() => expect(onConflicts).toHaveBeenCalledTimes(2));
      onConflicts.mock.lastCall?.[1].onDiscard(layerId);
      await reader.flush();
      await vi.waitFor(() => expect(external.editor.getState().document.layers[0].name).toBe("Mine"));
    } finally {
      reader.dispose();
      writer.dispose();
      host.dispose();
    }
  });

  it("persists raster layers and generation bindings, remote metadata, undo and checkpoint through Extras", async () => {
    const host = createMemoryHost({ documents: [seed(id)] });
    const first = createSketchInstance();
    const writer = attachSketch(first, host, id);
    const second = createSketchInstance();
    const reader = attachSketch(second, host, id);
    await Promise.all([writer.ready, reader.ready]);
    expect(writer.editingInstance).not.toBe(reader.editingInstance);
    const layerId = first.editor.getState().document.layers[0].id;
    const remote = () => second.editor.getState().document.layers[0];
    first.editor.getState().renameLayer(layerId, "Clouds");
    first.session.getState().upsertBinding({
      layerId, kind: "text-to-image", prompt: "clouds", status: "draft", versions: []
    });
    await writer.flush();
    await vi.waitFor(() => expect(remote().name).toBe("Clouds"));
    expect(second.session.getState().bindings[layerId].prompt).toBe("clouds");
    second.editor.getState().setLayerOpacity(layerId, 0.4);
    await reader.flush();
    await vi.waitFor(() => expect(first.editor.getState().document.layers[0].opacity).toBe(0.4));
    await reader.undo();
    expect(remote().opacity).toBe(1);
    await reader.redo();
    expect(remote().opacity).toBe(0.4);
    await reader.checkpoint();
    reader.dispose();
    writer.dispose();
    const reopened = createSketchInstance();
    const session = attachSketch(reopened, host, id);
    await session.ready;
    expect(reopened.editor.getState().document.layers[0]).toMatchObject({
      id: layerId, name: "Clouds", opacity: 0.4, data: encodeSketchLayerData(pixel, bounds)
    });
    expect(reopened.session.getState().bindings[layerId].prompt).toBe("clouds");
    session.dispose();
    host.dispose();
  });

  it("keeps a large upload and edits made while it waits on the originating canvas", async () => {
    const host = createMemoryHost({ documents: [seed(id), seed(otherId)] });
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const upload = host.media.upload;
    const uploads = vi.spyOn(host.media, "upload").mockImplementation(async (...args) => {
      started.resolve();
      await gate.promise;
      return upload(...args);
    });
    const first = createSketchInstance();
    const firstSession = attachSketch(first, host, id);
    await firstSession.ready;
    const layerId = first.editor.getState().document.layers[0].id;
    const large = pixel.slice(0, -2) + "AAAA".repeat(750_000) + "==";
    first.editor.getState().updateLayerData(layerId, encodeSketchLayerData(large, bounds));
    const saving = firstSession.flush();
    await started.promise;
    const second = createSketchInstance();
    const secondSession = attachSketch(second, host, otherId);
    await secondSession.ready;
    const otherLayerId = second.editor.getState().document.layers[0].id;
    second.editor.getState().renameLayer(otherLayerId, "Moon");
    first.editor.getState().renameLayer(layerId, "Clouds");
    gate.resolve();
    await saving;
    await Promise.all([firstSession.checkpoint(), secondSession.checkpoint()]);
    expect(uploads).toHaveBeenCalledTimes(1);
    const row = await host.documents.getSnapshot<ReturnType<typeof seed>["document"]>({
      kind: "image_document", id, userId: host.userId
    });
    const saved = row.document.sketch.layers[0];
    expect(saved).toMatchObject({ name: "Clouds", id: layerId });
    const decoded = decodeSketchLayerData(saved.data, 8, 8);
    expect(decoded.bounds).toEqual(bounds);
    expect(decoded.image).toMatch(/^asset:\/\/[a-f0-9]{32}$/);
    const bytes = await host.media.readBytes(decoded.image!);
    expect(bytes.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    expect(second.editor.getState().document.layers[0]).toMatchObject({
      id: otherLayerId, name: "Moon", data: encodeSketchLayerData(pixel, bounds)
    });
    firstSession.dispose();
    secondSession.dispose();
    host.dispose();
  });
});
