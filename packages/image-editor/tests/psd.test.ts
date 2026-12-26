import { describe, expect, it } from "vitest";
import {
  buildPsdLayerTree,
  type PsdNode,
  type PsdSourceLayer
} from "../src/psd/index.js";

function makeLayer(
  id: string,
  overrides: Partial<PsdSourceLayer> = {}
): PsdSourceLayer {
  return {
    id,
    name: id,
    type: "raster",
    visible: true,
    opacity: 1,
    blendMode: "normal",
    alphaLock: false,
    ...overrides
  };
}

function collectNames(nodes: readonly PsdNode[]): string[] {
  const names: string[] = [];
  for (const node of nodes) {
    names.push(node.name);
    if (node.kind === "group") {
      names.push(...collectNames(node.children));
    }
  }
  return names;
}

describe("buildPsdLayerTree", () => {
  it("promotes layers whose parent is not a group to the root instead of dropping them", () => {
    const rendered: string[] = [];
    const tree = buildPsdLayerTree(
      {
        layers: [
          makeLayer("base"),
          makeLayer("child-of-raster", { parentId: "base" })
        ]
      },
      (id) => {
        rendered.push(id);
        return null;
      }
    );
    expect(rendered).toEqual(["base", "child-of-raster"]);
    expect(tree.map((node) => node.name)).toEqual(["base", "child-of-raster"]);
  });

  it("promotes self-parented layers and groups without dropping them or their children", () => {
    const rendered: string[] = [];
    const tree = buildPsdLayerTree(
      {
        layers: [
          makeLayer("self-raster", { parentId: "self-raster" }),
          makeLayer("self-group", { type: "group", parentId: "self-group" }),
          makeLayer("leaf", { parentId: "self-group" })
        ]
      },
      (id) => {
        rendered.push(id);
        return null;
      }
    );
    expect(rendered).toEqual(["self-raster", "leaf"]);
    expect(tree).toMatchObject([
      { kind: "layer", name: "self-raster" },
      {
        kind: "group",
        name: "self-group",
        children: [{ kind: "layer", name: "leaf" }]
      }
    ]);
  });

  it("breaks group parent cycles so cyclic groups and their descendants are preserved", () => {
    const rendered: string[] = [];
    const tree = buildPsdLayerTree(
      {
        layers: [
          makeLayer("leaf-under-a", { parentId: "group-a" }),
          makeLayer("sub-under-a", { type: "group", parentId: "group-a" }),
          makeLayer("leaf-under-sub", { parentId: "sub-under-a" }),
          makeLayer("group-a", { type: "group", parentId: "group-b" }),
          makeLayer("group-b", { type: "group", parentId: "group-a" })
        ]
      },
      (id) => {
        rendered.push(id);
        return null;
      }
    );
    expect(rendered).toEqual(["leaf-under-a", "leaf-under-sub"]);
    expect(collectNames(tree).sort()).toEqual([
      "group-a",
      "group-b",
      "leaf-under-a",
      "leaf-under-sub",
      "sub-under-a"
    ]);
  });
});
