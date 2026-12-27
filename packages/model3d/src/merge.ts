/**
 * Append one glTF document to another: every buffer, accessor, material,
 * texture, mesh, skin, camera, light, node and animation of the source is
 * copied into the target with its indices moved past the target's own.
 *
 * The result lists the source scene's root nodes in their new places. The
 * caller decides where they hang (`addModel` in `scene.ts` puts them under one
 * new object). Nothing here changes the source.
 */

import { base64Decode, type GltfJson, type Model3DFile } from "./gltf.js";

const LIGHTS_EXTENSION = "KHR_lights_punctual";
const MESHOPT_EXTENSIONS = ["EXT_meshopt_compression", "KHR_meshopt_compression"];
const DATA_URI = /^data:[^,]*?(;base64)?,(.*)$/s;

/** A source the merge cannot copy, such as a `.gltf` whose buffer is a separate file. */
export class Model3DMergeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Model3DMergeError";
  }
}

export interface MergeResult {
  /** The source scene's root nodes, as indices into the target's nodes. */
  roots: number[];
  /** How many animations the source brought. */
  animations: number;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const listOf = (json: GltfJson, key: string): unknown[] => {
  const value = json[key];
  return Array.isArray(value) ? value : [];
};

/** The target's array under `key`, created when missing. */
const targetList = (json: GltfJson, key: string): unknown[] => {
  if (!Array.isArray(json[key])) {
    json[key] = [];
  }
  return json[key] as unknown[];
};

/** Shift `obj[key]` by `offset` when it holds an index. */
const shift = (obj: Json, key: string, offset: number): void => {
  if (typeof obj[key] === "number") {
    obj[key] = (obj[key] as number) + offset;
  }
};

/** Shift every index value of an attribute map, such as a primitive's. */
const shiftMap = (map: unknown, offset: number): void => {
  if (!isRecord(map)) return;
  for (const key of Object.keys(map)) {
    shift(map, key, offset);
  }
};

/**
 * Move every texture reference in a material. glTF names them `*Texture`
 * (core and the `KHR_materials_*` extensions alike) and each holds `index`.
 */
const shiftTextureRefs = (value: unknown, offset: number): void => {
  if (Array.isArray(value)) {
    value.forEach((entry) => shiftTextureRefs(entry, offset));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (key.endsWith("Texture") && isRecord(child)) {
      shift(child, "index", offset);
    }
    shiftTextureRefs(child, offset);
  }
};

interface SourceBuffer {
  buffer: Json;
  bytes: Uint8Array | null;
}

const isMeshoptFallback = (buffer: Json | undefined): boolean => {
  if (!buffer) return false;
  const extensions = isRecord(buffer["extensions"]) ? buffer["extensions"] : {};
  return MESHOPT_EXTENSIONS.some((name) => isRecord(extensions[name]));
};

const isValidIndex = (value: unknown, length: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < length;

/** The bytes behind a source buffer, or null for a meshopt fallback buffer. */
function sourceBufferBytes(source: Model3DFile, index: number, buffer: Json): Uint8Array | null {
  const uri = buffer["uri"];
  if (typeof uri === "string") {
    const match = DATA_URI.exec(uri);
    if (!match) {
      throw new Model3DMergeError(
        `Buffer ${index} of the model is the separate file "${uri}". Pack the model as a .glb, or as a .gltf with embedded data, and add it again.`
      );
    }
    return match[1]
      ? base64Decode(match[2])
      : new TextEncoder().encode(decodeURIComponent(match[2]));
  }
  if (isMeshoptFallback(buffer)) {
    return null;
  }
  if (index === 0 && source.format === "glb") {
    return source.bin ?? new Uint8Array(0);
  }
  throw new Model3DMergeError(`Buffer ${index} of the model has no data.`);
}

/**
 * Where the source's bytes go. A `.glb` target with a binary chunk (or with no
 * buffers yet) takes them into that chunk, so the file does not grow by a
 * third as base64. Anything else gets one data-URI buffer per source buffer.
 */
function placeBuffers(
  target: Model3DFile,
  sources: SourceBuffer[],
  base64: (bytes: Uint8Array) => string
): Array<{ buffer: number; offset: number }> {
  if (sources.length === 0) {
    return [];
  }
  const buffers = targetList(target.json, "buffers") as Json[];
  const existingFirst = isRecord(buffers[0]) ? buffers[0] : undefined;
  const intoBin =
    target.format === "glb" &&
    (buffers.length === 0 ||
      (target.bin !== null &&
        typeof existingFirst?.["uri"] !== "string" &&
        !isMeshoptFallback(existingFirst)));

  // In a GLB, buffer 0 is the binary chunk. Reserve it before pushing any
  // meshopt fallback buffer so a later binary buffer cannot overwrite slot 0.
  if (intoBin && buffers.length === 0 && sources.some((entry) => entry.bytes !== null)) {
    buffers.push({ byteLength: 0 });
  }

  return sources.map(({ buffer, bytes }) => {
    if (bytes === null) {
      // A meshopt fallback buffer holds no bytes on purpose; copy it as is.
      buffers.push(structuredClone(buffer));
      return { buffer: buffers.length - 1, offset: 0 };
    }
    if (intoBin) {
      const current = target.bin ?? new Uint8Array(0);
      const offset = Math.ceil(current.length / 8) * 8;
      const next = new Uint8Array(offset + bytes.length);
      next.set(current);
      next.set(bytes, offset);
      target.bin = next;
      buffers[0]["byteLength"] = next.length;
      return { buffer: 0, offset };
    }
    const copy: Json = { ...structuredClone(buffer), byteLength: bytes.length };
    copy["uri"] = `data:application/octet-stream;base64,${base64(bytes)}`;
    buffers.push(copy);
    return { buffer: buffers.length - 1, offset: 0 };
  });
}

/** Append `source` to `target`, mutating only `target`. */
export function mergeGltf(
  target: Model3DFile,
  source: Model3DFile,
  base64: (bytes: Uint8Array) => string
): MergeResult {
  const into = target.json;
  const from = structuredClone(source.json);

  // Fail before touching the target: an image stored as a separate file, an
  // external/empty buffer, or a bufferView naming a missing buffer cannot come along.
  listOf(from, "images").forEach((raw, index) => {
    const uri = isRecord(raw) ? raw["uri"] : undefined;
    if (typeof uri === "string" && !uri.startsWith("data:")) {
      throw new Model3DMergeError(
        `Image ${index} of the model is the separate file "${uri}". Pack the model as a .glb, or as a .gltf with embedded data, and add it again.`
      );
    }
  });

  const sourceBuffers: SourceBuffer[] = listOf(source.json, "buffers").map((raw, index) => {
    const buffer = isRecord(raw) ? raw : {};
    return { buffer, bytes: sourceBufferBytes(source, index, buffer) };
  });

  const rawBufferViews = listOf(from, "bufferViews");
  for (const raw of rawBufferViews) {
    if (!isRecord(raw)) {
      throw new Model3DMergeError("A buffer view in the model is malformed.");
    }
    if (!isValidIndex(raw["buffer"], sourceBuffers.length)) {
      throw new Model3DMergeError(
        `A buffer view names buffer ${String(raw["buffer"])}, which the model does not have.`
      );
    }
    const extensions = isRecord(raw["extensions"]) ? raw["extensions"] : {};
    for (const name of MESHOPT_EXTENSIONS) {
      const ext = extensions[name];
      if (
        isRecord(ext) &&
        ext["buffer"] !== undefined &&
        !isValidIndex(ext["buffer"], sourceBuffers.length)
      ) {
        throw new Model3DMergeError(
          `A buffer view's ${name} extension names buffer ${String(ext["buffer"])}, which the model does not have.`
        );
      }
    }
  }

  const placed = placeBuffers(target, sourceBuffers, base64);
  const base = (key: string): number => listOf(into, key).length;
  const offsets = {
    bufferView: base("bufferViews"),
    accessor: base("accessors"),
    image: base("images"),
    sampler: base("samplers"),
    texture: base("textures"),
    material: base("materials"),
    mesh: base("meshes"),
    skin: base("skins"),
    camera: base("cameras"),
    node: base("nodes"),
    light: isRecord(into.extensions?.[LIGHTS_EXTENSION])
      ? ((into.extensions[LIGHTS_EXTENSION] as Json)["lights"] as unknown[] | undefined)?.length ?? 0
      : 0
  };

  const bufferViews = rawBufferViews.map((raw) => {
    const view = raw as Json;
    const at = placed[view["buffer"] as number];
    view["buffer"] = at.buffer;
    view["byteOffset"] = ((view["byteOffset"] as number | undefined) ?? 0) + at.offset;
    const extensions = isRecord(view["extensions"]) ? view["extensions"] : {};
    for (const name of MESHOPT_EXTENSIONS) {
      const ext = extensions[name];
      if (isRecord(ext) && typeof ext["buffer"] === "number") {
        const compressed = placed[ext["buffer"]];
        ext["buffer"] = compressed.buffer;
        ext["byteOffset"] = ((ext["byteOffset"] as number | undefined) ?? 0) + compressed.offset;
      }
    }
    return view;
  });

  const accessors = listOf(from, "accessors").map((raw) => {
    const accessor = raw as Json;
    shift(accessor, "bufferView", offsets.bufferView);
    const sparse = accessor["sparse"];
    if (isRecord(sparse)) {
      if (isRecord(sparse["indices"])) shift(sparse["indices"], "bufferView", offsets.bufferView);
      if (isRecord(sparse["values"])) shift(sparse["values"], "bufferView", offsets.bufferView);
    }
    return accessor;
  });

  const images = listOf(from, "images").map((raw) => {
    const image = raw as Json;
    shift(image, "bufferView", offsets.bufferView);
    return image;
  });

  const textures = listOf(from, "textures").map((raw) => {
    const texture = raw as Json;
    shift(texture, "sampler", offsets.sampler);
    shift(texture, "source", offsets.image);
    // EXT_texture_webp, KHR_texture_basisu and the like name their own image.
    if (isRecord(texture["extensions"])) {
      for (const ext of Object.values(texture["extensions"])) {
        if (isRecord(ext)) shift(ext, "source", offsets.image);
      }
    }
    return texture;
  });

  const materials = listOf(from, "materials").map((raw) => {
    shiftTextureRefs(raw, offsets.texture);
    return raw;
  });

  const meshes = listOf(from, "meshes").map((raw) => {
    const mesh = raw as Json;
    for (const primitive of Array.isArray(mesh["primitives"]) ? (mesh["primitives"] as Json[]) : []) {
      shiftMap(primitive["attributes"], offsets.accessor);
      shift(primitive, "indices", offsets.accessor);
      shift(primitive, "material", offsets.material);
      if (Array.isArray(primitive["targets"])) {
        primitive["targets"].forEach((morph) => shiftMap(morph, offsets.accessor));
      }
      if (isRecord(primitive["extensions"])) {
        const draco = primitive["extensions"]["KHR_draco_mesh_compression"];
        if (isRecord(draco)) shift(draco, "bufferView", offsets.bufferView);
        // Variant mappings name the source's own variant list, which is not
        // carried over, so they would point at nothing.
        delete primitive["extensions"]["KHR_materials_variants"];
      }
    }
    return mesh;
  });

  const skins = listOf(from, "skins").map((raw) => {
    const skin = raw as Json;
    shift(skin, "inverseBindMatrices", offsets.accessor);
    shift(skin, "skeleton", offsets.node);
    if (Array.isArray(skin["joints"])) {
      skin["joints"] = (skin["joints"] as number[]).map((joint) => joint + offsets.node);
    }
    return skin;
  });

  const nodes = listOf(from, "nodes").map((raw) => {
    const node = raw as Json;
    if (Array.isArray(node["children"])) {
      node["children"] = (node["children"] as number[]).map((child) => child + offsets.node);
    }
    shift(node, "mesh", offsets.mesh);
    shift(node, "camera", offsets.camera);
    shift(node, "skin", offsets.skin);
    if (isRecord(node["extensions"])) {
      const light = node["extensions"][LIGHTS_EXTENSION];
      if (isRecord(light)) shift(light, "light", offsets.light);
      const instancing = node["extensions"]["EXT_mesh_gpu_instancing"];
      if (isRecord(instancing)) shiftMap(instancing["attributes"], offsets.accessor);
    }
    return node;
  });

  const animations = listOf(from, "animations").map((raw) => {
    const animation = raw as Json;
    for (const sampler of Array.isArray(animation["samplers"]) ? (animation["samplers"] as Json[]) : []) {
      shift(sampler, "input", offsets.accessor);
      shift(sampler, "output", offsets.accessor);
    }
    for (const channel of Array.isArray(animation["channels"]) ? (animation["channels"] as Json[]) : []) {
      if (isRecord(channel["target"])) {
        shift(channel["target"], "node", offsets.node);
        shiftAnimationPointer(channel["target"], offsets);
      }
    }
    return animation;
  });

  const append = (key: string, entries: unknown[]): void => {
    if (entries.length > 0) {
      targetList(into, key).push(...entries);
    }
  };
  append("bufferViews", bufferViews);
  append("accessors", accessors);
  append("images", images);
  append("samplers", listOf(from, "samplers"));
  append("textures", textures);
  append("materials", materials);
  append("meshes", meshes);
  append("skins", skins);
  append("cameras", listOf(from, "cameras"));
  append("nodes", nodes);
  append("animations", animations);

  const fromLights = isRecord(from.extensions?.[LIGHTS_EXTENSION])
    ? ((from.extensions[LIGHTS_EXTENSION] as Json)["lights"] as unknown[] | undefined) ?? []
    : [];
  if (fromLights.length > 0) {
    into.extensions ??= {};
    const ext = isRecord(into.extensions[LIGHTS_EXTENSION])
      ? (into.extensions[LIGHTS_EXTENSION] as Json)
      : {};
    ext["lights"] = [...((ext["lights"] as unknown[] | undefined) ?? []), ...fromLights];
    into.extensions[LIGHTS_EXTENSION] = ext;
  }

  for (const key of ["extensionsUsed", "extensionsRequired"] as const) {
    const names = (from[key] ?? []).filter((name) => name !== "KHR_materials_variants");
    if (names.length > 0) {
      const current = into[key] ?? [];
      into[key] = [...current, ...names.filter((name) => !current.includes(name))];
    }
  }

  return {
    roots: sourceRoots(from).map((index) => index + offsets.node),
    animations: animations.length
  };
}

/** The JSON Pointer prefix of each array a `KHR_animation_pointer` can index. */
const POINTER_ARRAYS: ReadonlyArray<[prefix: string, offset: keyof MergeOffsets]> = [
  ["/nodes/", "node"],
  ["/materials/", "material"],
  ["/meshes/", "mesh"],
  ["/cameras/", "camera"],
  ["/textures/", "texture"],
  [`/extensions/${LIGHTS_EXTENSION}/lights/`, "light"]
];

interface MergeOffsets {
  node: number;
  material: number;
  mesh: number;
  camera: number;
  texture: number;
  light: number;
}

/**
 * Move a `KHR_animation_pointer` target such as `/nodes/0/translation` past
 * the target's own entries, as `target.node` is moved. Without this the
 * merged animation drives the set's objects instead of the model's.
 */
function shiftAnimationPointer(target: Json, offsets: MergeOffsets): void {
  const extensions = target["extensions"];
  const ext = isRecord(extensions) ? extensions["KHR_animation_pointer"] : undefined;
  if (!isRecord(ext) || typeof ext["pointer"] !== "string") return;
  const pointer = ext["pointer"];
  for (const [prefix, key] of POINTER_ARRAYS) {
    if (!pointer.startsWith(prefix)) continue;
    const match = /^(\d+)(\/.*)?$/.exec(pointer.slice(prefix.length));
    if (match) {
      ext["pointer"] = `${prefix}${Number(match[1]) + offsets[key]}${match[2] ?? ""}`;
    }
    return;
  }
}

/** The source's active scene roots, or every parentless node when it has no scene. */
function sourceRoots(json: GltfJson): number[] {
  const scenes = json.scenes ?? [];
  const scene = scenes[typeof json.scene === "number" ? json.scene : 0] ?? scenes[0];
  if (scene?.nodes) {
    return [...scene.nodes];
  }
  const nodes = json.nodes ?? [];
  const isChild = new Set(nodes.flatMap((node) => node.children ?? []));
  return nodes.map((_node, index) => index).filter((index) => !isChild.has(index));
}
