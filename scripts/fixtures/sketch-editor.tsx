import { createRoot } from "react-dom/client";

import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  createDefaultDocument,
  createSketchInstance,
  runMagicWandSelectionAsync,
  SketchEditor,
  type SketchInstance
} from "@nodetool-ai/sketch-editor";
import { ThemeNodetool, ThemeRoot } from "@nodetool-ai/ui";

const id = "0123456789abcdef0123456789abcdef";
const sketch = createDefaultDocument(48, 32);
const layerId = sketch.layers[0].id;
const host = createMemoryHost({ documents: [
  { id, kind: "image_document", document: { sketch, layerBindings: [] } }
] });
const surface = document.body.appendChild(document.createElement("main"));
surface.style.height = "95vh";
const root = createRoot(surface);

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const end = performance.now() + 8000;
  while (!condition()) {
    if (performance.now() > end) {
      throw new Error(description + " " + surface.textContent?.slice(0, 100));
    }
    await new Promise(requestAnimationFrame);
  }
}

async function mount(instance: SketchInstance, language: string): Promise<void> {
  root.render(
    <ThemeRoot theme={ThemeNodetool}>
      <SketchEditor key={language} instance={instance} host={host} documentId={id} language={language} />
    </ThemeRoot>
  );
  await waitFor(
    () => !!surface.querySelector("canvas") && !!instance.canvasRef.getState().applyLayerRasterOp,
    "The packaged sketch did not mount"
  );
}

try {
  const first = createSketchInstance();
  await mount(first, "en");
  const mask = await runMagicWandSelectionAsync({
    rgba: new Uint8ClampedArray([18, 120, 196, 255, 0, 0, 0, 255]), width: 2, height: 1,
    seedX: 0, seedY: 0, tolerance: 0, contiguous: true
  });
  if (!mask[0] || mask[1]) {
    throw new Error("The selection worker returned an incorrect mask");
  }
  first.canvasRef.getState().applyLayerRasterOp!(layerId, "Paint", (canvas) => {
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#1278c4";
    context.fillRect(0, 0, canvas.width, canvas.height);
  });
  first.editor.getState().renameLayer(layerId, "Clouds");
  first.session.getState().upsertBinding({
    layerId, kind: "text-to-image", prompt: "clouds", status: "draft", versions: []
  });
  const session = first.live!;
  await session.flush();
  await session.undo();
  if (first.editor.getState().document.layers[0].name === "Clouds") {
    throw new Error("Shared sketch undo did not restore the layer");
  }
  await session.redo();
  await session.checkpoint();

  const reopened = createSketchInstance();
  await mount(reopened, "de");
  await waitFor(() => {
    const pixel = reopened.canvasRef.getState().sampleColor?.(layerId, 20, 10);
    return pixel?.b === 196 && pixel.r === 18 && pixel.g === 120;
  }, "Reopened layer lost pixel data");
  if (reopened.editor.getState().document.layers[0].name !== "Clouds" ||
      reopened.session.getState().bindings[layerId]?.prompt !== "clouds" ||
      host.errors.length || host.notifications.some(({ severity }) => severity === "error")) {
    throw new Error("Layer metadata or generated binding failed to round-trip");
  }
} finally {
  root.unmount();
  host.dispose();
}
document.body.dataset.ready = "true";
