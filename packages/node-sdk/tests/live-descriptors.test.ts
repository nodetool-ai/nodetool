import { describe, expect, it } from "vitest";
import {
  BaseNode,
  collectLiveDescriptors,
  liveExpr,
  type LiveControlDescriptor,
  type LiveShaderDescriptor
} from "../src/index.js";

describe("live descriptors and expression helper", () => {
  it("builds nested uniform expressions with automatic literal lifting", () => {
    const levels = liveExpr.bind(
      "levels",
      liveExpr.pow(2, liveExpr.clamp(liveExpr.prop("bits", 4), 1, 8))
    );
    expect(levels).toEqual({
      field: "levels",
      expression: {
        kind: "operation",
        op: "pow",
        inputs: [
          { kind: "literal", value: 2 },
          {
            kind: "operation",
            op: "min",
            inputs: [
              {
                kind: "operation",
                op: "max",
                inputs: [
                  { kind: "property", property: "bits", default: 4 },
                  { kind: "literal", value: 1 }
                ]
              },
              { kind: "literal", value: 8 }
            ]
          }
        ]
      }
    });
  });

  it("constructs time, output, arithmetic, remap, and vector expressions", () => {
    expect(liveExpr.seconds()).toEqual({ kind: "operation", op: "time.seconds", inputs: [] });
    expect(liveExpr.beats()).toEqual({ kind: "operation", op: "time.beats", inputs: [] });
    expect(liveExpr.dt()).toEqual({ kind: "operation", op: "time.dt", inputs: [] });
    expect(liveExpr.frame()).toEqual({ kind: "operation", op: "time.frame", inputs: [] });
    expect(liveExpr.outputWidth()).toEqual({ kind: "operation", op: "output.width", inputs: [] });
    expect(liveExpr.outputHeight()).toEqual({ kind: "operation", op: "output.height", inputs: [] });
    expect(liveExpr.remap(liveExpr.prop("x", 0.5), 0, 1, 10, 20)).toEqual({
      kind: "operation",
      op: "remap",
      inputs: [
        { kind: "property", property: "x", default: 0.5 },
        { kind: "literal", value: 0 },
        { kind: "literal", value: 1 },
        { kind: "literal", value: 10 },
        { kind: "literal", value: 20 }
      ]
    });
    expect(liveExpr.vec3(1, 2, 3)).toEqual({
      kind: "operation",
      op: "vec3",
      inputs: [
        { kind: "literal", value: 1 },
        { kind: "literal", value: 2 },
        { kind: "literal", value: 3 }
      ]
    });
    expect(liveExpr.value("gain", 0.5)).toEqual({ property: "gain", default: 0.5 });
  });

  it("collects static liveDescriptor entries from node classes and skips batch-only nodes", () => {
    class BatchOnlyNode extends BaseNode {
      static readonly nodeType = "test.BatchOnly";
      static readonly title = "Batch Only";
      static readonly description = "";
      async process(): Promise<Record<string, unknown>> {
        return {};
      }
    }

    class ControlSampleNode extends BaseNode {
      static readonly nodeType = "test.ControlSample";
      static readonly title = "Control Sample";
      static readonly description = "";
      static readonly liveDescriptor: LiveControlDescriptor = {
        kind: "control",
        op: "add",
        output: "output",
        inputs: [liveExpr.value("a", 0), liveExpr.value("b", 1)]
      };
      async process(): Promise<Record<string, unknown>> {
        return {};
      }
    }

    class ShaderSampleNode extends BaseNode {
      static readonly nodeType = "test.ShaderSample";
      static readonly title = "Shader Sample";
      static readonly description = "";
      static readonly liveDescriptor: LiveShaderDescriptor = {
        kind: "shader",
        module: "color.invert@1",
        output: "output",
        textureInputs: { source: { colorSpace: "encoded-sdr", alpha: "premultiplied" } },
        uniforms: [liveExpr.bind("amount", 1)],
        texture: {
          format: "rgba8unorm",
          colorSpace: "encoded-sdr",
          alpha: "premultiplied",
          size: { kind: "input", input: "source", scale: 1 }
        },
        retention: "retained"
      };
      async process(): Promise<Record<string, unknown>> {
        return {};
      }
    }

    const map = collectLiveDescriptors([BatchOnlyNode, ControlSampleNode, ShaderSampleNode]);
    expect([...map.keys()]).toEqual(["test.ControlSample", "test.ShaderSample"]);
    expect(map.get("test.ControlSample")).toEqual(ControlSampleNode.liveDescriptor);
    expect(map.get("test.ShaderSample")).toEqual(ShaderSampleNode.liveDescriptor);
  });
});
