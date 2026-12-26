/**
 * The static check behind `validate_model3d`: what a reader can decide about a
 * glTF document without rendering it.
 *
 * Errors are documents a viewer would reject or a scene operation would
 * stumble over — a node index nothing resolves, a mesh reading an accessor the
 * file lacks, a hierarchy that loops. Warnings are documents that load but read
 * wrong: an empty scene, an unlit one, duplicate names the "uuid or name"
 * addressing cannot tell apart.
 */

import type { GltfJson } from "./gltf.js";
import {
  FIGURE_EXTRA,
  FIGURE_JOINTS,
  FIGURE_PART_EXTRA,
  isAnyFigureJoint,
  isFigureJoint
} from "./figure.js";
import { listScene } from "./scene.js";

export type Model3DIssueSeverity = "error" | "warning";

export interface Model3DIssue {
  severity: Model3DIssueSeverity;
  message: string;
  /** Where the issue sits, e.g. `nodes[3]` or `meshes[0].primitives[1]`. */
  path?: string;
}

export interface Model3DValidation {
  ok: boolean;
  errors: Model3DIssue[];
  warnings: Model3DIssue[];
  objectCount: number;
}

const LIGHTS_EXTENSION = "KHR_lights_punctual";

/** Components per element for each accessor type. */
const ACCESSOR_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16
};

/** Bytes per component for each glTF component type. */
const COMPONENT_BYTES: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4
};

/**
 * Required extensions a document may list and still open: the ones this
 * package writes, and the ones the editor's GLTFLoader decodes without an
 * extra decoder (Draco, meshopt and KTX2 need one the editor does not set).
 */
const SUPPORTED_EXTENSIONS = new Set([
  LIGHTS_EXTENSION,
  "KHR_mesh_quantization",
  "KHR_texture_transform",
  "KHR_materials_unlit",
  "KHR_materials_emissive_strength",
  "KHR_materials_clearcoat",
  "KHR_materials_ior",
  "KHR_materials_specular",
  "KHR_materials_transmission",
  "KHR_materials_volume",
  "KHR_materials_sheen",
  "KHR_materials_iridescence",
  "KHR_materials_anisotropy",
  "KHR_materials_dispersion"
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Check a glTF document. Never throws: a broken file is a report, not a crash. */
export function validateModel3D(json: GltfJson): Model3DValidation {
  try {
    return checkDocument(json);
  } catch (cause) {
    // The checks below trust the shape of each array they walk. A document
    // malformed past that (a null node, a number where a list belongs) is
    // reported here rather than thrown at the caller.
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      ok: false,
      errors: [{ severity: "error", message: `The document is malformed: ${detail}.` }],
      warnings: [],
      objectCount: 0
    };
  }
}

function checkDocument(json: GltfJson): Model3DValidation {
  const errors: Model3DIssue[] = [];
  const warnings: Model3DIssue[] = [];
  const issue = (
    severity: Model3DIssueSeverity,
    message: string,
    path?: string
  ): Model3DIssue => {
    const entry: Model3DIssue = { severity, message };
    if (path) {
      entry.path = path;
    }
    return entry;
  };
  const error = (message: string, path?: string): void => {
    errors.push(issue("error", message, path));
  };
  const warn = (message: string, path?: string): void => {
    warnings.push(issue("warning", message, path));
  };

  const version = json.asset?.version;
  if (version !== "2.0") {
    error(
      `asset.version is ${version === undefined ? "missing" : `"${version}"`}; NodeTool reads glTF 2.0.`,
      "asset.version"
    );
  }

  for (const name of json.extensionsRequired ?? []) {
    if (!SUPPORTED_EXTENSIONS.has(name)) {
      error(
        `The document requires extension "${name}", which this build does not implement.`,
        "extensionsRequired"
      );
    }
  }

  const nodes = json.nodes ?? [];
  const meshes = json.meshes ?? [];
  const accessors = json.accessors ?? [];
  const bufferViews = json.bufferViews ?? [];
  const buffers = json.buffers ?? [];
  const materials = json.materials ?? [];

  const inRange = (index: number, length: number): boolean =>
    Number.isInteger(index) && index >= 0 && index < length;

  const scenes = json.scenes ?? [];
  if (scenes.length === 0) {
    warn("The document declares no scene; nothing will render.", "scenes");
  }
  const sceneIndex = typeof json.scene === "number" ? json.scene : 0;
  if (scenes.length > 0 && !inRange(sceneIndex, scenes.length)) {
    error(
      `scene is ${sceneIndex}, but the document has ${scenes.length} scene(s).`,
      "scene"
    );
  }
  scenes.forEach((scene, index) => {
    for (const node of scene.nodes ?? []) {
      if (!inRange(node, nodes.length)) {
        error(
          `scenes[${index}] lists node ${node}, which the document does not have.`,
          `scenes[${index}].nodes`
        );
      }
    }
  });

  nodes.forEach((node, index) => {
    for (const child of node.children ?? []) {
      if (!inRange(child, nodes.length)) {
        error(
          `nodes[${index}] has child ${child}, which the document does not have.`,
          `nodes[${index}].children`
        );
      }
    }
    if (node.mesh !== undefined && !inRange(node.mesh, meshes.length)) {
      error(
        `nodes[${index}] references mesh ${node.mesh}, which the document does not have.`,
        `nodes[${index}].mesh`
      );
    }
    if (node.matrix !== undefined) {
      if (!Array.isArray(node.matrix) || node.matrix.length !== 16) {
        error(`nodes[${index}].matrix must hold 16 numbers.`, `nodes[${index}].matrix`);
      } else if (
        node.translation !== undefined ||
        node.rotation !== undefined ||
        node.scale !== undefined
      ) {
        error(
          `nodes[${index}] carries both a matrix and TRS fields; glTF allows one or the other.`,
          `nodes[${index}]`
        );
      }
    }
    for (const field of ["translation", "scale"] as const) {
      const value = node[field];
      if (value !== undefined && (!Array.isArray(value) || value.length !== 3)) {
        error(`nodes[${index}].${field} must hold 3 numbers.`, `nodes[${index}].${field}`);
      }
    }
    if (
      node.rotation !== undefined &&
      (!Array.isArray(node.rotation) || node.rotation.length !== 4)
    ) {
      error(
        `nodes[${index}].rotation must hold 4 numbers (a quaternion).`,
        `nodes[${index}].rotation`
      );
    }
    for (const [field, value] of Object.entries(node)) {
      if (Array.isArray(value) && value.some((n) => typeof n === "number" && !Number.isFinite(n))) {
        error(`nodes[${index}].${field} holds a non-finite number.`, `nodes[${index}].${field}`);
      }
    }
  });

  // A node listed as the child of two nodes has no single place in the tree.
  const parentOf = new Array<number>(nodes.length).fill(-1);
  nodes.forEach((node, index) => {
    for (const child of node.children ?? []) {
      if (!inRange(child, nodes.length)) {
        continue;
      }
      if (parentOf[child] >= 0 && parentOf[child] !== index) {
        error(
          `nodes[${child}] has more than one parent (nodes[${parentOf[child]}] and nodes[${index}]); glTF allows one.`,
          `nodes[${child}]`
        );
      } else if (parentOf[child] === index) {
        error(`nodes[${index}] lists child ${child} twice.`, `nodes[${index}].children`);
      } else {
        parentOf[child] = index;
      }
    }
  });

  // A cycle in `children` hangs every consumer that walks the graph. The walk
  // keeps its own stack, so a deep chain cannot overflow the call stack.
  const state = new Array<number>(nodes.length).fill(0);
  const findCycleFrom = (start: number): boolean => {
    const stack: { index: number; next: number }[] = [{ index: start, next: 0 }];
    state[start] = 1;
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const children = nodes[frame.index]?.children ?? [];
      if (frame.next >= children.length) {
        state[frame.index] = 2;
        stack.pop();
        continue;
      }
      const child = children[frame.next];
      frame.next += 1;
      if (!inRange(child, nodes.length) || state[child] === 2) {
        continue;
      }
      if (state[child] === 1) {
        return true;
      }
      state[child] = 1;
      stack.push({ index: child, next: 0 });
    }
    return false;
  };
  for (let index = 0; index < nodes.length; index += 1) {
    if (state[index] === 0 && findCycleFrom(index)) {
      error(
        `The node hierarchy contains a cycle reachable from nodes[${index}].`,
        `nodes[${index}].children`
      );
      break;
    }
  }

  const skins = json.skins ?? [];
  const cameras = Array.isArray(json.cameras) ? json.cameras : [];
  nodes.forEach((node, index) => {
    if (node.skin !== undefined && !inRange(node.skin, skins.length)) {
      error(
        `nodes[${index}] references skin ${node.skin}, which the document does not have.`,
        `nodes[${index}].skin`
      );
    }
    if (node.camera !== undefined && !inRange(node.camera, cameras.length)) {
      error(
        `nodes[${index}] references camera ${node.camera}, which the document does not have.`,
        `nodes[${index}].camera`
      );
    }
  });
  skins.forEach((skin, index) => {
    for (const joint of skin.joints ?? []) {
      if (!inRange(joint, nodes.length)) {
        error(
          `skins[${index}] lists joint ${joint}, which the document does not have.`,
          `skins[${index}].joints`
        );
      }
    }
  });

  (json.animations ?? []).forEach((animation, index) => {
    const samplers = Array.isArray(animation.samplers) ? animation.samplers : [];
    (animation.channels ?? []).forEach((channel, channelIndex) => {
      const path = `animations[${index}].channels[${channelIndex}]`;
      const target = channel.target?.node;
      if (target !== undefined && !inRange(target, nodes.length)) {
        error(`${path} targets node ${target}, which the document does not have.`, path);
      }
      if (!inRange(channel.sampler, samplers.length)) {
        error(`${path} uses sampler ${channel.sampler}, which the animation does not have.`, path);
      }
    });
  });

  meshes.forEach((mesh, meshIndex) => {
    if (!Array.isArray(mesh.primitives) || mesh.primitives.length === 0) {
      error(`meshes[${meshIndex}] has no primitives.`, `meshes[${meshIndex}]`);
      return;
    }
    mesh.primitives.forEach((primitive, primitiveIndex) => {
      const path = `meshes[${meshIndex}].primitives[${primitiveIndex}]`;
      const position = primitive.attributes?.POSITION;
      if (position === undefined) {
        error(`${path} has no POSITION attribute.`, path);
      }
      // Every attribute describes the same vertices, so all share one count.
      const counts = new Set<number>();
      for (const [name, accessor] of Object.entries(primitive.attributes ?? {})) {
        if (!inRange(accessor, accessors.length)) {
          error(`${path}.attributes.${name} reads accessor ${accessor}, which does not exist.`, path);
        } else {
          counts.add(accessors[accessor].count);
        }
      }
      if (counts.size > 1) {
        error(`${path} has attributes of different lengths (${[...counts].join(", ")} vertices).`, path);
      }
      if (primitive.indices !== undefined && !inRange(primitive.indices, accessors.length)) {
        error(`${path}.indices reads accessor ${primitive.indices}, which does not exist.`, path);
      }
      if (primitive.material !== undefined && !inRange(primitive.material, materials.length)) {
        error(`${path}.material is ${primitive.material}, which does not exist.`, path);
      }
    });
  });

  const isNonNegativeInt = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0;

  accessors.forEach((accessor, index) => {
    const path = `accessors[${index}]`;
    const components =
      typeof accessor.type === "string" && Object.hasOwn(ACCESSOR_COMPONENTS, accessor.type)
        ? ACCESSOR_COMPONENTS[accessor.type]
        : undefined;
    if (components === undefined) {
      error(
        `${path}.type is "${accessor.type}"; expected one of ${Object.keys(ACCESSOR_COMPONENTS).join(", ")}.`,
        path
      );
    }
    const componentBytes =
      typeof accessor.componentType === "number" &&
      Object.hasOwn(COMPONENT_BYTES, accessor.componentType)
        ? COMPONENT_BYTES[accessor.componentType]
        : undefined;
    if (componentBytes === undefined) {
      error(`${path}.componentType ${accessor.componentType} is not a glTF component type.`, path);
    }
    const validCount = Number.isInteger(accessor.count) && accessor.count >= 1;
    if (!validCount) {
      error(`${path}.count is ${accessor.count}; glTF requires at least 1.`, path);
    }
    const validOffset = accessor.byteOffset === undefined || isNonNegativeInt(accessor.byteOffset);
    if (!validOffset) {
      error(`${path}.byteOffset is ${accessor.byteOffset}; glTF requires a non-negative integer.`, path);
    }
    if (accessor.bufferView === undefined) {
      return;
    }
    if (!inRange(accessor.bufferView, bufferViews.length)) {
      error(
        `${path} reads bufferView ${accessor.bufferView}, which does not exist.`,
        path
      );
      return;
    }
    // Matrices of 1- and 2-byte components pad their columns; skip those
    // rather than report a false overrun.
    const padded =
      typeof accessor.type === "string" &&
      accessor.type.startsWith("MAT") &&
      (componentBytes ?? 4) < 4;
    if (
      components === undefined ||
      componentBytes === undefined ||
      padded ||
      !validCount ||
      !validOffset
    ) {
      return;
    }
    const view = bufferViews[accessor.bufferView];
    const elementBytes = components * componentBytes;
    if (view.byteStride !== undefined) {
      if (!isNonNegativeInt(view.byteStride) || view.byteStride < 1) {
        return;
      }
      if (view.byteStride < elementBytes) {
        error(
          `${path} uses bufferView ${accessor.bufferView} with byteStride ${view.byteStride}, smaller than its ${elementBytes}-byte element.`,
          path
        );
        return;
      }
    }
    if (!isNonNegativeInt(view.byteLength)) {
      return;
    }
    const stride = view.byteStride ?? elementBytes;
    const end = (accessor.byteOffset ?? 0) + stride * (accessor.count - 1) + elementBytes;
    if (end > view.byteLength) {
      error(
        `${path} reads ${end} bytes, past the end of its ${view.byteLength}-byte bufferView ${accessor.bufferView}.`,
        path
      );
    }
  });

  buffers.forEach((buffer, index) => {
    const path = `buffers[${index}]`;
    if (!isNonNegativeInt(buffer.byteLength)) {
      error(`${path}.byteLength is ${buffer.byteLength}; glTF requires a non-negative integer.`, path);
    }
  });

  bufferViews.forEach((view, index) => {
    const path = `bufferViews[${index}]`;
    const validOffset = view.byteOffset === undefined || isNonNegativeInt(view.byteOffset);
    if (!validOffset) {
      error(`${path}.byteOffset is ${view.byteOffset}; glTF requires a non-negative integer.`, path);
    }
    const validLength = isNonNegativeInt(view.byteLength);
    if (!validLength) {
      error(`${path}.byteLength is ${view.byteLength}; glTF requires a non-negative integer.`, path);
    }
    if (
      view.byteStride !== undefined &&
      (!isNonNegativeInt(view.byteStride) || view.byteStride < 1)
    ) {
      error(`${path}.byteStride is ${view.byteStride}; glTF requires a positive integer.`, path);
    }
    if (!inRange(view.buffer, buffers.length)) {
      error(
        `${path} reads buffer ${view.buffer}, which does not exist.`,
        path
      );
      return;
    }
    const buffer = buffers[view.buffer];
    if (!validOffset || !validLength || !isNonNegativeInt(buffer.byteLength)) {
      return;
    }
    const end = (view.byteOffset ?? 0) + view.byteLength;
    if (end > buffer.byteLength) {
      error(
        `${path} reads to byte ${end} of a ${buffer.byteLength}-byte buffer.`,
        path
      );
    }
  });

  const lightsExtension = isRecord(json.extensions)
    ? json.extensions[LIGHTS_EXTENSION]
    : undefined;
  const lights =
    isRecord(lightsExtension) && Array.isArray(lightsExtension.lights)
      ? lightsExtension.lights
      : [];
  let lightNodes = 0;
  nodes.forEach((node, index) => {
    const nodeExtension = isRecord(node.extensions)
      ? node.extensions[LIGHTS_EXTENSION]
      : undefined;
    if (!isRecord(nodeExtension)) {
      return;
    }
    lightNodes += 1;
    const light = nodeExtension.light;
    if (typeof light !== "number" || !inRange(light, lights.length)) {
      error(
        `nodes[${index}] references light ${String(light)}, which the document does not have.`,
        `nodes[${index}].extensions.${LIGHTS_EXTENSION}`
      );
    }
  });
  if (lights.length > 0 && !(json.extensionsUsed ?? []).includes(LIGHTS_EXTENSION)) {
    error(
      `The document declares lights but does not list "${LIGHTS_EXTENSION}" in extensionsUsed.`,
      "extensionsUsed"
    );
  }

  // A figure's joint nodes are not addressable, so their names cannot clash.
  const isPart = (extras: unknown): boolean =>
    isRecord(extras) && isAnyFigureJoint(extras[FIGURE_PART_EXTRA]);

  cameras.forEach((camera, index) => {
    const path = `cameras[${index}]`;
    if (!isRecord(camera)) {
      error(`${path} must be an object.`, path);
      return;
    }
    if (camera.type === "perspective") {
      const lens = isRecord(camera.perspective) ? camera.perspective : {};
      const yfov = lens.yfov;
      const znear = lens.znear;
      if (typeof yfov !== "number" || !(yfov > 0 && yfov < Math.PI)) {
        error(`${path}.perspective.yfov must be between 0 and pi radians.`, path);
      }
      if (typeof znear !== "number" || !(znear > 0)) {
        error(`${path}.perspective.znear must be above 0.`, path);
      }
    } else if (camera.type !== "orthographic") {
      error(`${path}.type is "${String(camera.type)}"; expected perspective or orthographic.`, path);
    }
  });

  // A figure is posed through its joint nodes, so one that lost a joint can
  // still render but no longer takes a pose.
  nodes.forEach((node, index) => {
    if (!isRecord(node.extras) || !isRecord(node.extras[FIGURE_EXTRA])) {
      return;
    }
    const joints = new Set<unknown>();
    const stack = [...(node.children ?? [])];
    const seen = new Set<number>();
    while (stack.length > 0) {
      const child = stack.pop() as number;
      if (seen.has(child) || !inRange(child, nodes.length)) {
        continue;
      }
      seen.add(child);
      const extras = nodes[child].extras;
      if (isPart(extras)) {
        joints.add((extras as Record<string, unknown>)[FIGURE_PART_EXTRA]);
      }
      stack.push(...(nodes[child].children ?? []));
    }
    const legacy = [...joints].some((joint) => !isFigureJoint(joint));
    const missing = FIGURE_JOINTS.filter((joint) => !joints.has(joint));
    if (legacy) {
      warn(
        `Figure "${node.name ?? index}" uses the joint names from before the humanoid bones. The next set_figure, pose_figure or key_figure_pose rebuilds it.`,
        `nodes[${index}]`
      );
    } else if (missing.length > 0) {
      warn(
        `Figure "${node.name ?? index}" is missing its ${missing.join(", ")} joint(s). The next set_figure, pose_figure or key_figure_pose rebuilds it.`,
        `nodes[${index}]`
      );
    }
  });

  const objects = listScene(json);
  if (objects.length === 0) {
    warn("The scene is empty — add an object before rendering it.", "scenes");
  } else if (meshes.length > 0 && lightNodes === 0) {
    warn(
      "The scene has geometry but no light; most viewers will render it dark.",
      "scenes"
    );
  }

  // Only a node's own name addresses it. The listing shows an unnamed node
  // under its type, but that fallback is not something a target can match.
  const byName = new Map<string, number>();
  for (const node of nodes) {
    const key = (node.name ?? "").trim().toLowerCase();
    if (!key || isPart(node.extras)) {
      continue;
    }
    byName.set(key, (byName.get(key) ?? 0) + 1);
  }
  for (const [name, count] of byName) {
    if (count > 1) {
      warn(
        `${count} objects are named "${name}"; addressing one by name picks the first, so use its uuid.`,
        "nodes"
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    objectCount: objects.length
  };
}
