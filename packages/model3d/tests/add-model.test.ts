import { describe, expect, it } from "vitest";

import {
  applyOperation,
  applyOperations,
  createModel3DFile,
  listScene,
  Model3DOperationError,
  parseModel3D,
  parseOperation,
  sceneBounds,
  serializeModel3D,
  validateModel3D,
  type GltfJson,
  type Model3DFile
} from "../src/index.js";

/** A set like the timeline's: a .glb with a ground plane. */
function groundSet(): Model3DFile {
  const file = createModel3DFile("Set");
  file.format = "glb";
  applyOperation(file, { op: "add_object", kind: "plane", name: "Ground" });
  return parseModel3D(serializeModel3D(file));
}

/**
 * A .glb holding one triangle in its binary chunk, 2 m tall, standing on
 * y = 1, with a one-key animation on its node and a texture stored in the
 * chunk too. Its node carries a stored id the set may already use.
 */
function triangleGlb(storedId = "node-0"): Model3DFile {
  const positions = new Float32Array([-0.5, 1, 0, 0.5, 1, 0, 0, 3, 0]);
  const times = new Float32Array([0]);
  const translations = new Float32Array([0, 0, 0]);
  const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const bin = new Uint8Array(36 + 4 + 12 + 8);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(times.buffer), 36);
  bin.set(new Uint8Array(translations.buffer), 40);
  bin.set(image, 52);
  const json: GltfJson = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ name: "Triangle", nodes: [0] }],
    nodes: [{ name: "Tri", mesh: 0, extras: { nodetool_id: storedId } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{}],
    images: [{ bufferView: 3, mimeType: "image/png" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [-0.5, 1, 0], max: [0.5, 3, 0] },
      { bufferView: 1, componentType: 5126, count: 1, type: "SCALAR", min: [0], max: [0] },
      { bufferView: 2, componentType: 5126, count: 1, type: "VEC3" }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 4 },
      { buffer: 0, byteOffset: 40, byteLength: 12 },
      { buffer: 0, byteOffset: 52, byteLength: 8 }
    ],
    buffers: [{ byteLength: bin.length }],
    animations: [
      {
        name: "Hold",
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
        samplers: [{ input: 1, output: 2 }]
      }
    ]
  };
  return { json, bin, format: "glb" };
}

/** The bytes a buffer view names in a parsed file. */
function viewBytes(file: Model3DFile, viewIndex: number): Uint8Array {
  const view = file.json.bufferViews?.[viewIndex];
  if (!view) throw new Error(`no view ${viewIndex}`);
  const buffer = file.json.buffers?.[view.buffer];
  const offset = view.byteOffset ?? 0;
  if (buffer?.uri) {
    const data = Uint8Array.from(atob(buffer.uri.split(",")[1]), (c) => c.charCodeAt(0));
    return data.slice(offset, offset + view.byteLength);
  }
  return (file.bin as Uint8Array).slice(offset, offset + view.byteLength);
}

describe("add_model", () => {
  it("adds a model as one object standing on the ground at position", () => {
    const set = groundSet();
    const before = set.json.nodes?.length ?? 0;
    const { object } = applyOperation(
      set,
      { op: "add_model", model: "tri", position: [2, 0, -1] },
      { models: new Map([["tri", triangleGlb()]]) }
    );

    expect(object?.name).toBe("Triangle");
    expect(object?.position).toEqual([2, 0, -1]);
    expect(object?.scale).toEqual([1, 1, 1]);
    expect(set.json.nodes?.length).toBe(before + 3);

    // Bottom center of the triangle lands on the requested point. The
    // ground's mesh is dropped so the bounds are the model's alone.
    const groundMesh = set.json.nodes!.find((n) => n.name === "Ground")!.mesh as number;
    const bounds = sceneBounds({
      ...set.json,
      nodes: set.json.nodes!.map((n) => (n.mesh === groundMesh ? { ...n, mesh: undefined } : n))
    });
    expect(bounds?.min[1]).toBeCloseTo(0);
    expect(bounds?.center[0]).toBeCloseTo(2);
    expect(bounds?.center[2]).toBeCloseTo(-1);
    expect(bounds?.size[1]).toBeCloseTo(2);
  });

  it("moves the model's bytes into the set's binary chunk and every index past the set's own", () => {
    const set = groundSet();
    const source = triangleGlb();
    applyOperation(set, { op: "add_model", model: "tri" }, { models: new Map([["tri", source]]) });
    const saved = parseModel3D(serializeModel3D(set));

    const node = saved.json.nodes!.find((n) => n.name === "Tri")!;
    const mesh = saved.json.meshes![node.mesh as number];
    const position = saved.json.accessors![mesh.primitives[0].attributes.POSITION];
    expect(position.max).toEqual([0.5, 3, 0]);
    expect(viewBytes(saved, position.bufferView as number)).toEqual(viewBytes(source, 0));

    const material = saved.json.materials![mesh.primitives[0].material as number];
    const texture = (saved.json.textures as Array<{ source: number }>)[
      (material.pbrMetallicRoughness as { baseColorTexture: { index: number } }).baseColorTexture.index
    ];
    const image = (saved.json.images as Array<{ bufferView: number }>)[texture.source];
    expect(viewBytes(saved, image.bufferView)).toEqual(viewBytes(source, 3));

    const animation = saved.json.animations![0];
    expect(saved.json.nodes![animation.channels[0].target.node as number].name).toBe("Tri");
    expect(saved.json.buffers).toHaveLength(set.json.buffers!.length);
    expect(validateModel3D(saved.json).errors).toEqual([]);
  });

  it("puts the bytes in a data-URI buffer when the set is a .gltf", () => {
    const set = createModel3DFile("Set");
    applyOperation(set, { op: "add_object", kind: "box" });
    const buffersBefore = set.json.buffers!.length;
    const source = triangleGlb();
    applyOperation(set, { op: "add_model", model: "tri" }, { models: new Map([["tri", source]]) });

    expect(set.bin).toBeNull();
    expect(set.json.buffers).toHaveLength(buffersBefore + 1);
    const node = set.json.nodes!.find((n) => n.name === "Tri")!;
    const accessor = set.json.accessors![set.json.meshes![node.mesh as number].primitives[0].attributes.POSITION];
    expect(viewBytes(set, accessor.bufferView as number)).toEqual(viewBytes(source, 0));
  });

  it("scales the model to a height", () => {
    const set = groundSet();
    const { object } = applyOperation(
      set,
      { op: "add_model", model: "tri", height: 1 },
      { models: new Map([["tri", triangleGlb()]]) }
    );
    expect(object?.scale).toEqual([0.5, 0.5, 0.5]);
  });

  it("drops ids the model carried, so they cannot shadow the set's objects", () => {
    const set = groundSet();
    const ground = listScene(set.json).find((o) => o.name === "Ground")!;
    applyOperation(
      set,
      { op: "add_model", model: "tri" },
      { models: new Map([["tri", triangleGlb(ground.uuid)]]) }
    );
    const objects = listScene(set.json);
    expect(new Set(objects.map((o) => o.uuid)).size).toBe(objects.length);
    expect(objects.find((o) => o.uuid === ground.uuid)?.name).toBe("Ground");
  });

  it("keeps the model's name when its own root node carries it", () => {
    const set = groundSet();
    const source = triangleGlb();
    source.json.nodes![0].name = "Triangle";
    const { object } = applyOperation(
      set,
      { op: "add_model", model: "tri" },
      { models: new Map([["tri", source]]) }
    );
    expect(object?.name).toBe("Triangle");
    // A name lookup finds the object, not the model's inner node.
    expect(applyOperation(set, { op: "select_object", target: "Triangle" }).object?.uuid).toBe(
      object?.uuid
    );
  });

  it("names a second copy uniquely and selects the new object", () => {
    const set = groundSet();
    const models = new Map([["tri", triangleGlb()]]);
    const [first, second] = applyOperations(
      set,
      [
        { op: "add_model", model: "tri" },
        { op: "add_model", model: "tri", name: "Triangle" }
      ],
      { models }
    );
    expect(first.object?.name).toBe("Triangle");
    expect(second.object?.name).toBe("Triangle 2");
    expect((set.json.extras as Record<string, unknown>)["nodetool_selected"]).toBe(second.object?.uuid);
  });

  it("refuses a model whose buffer is a separate file, before changing the set", () => {
    const set = groundSet();
    const before = JSON.stringify(set.json);
    const source = triangleGlb();
    source.format = "gltf";
    source.json.buffers = [{ byteLength: 60, uri: "triangle.bin" }];
    expect(() =>
      applyOperation(set, { op: "add_model", model: "tri" }, { models: new Map([["tri", source]]) })
    ).toThrow(/separate file "triangle.bin"/);
    expect(JSON.stringify(set.json)).toBe(before);
  });

  it("reports a model the host did not load", () => {
    expect(() =>
      applyOperation(groundSet(), { op: "add_model", model: "missing" })
    ).toThrow(Model3DOperationError);
  });

  it("parses its arguments", () => {
    expect(parseOperation({ op: "add_model", model: " asset://abc.glb ", height: 2 })).toEqual({
      op: "add_model",
      model: "asset://abc.glb",
      height: 2
    });
    expect(() => parseOperation({ op: "add_model" })).toThrow(/add_model.model/);
    expect(() => parseOperation({ op: "add_model", model: "x", position: [1, 2] })).toThrow(
      /position/
    );
  });
});

describe("add_model with KHR_animation_pointer", () => {
  it("moves pointer targets to the model's own nodes and materials", () => {
    const set = groundSet();
    const source = triangleGlb();
    source.json.extensionsUsed = ["KHR_animation_pointer"];
    source.json.animations = [
      {
        name: "Pointer",
        channels: [
          {
            sampler: 0,
            target: {
              path: "pointer",
              extensions: { KHR_animation_pointer: { pointer: "/nodes/0/translation" } }
            }
          },
          {
            sampler: 0,
            target: {
              path: "pointer",
              extensions: {
                KHR_animation_pointer: { pointer: "/materials/0/pbrMetallicRoughness/baseColorFactor" }
              }
            }
          }
        ],
        samplers: [{ input: 1, output: 2 }]
      }
    ];
    applyOperation(set, { op: "add_model", model: "tri" }, { models: new Map([["tri", source]]) });

    const pointers = set.json.animations![0].channels.map(
      (channel) =>
        (channel.target.extensions as { KHR_animation_pointer: { pointer: string } })
          .KHR_animation_pointer.pointer
    );
    const nodeIndex = set.json.nodes!.findIndex((n) => n.mesh !== undefined && n.name === "Tri");
    const materialIndex = set.json.meshes![set.json.nodes![nodeIndex].mesh as number].primitives[0]
      .material as number;
    expect(pointers).toEqual([
      `/nodes/${nodeIndex}/translation`,
      `/materials/${materialIndex}/pbrMetallicRoughness/baseColorFactor`
    ]);
    // The set's own ground keeps node 0 and material 0.
    expect(nodeIndex).toBeGreaterThan(0);
    expect(materialIndex).toBeGreaterThan(0);
    // The source passed in is not changed.
    expect(
      (source.json.animations![0].channels[0].target.extensions as {
        KHR_animation_pointer: { pointer: string };
      }).KHR_animation_pointer.pointer
    ).toBe("/nodes/0/translation");
  });
});

describe("mergeGltf meshopt and validation regressions", () => {
  it("preserves a meshopt fallback buffer instead of clobbering buffers[0] in an empty GLB", () => {
    const target: Model3DFile = {
      json: { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [] },
      bin: null,
      format: "glb"
    };
    const compressedBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const dataUri = `data:application/octet-stream;base64,${btoa(String.fromCharCode(...compressedBytes))}`;
    const source: Model3DFile = {
      json: {
        asset: { version: "2.0" },
        extensionsUsed: ["EXT_meshopt_compression"],
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: "MeshoptNode" }],
        buffers: [
          { byteLength: 64, extensions: { EXT_meshopt_compression: { fallback: true } } },
          { byteLength: compressedBytes.length, uri: dataUri }
        ],
        bufferViews: [
          {
            buffer: 0,
            byteOffset: 0,
            byteLength: 64,
            extensions: {
              EXT_meshopt_compression: {
                buffer: 1,
                byteOffset: 0,
                byteLength: compressedBytes.length,
                byteStride: 4,
                count: 16,
                mode: "ATTRIBUTES"
              }
            }
          }
        ]
      },
      bin: null,
      format: "gltf"
    };

    applyOperation(target, { op: "add_model", model: "meshopt" }, { models: new Map([["meshopt", source]]) });

    expect(target.bin).toEqual(compressedBytes);
    expect(target.json.buffers).toEqual([
      { byteLength: compressedBytes.length },
      { byteLength: 64, extensions: { EXT_meshopt_compression: { fallback: true } } }
    ]);
    const view = target.json.bufferViews![0];
    expect(view.buffer).toBe(1);
    const ext = (view.extensions as { EXT_meshopt_compression: { buffer: number; byteOffset: number } })
      .EXT_meshopt_compression;
    expect(ext.buffer).toBe(0);
    expect(ext.byteOffset).toBe(0);
  });

  it("rejects invalid bufferView and meshopt buffer indices without mutating the target", () => {
    const cases: Array<[string, (source: Model3DFile) => void, RegExp]> = [
      [
        "out-of-range bufferView.buffer",
        (source) => {
          source.json.bufferViews![0].buffer = 99;
        },
        /names buffer 99/
      ],
      [
        "out-of-range meshopt ext.buffer",
        (source) => {
          source.json.bufferViews![0].extensions = {
            EXT_meshopt_compression: { buffer: 42, byteOffset: 0, byteLength: 8 }
          };
        },
        /EXT_meshopt_compression extension names buffer 42/
      ],
      [
        "negative meshopt ext.buffer",
        (source) => {
          source.json.bufferViews![0].extensions = {
            KHR_meshopt_compression: { buffer: -1, byteOffset: 0, byteLength: 8 }
          };
        },
        /KHR_meshopt_compression extension names buffer -1/
      ]
    ];

    for (const [label, breakSource, pattern] of cases) {
      const target = triangleGlb("target-node");
      const jsonBefore = JSON.stringify(target.json);
      const binBefore = new Uint8Array(target.bin!);
      const source = triangleGlb();
      breakSource(source);

      expect(
        () => applyOperation(target, { op: "add_model", model: "bad" }, { models: new Map([["bad", source]]) }),
        label
      ).toThrow(Model3DOperationError);
      expect(
        () => applyOperation(target, { op: "add_model", model: "bad" }, { models: new Map([["bad", source]]) }),
        label
      ).toThrow(pattern);
      expect(JSON.stringify(target.json), label).toBe(jsonBefore);
      expect(target.bin, label).toEqual(binBefore);
    }
  });
});
