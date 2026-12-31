import { expect, it, vi } from "vitest";
import { exportModel } from "../src/exportModel.js";
import { importModelFile } from "../src/importModel.js";

const loaded = vi.hoisted(() => new Set<string>());

vi.mock("three/examples/jsm/loaders/FBXLoader.js", () => {
  loaded.add("FBXLoader");
  return { FBXLoader: vi.fn() };
});
vi.mock("three/examples/jsm/exporters/USDZExporter.js", () => {
  loaded.add("USDZExporter");
  return { USDZExporter: vi.fn() };
});
vi.mock("three/examples/jsm/exporters/GLTFExporter.js", () => {
  loaded.add("GLTFExporter");
  return { GLTFExporter: vi.fn() };
});

it("round-trips an OBJ without loading unrelated file formats", async () => {
  const file = new File(
    ["v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"],
    "triangle.obj"
  );
  const model = await importModelFile(file);
  const encoded = await exportModel(model, "obj");
  expect(await encoded.text()).toContain("v 1 0 0");
  expect([...loaded]).toEqual([]);
});
