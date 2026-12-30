import { listScene, selectedId } from "./scene.js";
import type { GltfJson } from "./gltf.js";

export interface Model3dSceneObjectRecord extends Record<string, unknown> {
  readonly id: string;
  readonly uuid: string;
  readonly name: string;
  readonly kind: string;
  readonly type: string;
  readonly visible: boolean;
  readonly position: [number, number, number];
  readonly rotation: [number, number, number];
  readonly scale: [number, number, number];
  readonly parentUuid: string | null;
}

export interface Model3dSceneMetadata extends Record<string, unknown> {
  readonly version: 1;
  readonly objects: Model3dSceneObjectRecord[];
  readonly selectedTarget: string | null;
}

/** Convert a parsed glTF 2.0 JSON document into the canonical `metadata.scene` envelope. */
export function buildModel3dSceneFromGltf(
  json: GltfJson
): Model3dSceneMetadata {
  const objects: Model3dSceneObjectRecord[] = listScene(json).map((obj) => ({
    ...obj,
    id: obj.uuid,
    uuid: obj.uuid,
    kind: obj.type,
    ...(obj.materialColor !== undefined && { color: obj.materialColor })
  }));
  return {
    version: 1,
    objects,
    selectedTarget: selectedId(json)
  };
}
