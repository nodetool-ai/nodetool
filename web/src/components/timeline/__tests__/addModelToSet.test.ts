import {
  applyOperation,
  createModel3DFile,
  listScene,
  parseModel3D,
  serializeModel3D
} from "@nodetool-ai/model3d";

import { blockoutSetBytes } from "../../../editor_host/timeline/components/model3dSet";
import {
  groundPointUnder,
  mergeModelIntoSet,
  modelObjectName
} from "../../../editor_host/timeline/components/addModelToSet";

const crateBytes = (): Uint8Array => {
  const file = createModel3DFile("Crate");
  file.format = "glb";
  applyOperation(file, { op: "add_object", kind: "box", name: "Box" });
  return serializeModel3D(file);
};

describe("mergeModelIntoSet", () => {
  it("adds the model to the set as one object named after the file", () => {
    const merged = mergeModelIntoSet(
      blockoutSetBytes("Set"),
      crateBytes(),
      "Crate.final.glb",
      [1, 0, -2]
    );
    expect(merged.contentType).toBe("model/gltf-binary");
    expect(merged.object).toMatchObject({ name: "Crate.final", position: [1, 0, -2] });
    const names = listScene(parseModel3D(merged.bytes).json).map((o) => o.name);
    expect(names).toEqual(["Ground", "Crate.final", "Crate.final Pivot", "Box"]);
  });

  it("reports a .gltf whose buffer is a separate file", () => {
    const source = createModel3DFile("Linked");
    applyOperation(source, { op: "add_object", kind: "box" });
    source.json.buffers = [{ byteLength: 10, uri: "linked.bin" }];
    expect(() =>
      mergeModelIntoSet(
        blockoutSetBytes("Set"),
        serializeModel3D(source),
        "Linked.gltf",
        [0, 0, 0]
      )
    ).toThrow(/separate file "linked.bin"/);
  });
});

describe("modelObjectName", () => {
  it("drops the glTF extension and falls back to Model", () => {
    expect(modelObjectName("Chair.glb")).toBe("Chair");
    expect(modelObjectName(".gltf")).toBe("Model");
  });
});

describe("groundPointUnder", () => {
  it("puts the model on the ground under the camera target", () => {
    expect(groundPointUnder([2, 1.5, -3])).toEqual([2, 0, -3]);
    expect(groundPointUnder(null)).toEqual([0, 0, 0]);
  });
});
