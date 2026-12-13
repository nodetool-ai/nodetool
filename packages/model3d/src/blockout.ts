/**
 * A blockout set: an empty glTF scene with one ground plane at the origin, so
 * the first frame a camera films shows a floor and a horizon instead of
 * nothing. The web timeline builds the bytes in the browser, and the server's
 * `timeline.blockout.createSet` runs the same operations through
 * `create_model3d` for the native timeline.
 */

import type { Model3DOperation } from "./operations.js";

/** Edge length of the square ground plane, metres. */
export const BLOCKOUT_SET_GROUND_SIZE = 12;

/** The name of a set's ground plane. */
export const BLOCKOUT_SET_GROUND_NAME = "Ground";

/**
 * The operations that turn an empty scene into a new set. The plane is 2
 * units wide and lies in its own XY, so it is scaled by half the ground size.
 */
export function blockoutSetOperations(): Model3DOperation[] {
  const half = BLOCKOUT_SET_GROUND_SIZE / 2;
  return [
    { op: "add_object", kind: "plane", name: BLOCKOUT_SET_GROUND_NAME },
    { op: "set_transform", target: BLOCKOUT_SET_GROUND_NAME, scale: [half, half, 1] }
  ];
}

/** "Chair.final.glb" → "Chair.final": the object name a library model gets in a set. */
export const modelObjectName = (fileName: string): string =>
  fileName.replace(/\.(glb|gltf)$/i, "").trim() || "Model";
