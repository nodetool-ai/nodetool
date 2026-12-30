import type { Object3D } from "three";
import {
  listObjectIds,
  parseModel3D,
  serializeModel3D
} from "@nodetool-ai/model3d";
import { OBJECT_ID_EXTRA } from "./sceneOps.js";

/** Patch only the edited node transforms, retaining untouched GLB data and extensions. */
export function sourceTransforms(
  bytes: Uint8Array,
  root: Object3D,
  targets: ReadonlySet<string>
): Blob {
  const file = parseModel3D(bytes);
  const nodes = file.json.nodes ?? [];
  const lookup = new Map(listObjectIds(nodes).map((id, i) => [id, nodes[i]]));
  let patched = 0;
  root.traverse((object) => {
    if (!targets.has(object.uuid)) {
      return;
    }
    const node = lookup.get(object.userData[OBJECT_ID_EXTRA]);
    if (!node) {
      return;
    }
    delete node.matrix;
    node.translation = object.position.toArray();
    node.rotation = object.quaternion.toArray();
    node.scale = object.scale.toArray();
    patched += 1;
  });
  if (patched !== targets.size) {
    throw new Error("An edited object no longer matches the original model.");
  }
  return new Blob([new Uint8Array(serializeModel3D(file))], {
    type: file.format === "glb" ? "model/gltf-binary" : "model/gltf+json"
  });
}
