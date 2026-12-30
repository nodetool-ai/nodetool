import { createRoot } from "react-dom/client";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  Model3DEditor,
  type Model3DToolHandler
} from "@nodetool-ai/model3d-editor";
import {
  buildModel3dSceneFromGltf,
  parseModel3D,
  serializeModel3D,
  type GltfJson
} from "@nodetool-ai/model3d";
import { ThemeRoot } from "@nodetool-ai/ui";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";

const id = "0123456789abcdef0123456789abcdef";
const bin = new Uint8Array(
  new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer
);
const json: GltfJson = {
  asset: { version: "2.0" },
  scenes: [{ nodes: [0] }],
  nodes: [
    { name: "Marker", mesh: 0, extras: { nodetool_id: "marker", keep: "yes" } }
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  buffers: [{ byteLength: bin.byteLength }],
  bufferViews: [{ buffer: 0, byteLength: bin.byteLength }],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 3,
      type: "VEC3",
      min: [0, 0, 0],
      max: [1, 1, 0]
    }
  ]
};
const host = createMemoryHost({
  documents: [
    {
      kind: "model3d",
      id,
      document: { id, scene: buildModel3dSceneFromGltf(json) },
      fileBytes: serializeModel3D({ format: "glb", bin, json })
    }
  ]
});
const main = document.body.appendChild(document.createElement("main"));
main.style.height = "95vh";
const root = createRoot(main);
let editor: Model3DToolHandler | undefined;
let saved = false;
let dirty = false;
async function until(
  predicate: () => boolean,
  operation: string
): Promise<void> {
  const start = performance.now();
  while (performance.now() - start < 12000) {
    if (host.errors.length) {
      throw host.errors[0].error;
    }
    if (predicate()) {
      return;
    }
    await new Promise(requestAnimationFrame);
  }
  throw new Error(`${operation} timed out. ${main.textContent?.slice(0, 200)}`);
}

try {
  root.render(
    <ThemeRoot theme={ThemeNodetool}>
      <Model3DEditor
        host={host}
        documentId={id}
        name="marker.glb"
        onSaved={() => {
          saved = true;
        }}
        onDirtyChange={(next) => {
          dirty = next;
        }}
        slots={{
          registerAgent(handler) {
            editor = handler;
            return () => {
              editor = undefined;
            };
          }
        }}
      />
    </ThemeRoot>
  );
  await until(
    () => Boolean(editor?.listScene().length && main.querySelector("canvas")),
    "Load model"
  );
  if (!editor) {
    throw new Error("Missing registered model controls");
  }
  editor.setTransform("marker", { position: [1, 2, 3] });
  editor.undo();
  if (editor.getObject("marker").position[0] !== 0) {
    throw new Error("Transform undo lost the original position");
  }
  editor.redo();
  await until(() => dirty, "Edit model");
  main
    .querySelector(".model-3d-editor")
    ?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true })
    );
  await until(() => saved && !dirty, "Save model");
  const bytes = new Uint8Array(await host.media.readBytes(`asset://${id}`));
  const reopened = parseModel3D(bytes);
  const node = reopened.json.nodes?.[0];
  if (
    node?.translation?.[0] !== 1 ||
    node.extras?.keep !== "yes" ||
    reopened.bin?.length !== bin.length ||
    !bin.every((value, i) => value === reopened.bin?.[i])
  ) {
    throw new Error(
      "The edited GLB did not preserve its node or vertex buffer"
    );
  }
} finally {
  root.unmount();
  host.dispose();
}
if (editor) {
  throw new Error("The editor did not release its tool handler");
}
document.body.dataset.ready = "true";
