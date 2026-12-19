import { describe, expect, it } from "vitest";
import { ALL_SHADERS, moduleKey } from "@nodetool-ai/gpu/pool";
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import {
  CustomShaderNode,
  LIVE_CUSTOM_SHADER_NODES,
  LIVE_SHADER_CATALOG_NODES,
  PUBLISHED_SHADER_MODULES,
  VideoOutNode,
  catalogShaderNodeType,
  registerLiveImageNodes
} from "../src/index.js";

function uniformFieldNames(node: (typeof LIVE_SHADER_CATALOG_NODES)[number]): string[] {
  return node.liveDescriptor.uniforms.map((entry) =>
    "expression" in entry ? entry.field : entry.property
  );
}

describe("generated shader catalog nodes", () => {
  it("generates exactly one node type per published shader catalog module", () => {
    const published = ALL_SHADERS.filter((m) => m.surface === "published");
    expect(PUBLISHED_SHADER_MODULES).toHaveLength(published.length);
    expect(LIVE_SHADER_CATALOG_NODES).toHaveLength(published.length);

    const expectedTypes = published.map((m) => catalogShaderNodeType(m.id, m.version));
    const actualTypes = LIVE_SHADER_CATALOG_NODES.map((node) => node.nodeType);
    expect(actualTypes).toEqual(expectedTypes);
    expect(new Set(actualTypes).size).toBe(actualTypes.length);
  });

  it("agrees 1:1 with each catalog module on uniform fields, properties, and I/O contracts", () => {
    const byKey = new Map(
      ALL_SHADERS.map((module) => [moduleKey(module.id, module.version), module])
    );

    for (const node of LIVE_SHADER_CATALOG_NODES) {
      const module = byKey.get(node.shaderModuleKey);
      expect(module, `missing catalog module ${node.shaderModuleKey}`).toBeDefined();

      const catalogUniformFields = Object.keys(
        (module!.params as { propTypes: Record<string, unknown> }).propTypes
      );
      const descriptorUniformFields = uniformFieldNames(node);
      expect(
        descriptorUniformFields,
        `${node.nodeType} descriptor uniforms must match ${node.shaderModuleKey} params`
      ).toEqual(catalogUniformFields);

      const declaredProps = new Set(node.getDeclaredProperties().map((p) => p.name));
      for (const field of catalogUniformFields) {
        expect(
          declaredProps.has(field),
          `${node.nodeType} missing declared property for uniform ${field}`
        ).toBe(true);
      }
      for (const inputName of Object.keys(module!.io.inputs)) {
        expect(
          declaredProps.has(inputName),
          `${node.nodeType} missing declared property for texture input ${inputName}`
        ).toBe(true);
        expect(node.liveDescriptor.textureInputs[inputName]).toBeDefined();
        expect(node.liveDescriptor.textureInputs[inputName]?.colorSpace).toBe(
          module!.io.inputs[inputName]?.colorSpace
        );
        expect(node.liveDescriptor.textureInputs[inputName]?.alpha).toBe(
          module!.io.inputs[inputName]?.alpha
        );
      }

      expect(node.liveDescriptor.module).toBe(moduleKey(module!.id, module!.version));
      expect(node.liveDescriptor.texture.colorSpace).toBe(module!.io.output.colorSpace);
      expect(node.liveDescriptor.texture.alpha).toBe("premultiplied");
    }
  });

  it("detects uniform field drift (positive control)", () => {
    const grade = LIVE_SHADER_CATALOG_NODES.find(
      (node) => node.shaderModuleKey === "color.grade@1"
    );
    expect(grade).toBeDefined();
    const drifted = [...uniformFieldNames(grade!), "unexpectedExtraUniform"];
    const catalogFields = Object.keys(
      (
        ALL_SHADERS.find((m) => moduleKey(m.id, m.version) === "color.grade@1")!
          .params as { propTypes: Record<string, unknown> }
      ).propTypes
    );
    expect(drifted).not.toEqual(catalogFields);
  });

  it("registers generated shader nodes, CustomShader, and VideoOut cleanly into a NodeRegistry", () => {
    const registry = new NodeRegistry();
    registerLiveImageNodes(registry);
    expect(registry.getClass(VideoOutNode.nodeType)).toBe(VideoOutNode);
    expect(registry.getClass(CustomShaderNode.nodeType)).toBe(CustomShaderNode);
    expect(LIVE_CUSTOM_SHADER_NODES).toContain(CustomShaderNode);
    expect(CustomShaderNode.liveDescriptor.kind).toBe("custom-shader");
    expect(CustomShaderNode.liveDescriptor.sourceProperty).toBe("code");
    for (const node of LIVE_SHADER_CATALOG_NODES) {
      expect(registry.getClass(node.nodeType)).toBe(node);
    }
  });
});
