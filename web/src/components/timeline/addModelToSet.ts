/**
 * Add a library model to a 3D clip's set: both glTF files are merged with the
 * same `add_model` operation `edit_model3d` runs, and the set is written back
 * under its own asset id, so every clip filming it draws the model.
 */

import {
  applyOperation,
  MIME_FOR_FORMAT,
  parseModel3D,
  serializeModel3D,
  type Model3DSceneObject,
  type Vec3
} from "@nodetool-ai/model3d";

export interface MergedSet {
  bytes: Uint8Array;
  contentType: string;
  object: Model3DSceneObject | null;
}

/** "Chair.final.glb" → "Chair.final". */
export const modelObjectName = (fileName: string): string =>
  fileName.replace(/\.(glb|gltf)$/i, "").trim() || "Model";

/**
 * The set with the model added as one object whose bottom center stands at
 * `position`. Throws `Model3DParseError` or `Model3DOperationError` with a
 * message fit to show, for example for a `.gltf` whose buffers are separate
 * files.
 */
export function mergeModelIntoSet(
  setBytes: Uint8Array,
  modelBytes: Uint8Array,
  modelName: string,
  position: Vec3
): MergedSet {
  const set = parseModel3D(setBytes);
  const model = parseModel3D(modelBytes);
  const { object } = applyOperation(
    set,
    {
      op: "add_model",
      model: "picked",
      name: modelObjectName(modelName),
      position
    },
    { models: new Map([["picked", model]]) }
  );
  return {
    bytes: serializeModel3D(set),
    contentType: MIME_FOR_FORMAT[set.format],
    object
  };
}

/**
 * Where a new model stands: on the ground under the point the camera looks
 * at, so it lands in the shot. An orbit or scene camera has no such point and
 * the model goes to the origin.
 */
export const groundPointUnder = (target: readonly number[] | null): Vec3 =>
  target ? [target[0], 0, target[2]] : [0, 0, 0];
