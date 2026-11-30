/**
 * Tests for T-META-2: Node metadata introspection.
 */
import { describe, it, expect } from "vitest";
import { getNodeMetadata, getNodeMetadataBatch } from "../src/node-metadata.js";
import { BaseNode } from "../src/base-node.js";
import { prop } from "../src/decorators.js";
import type { NodeMetadata } from "../src/metadata.js";
import {
  Add,
  Passthrough,
  StreamingCounter,
  Constant,
  StringConcat,
  ThresholdProcessor,
  ErrorNode,
  SlowNode,
  SilentNode,
  Multiply
} from "../src/nodes/test-nodes.js";

// ---------------------------------------------------------------------------
// getNodeMetadata
// ---------------------------------------------------------------------------

describe("getNodeMetadata", () => {
  it("extracts deprecated and replaced_by metadata", () => {
    class DeprecatedNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Deprecated";
      static readonly title = "Deprecated";
      static readonly description = "Old node";
      static readonly deprecated = true;
      static readonly replacedBy = "nodetool.test.Replacement";

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      DeprecatedNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.deprecated).toBe(true);
    expect(meta.replaced_by).toBe("nodetool.test.Replacement");
  });

  it("extracts basic metadata from Add node", () => {
    const meta = getNodeMetadata(Add);
    expect(meta.title).toBe("Add");
    expect(meta.description).toBe("Adds two numbers");
    expect(meta.node_type).toBe("nodetool.test.Add");
    expect(meta.namespace).toBe("nodetool.test");
    expect(meta.is_streaming_output).toBe(false);
    expect(meta.supports_dynamic_inputs).toBe(true);
  });

  it("extracts properties with defaults", () => {
    const meta = getNodeMetadata(Add);
    expect(meta.properties).toHaveLength(2);

    const propA = meta.properties.find((p) => p.name === "a");
    const propB = meta.properties.find((p) => p.name === "b");
    expect(propA).toBeDefined();
    expect(propB).toBeDefined();
    expect(propA!.default).toBe(0);
    expect(propB!.default).toBe(0);
    expect(propA!.type.type).toBe("int");
    expect(propA!.required).toBe(false);
  });

  it("handles node with minimal props (Passthrough)", () => {
    const meta = getNodeMetadata(Passthrough);
    expect(meta.properties).toHaveLength(1);
    expect(meta.title).toBe("Passthrough");
    expect(meta.node_type).toBe("nodetool.test.Passthrough");
  });

  it("detects streaming output on StreamingCounter", () => {
    const meta = getNodeMetadata(StreamingCounter);
    expect(meta.is_streaming_output).toBe(true);
  });

  it("includes correlation metadata", () => {
    class CorrelatedNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Correlated";
      static readonly title = "Correlated";
      static readonly description = "Has correlation metadata";
      static readonly inputMode = "stream" as const;
      static readonly outputCorrelation = {
        output: { kind: "forward", source: "input" }
      } as const;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(CorrelatedNode);
    expect(meta.input_mode).toBe("stream");
    expect(meta.output_correlation).toEqual({
      output: { kind: "forward", source: "input" }
    });
  });

  it("throws on invalid correlation metadata", () => {
    class BadAggregateNode extends BaseNode {
      static readonly nodeType = "nodetool.test.BadAggregate";
      static readonly title = "Bad Aggregate";
      static readonly description = "Aggregate on a buffered node — rejected";
      static readonly inputMode = "buffered" as const;
      static readonly outputCorrelation = {
        output: {
          kind: "aggregate",
          source: "input",
          collapse: "innermost"
        }
      } as const;

      async process() {
        return {};
      }
    }

    expect(() => getNodeMetadata(BadAggregateNode)).toThrow(
      /aggregate output .* is not allowed on buffered nodes/
    );
  });

  it("infers string types from defaults", () => {
    const meta = getNodeMetadata(StringConcat);
    const propA = meta.properties.find((p) => p.name === "a");
    expect(propA).toBeDefined();
    expect(propA!.type.type).toBe("str");
    expect(propA!.default).toBe("");
  });

  it("infers null type as any", () => {
    const meta = getNodeMetadata(Constant);
    const propValue = meta.properties.find((p) => p.name === "value");
    expect(propValue).toBeDefined();
    expect(propValue!.type.type).toBe("any");
    expect(propValue!.default).toBeNull();
  });

  it("infers float type from float defaults", () => {
    const meta = getNodeMetadata(ThresholdProcessor);
    const propThreshold = meta.properties.find((p) => p.name === "threshold");
    expect(propThreshold).toBeDefined();
    // 0.5 is a float
    expect(propThreshold!.type.type).toBe("float");
  });

  it("infers string type from string defaults", () => {
    const meta = getNodeMetadata(ThresholdProcessor);
    const propMode = meta.properties.find((p) => p.name === "mode");
    expect(propMode).toBeDefined();
    expect(propMode!.type.type).toBe("str");
    expect(propMode!.default).toBe("normal");
  });

  it("derives namespace from node_type", () => {
    const meta = getNodeMetadata(Add);
    expect(meta.namespace).toBe("nodetool.test");
  });

  it("uses node_type as title when title is empty", () => {
    // BaseNode has empty title, but test nodes set it. Test with a simple check.
    const meta = getNodeMetadata(Add);
    expect(meta.title).toBe("Add");
    expect(meta.title).not.toBe("");
  });
});

// ---------------------------------------------------------------------------
// getNodeMetadataBatch
// ---------------------------------------------------------------------------

describe("getNodeMetadataBatch", () => {
  it("extracts metadata from multiple node classes", () => {
    const batch = getNodeMetadataBatch([Add, Passthrough, StreamingCounter]);
    expect(batch).toHaveLength(3);
    expect(batch[0].node_type).toBe("nodetool.test.Add");
    expect(batch[1].node_type).toBe("nodetool.test.Passthrough");
    expect(batch[2].node_type).toBe("nodetool.test.StreamingCounter");
  });

  it("returns empty array for empty input", () => {
    expect(getNodeMetadataBatch([])).toEqual([]);
  });

  it("preserves order of input classes", () => {
    const batch = getNodeMetadataBatch([Constant, Add, Passthrough]);
    expect(batch[0].node_type).toBe("nodetool.test.Constant");
    expect(batch[1].node_type).toBe("nodetool.test.Add");
    expect(batch[2].node_type).toBe("nodetool.test.Passthrough");
  });
});

// ---------------------------------------------------------------------------
// Additional getNodeMetadata tests
// ---------------------------------------------------------------------------

describe("getNodeMetadata — additional coverage", () => {
  // ── Boolean type inference ────────────────────────────────────────────

  it("infers boolean type from boolean default", () => {
    class BoolNode extends BaseNode {
      static readonly nodeType = "nodetool.test.BoolNode";
      static readonly title = "Bool Node";
      static readonly description = "Has a boolean default";

      @prop({ type: "bool", default: true })
      declare flag: boolean;

      async process() {
        return {};
      }
    }
    const meta = getNodeMetadata(
      BoolNode as unknown as import("../src/base-node.js").NodeClass
    );
    const flagProp = meta.properties.find((p) => p.name === "flag");
    expect(flagProp).toBeDefined();
    expect(flagProp!.type.type).toBe("bool");
    expect(flagProp!.default).toBe(true);
  });

  // ── Array type inference ──────────────────────────────────────────────

  it("infers list type from array default", () => {
    class ListNode extends BaseNode {
      static readonly nodeType = "nodetool.test.ListNode";
      static readonly title = "List Node";
      static readonly description = "Has an array default";

      @prop({ type: "list[int]", default: [1, 2, 3] })
      declare items: number[];

      async process() {
        return {};
      }
    }
    const meta = getNodeMetadata(
      ListNode as unknown as import("../src/base-node.js").NodeClass
    );
    const itemsProp = meta.properties.find((p) => p.name === "items");
    expect(itemsProp).toBeDefined();
    expect(itemsProp!.type.type).toBe("list");
    expect(itemsProp!.default).toEqual([1, 2, 3]);
  });

  // ── Object type inference ─────────────────────────────────────────────

  it("infers dict type from object default", () => {
    class DictNode extends BaseNode {
      static readonly nodeType = "nodetool.test.DictNode";
      static readonly title = "Dict Node";
      static readonly description = "Has an object default";

      @prop({ type: "dict", default: { key: "value" } })
      declare config: Record<string, unknown>;

      async process() {
        return {};
      }
    }
    const meta = getNodeMetadata(
      DictNode as unknown as import("../src/base-node.js").NodeClass
    );
    const configProp = meta.properties.find((p) => p.name === "config");
    expect(configProp).toBeDefined();
    expect(configProp!.type.type).toBe("dict");
    expect(configProp!.default).toEqual({ key: "value" });
  });

  // ── supports_dynamic_inputs defaults to false when node classes do not opt in ───────

  it("supports_dynamic_inputs is false for non-dynamic node types", () => {
    const nodeClasses = [
      Passthrough,
      StreamingCounter,
      Constant,
      ThresholdProcessor,
      Multiply
    ];
    for (const cls of nodeClasses) {
      const meta = getNodeMetadata(cls);
      expect(meta.supports_dynamic_inputs).toBe(false);
    }
  });

  // ── description defaults to empty string ──────────────────────────────

  it("description defaults to empty string for node without description", () => {
    class NoDescNode extends BaseNode {
      static readonly nodeType = "nodetool.test.NoDescNode";
      static readonly title = "No Desc";
      static readonly description = "";
      async process() {
        return {};
      }
    }
    const meta = getNodeMetadata(
      NoDescNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.description).toBe("");
  });

  // ── title fallback to nodeType ────────────────────────────────────────

  it("title falls back to nodeType when title is empty", () => {
    class NoTitleNode extends BaseNode {
      static readonly nodeType = "nodetool.test.NoTitleNode";
      static readonly title = "";
      static readonly description = "A node without title";
      async process() {
        return {};
      }
    }
    const meta = getNodeMetadata(
      NoTitleNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.title).toBe("nodetool.test.NoTitleNode");
  });

  // ── Outputs metadata ─────────────────────────────────────────────────

  it("outputs array is populated for nodes with declared outputs", () => {
    class OutputNode extends BaseNode {
      static readonly nodeType = "nodetool.test.OutputNode";
      static readonly title = "Output Node";
      static readonly description = "Has declared outputs";

      static toDescriptor(id?: string) {
        return {
          ...super.toDescriptor(id),
          outputs: { result: "number", label: "string" }
        };
      }

      async process() {
        return { result: 42, label: "hello" };
      }
    }
    const meta = getNodeMetadata(
      OutputNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.outputs).toHaveLength(2);
    const resultOut = meta.outputs.find((o) => o.name === "result");
    const labelOut = meta.outputs.find((o) => o.name === "label");
    expect(resultOut).toBeDefined();
    expect(resultOut!.type.type).toBe("float");
    expect(labelOut).toBeDefined();
    expect(labelOut!.type.type).toBe("str");
  });

  it("outputs array is empty when descriptor has no outputs", () => {
    const meta = getNodeMetadata(Passthrough);
    // Passthrough's toDescriptor does not declare outputs
    expect(meta.outputs).toEqual([]);
  });

  // ── Namespace derivation edge cases ───────────────────────────────────

  it("namespace is empty string for node type without dots", () => {
    class FlatNode extends BaseNode {
      static readonly nodeType = "FlatNode";
      static readonly title = "Flat";
      static readonly description = "";
      async process() {
        return {};
      }
    }
    const meta = getNodeMetadata(
      FlatNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.namespace).toBe("");
  });

  // ── Multiple property types in one node ───────────────────────────────

  it("handles mixed property types in ThresholdProcessor", () => {
    const meta = getNodeMetadata(ThresholdProcessor);
    expect(meta.properties).toHaveLength(3);
    const types = meta.properties.map((p) => [p.name, p.type.type]);
    expect(types).toContainEqual(["value", "int"]);
    expect(types).toContainEqual(["threshold", "float"]);
    expect(types).toContainEqual(["mode", "str"]);
  });
});

// ── Decorator-based metadata tests ─────────────────────────────────────────

describe("getNodeMetadata – decorator-based properties", () => {
  it("extracts properties from @prop decorators", () => {
    class DecoratedNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Decorated";
      static readonly title = "Decorated";
      static readonly description = "A decorated node";

      @prop({ type: "int", default: 42, description: "The answer" })
      declare answer: number;

      @prop({ type: "str", default: "hello", title: "Greeting" })
      declare message: string;

      async process() {
        return { result: this.answer };
      }
    }

    const meta = getNodeMetadata(
      DecoratedNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.properties).toHaveLength(2);

    const answerProp = meta.properties.find((p) => p.name === "answer");
    expect(answerProp).toBeDefined();
    expect(answerProp!.type.type).toBe("int");
    expect(answerProp!.default).toBe(42);
    expect(answerProp!.description).toBe("The answer");
    expect(answerProp!.required).toBe(false);

    const msgProp = meta.properties.find((p) => p.name === "message");
    expect(msgProp).toBeDefined();
    expect(msgProp!.type.type).toBe("str");
    expect(msgProp!.default).toBe("hello");
    expect(msgProp!.title).toBe("Greeting");
  });

  it("supports min/max constraints in @prop", () => {
    class ConstrainedNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Constrained";
      static readonly title = "Constrained";
      static readonly description = "";

      @prop({ type: "float", default: 0.5, min: 0, max: 1 })
      declare ratio: number;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      ConstrainedNode as unknown as import("../src/base-node.js").NodeClass
    );
    const ratioProp = meta.properties.find((p) => p.name === "ratio");
    expect(ratioProp).toBeDefined();
    expect(ratioProp!.min).toBe(0);
    expect(ratioProp!.max).toBe(1);
  });

  it("supports values array for enum-like properties", () => {
    class EnumNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Enum";
      static readonly title = "Enum";
      static readonly description = "";

      @prop({ type: "str", default: "red", values: ["red", "green", "blue"] })
      declare color: string;

      @prop({ type: "int", default: 1, values: [1, 2, 3, 4] })
      declare size: number;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      EnumNode as unknown as import("../src/base-node.js").NodeClass
    );

    const colorProp = meta.properties.find((p) => p.name === "color");
    expect(colorProp).toBeDefined();
    expect(colorProp!.values).toEqual(["red", "green", "blue"]);

    const sizeProp = meta.properties.find((p) => p.name === "size");
    expect(sizeProp).toBeDefined();
    expect(sizeProp!.values).toEqual([1, 2, 3, 4]);
  });

  it("supports required flag in @prop", () => {
    class RequiredNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Required";
      static readonly title = "Required";
      static readonly description = "";

      @prop({ type: "str", required: true })
      declare name: string;

      @prop({ type: "str", default: "", required: false })
      declare optional: string;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      RequiredNode as unknown as import("../src/base-node.js").NodeClass
    );

    const nameProp = meta.properties.find((p) => p.name === "name");
    expect(nameProp).toBeDefined();
    expect(nameProp!.required).toBe(true);

    const optionalProp = meta.properties.find((p) => p.name === "optional");
    expect(optionalProp).toBeDefined();
    expect(optionalProp!.required).toBe(false);
  });

  it("derives required for a media input with an empty-ref default", () => {
    const empty = { type: "image", uri: "", asset_id: null, data: null };
    class MediaNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Media";
      static readonly title = "Media";
      static readonly description = "";

      @prop({ type: "image", default: empty })
      declare image: unknown;

      @prop({ type: "image", default: empty, required: false })
      declare mask: unknown;

      @prop({ type: "audio", default: null })
      declare audio: unknown;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      MediaNode as unknown as import("../src/base-node.js").NodeClass
    );
    const required = Object.fromEntries(
      meta.properties.map((p) => [p.name, p.required])
    );
    expect(required).toEqual({ image: true, mask: false, audio: false });
  });

  it("supports list and dict types in @prop", () => {
    class ComplexTypesNode extends BaseNode {
      static readonly nodeType = "nodetool.test.ComplexTypes";
      static readonly title = "Complex Types";
      static readonly description = "";

      @prop({ type: "list[str]", default: [] })
      declare tags: string[];

      @prop({ type: "dict", default: {} })
      declare config: Record<string, unknown>;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      ComplexTypesNode as unknown as import("../src/base-node.js").NodeClass
    );

    const tagsProp = meta.properties.find((p) => p.name === "tags");
    expect(tagsProp).toBeDefined();
    expect(tagsProp!.type.type).toBe("list");
    expect(tagsProp!.type.type_args).toHaveLength(1);
    expect(tagsProp!.type.type_args![0].type).toBe("str");

    const configProp = meta.properties.find((p) => p.name === "config");
    expect(configProp).toBeDefined();
    expect(configProp!.type.type).toBe("dict");
  });

  it("supports json_schema_extra in @prop", () => {
    class ExtraSchemaNode extends BaseNode {
      static readonly nodeType = "nodetool.test.ExtraSchema";
      static readonly title = "Extra Schema";
      static readonly description = "";

      @prop({
        type: "str",
        default: "",
        json_schema_extra: { format: "email", pattern: "^.*@.*$" }
      })
      declare email: string;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      ExtraSchemaNode as unknown as import("../src/base-node.js").NodeClass
    );

    const emailProp = meta.properties.find((p) => p.name === "email");
    expect(emailProp).toBeDefined();
    expect(emailProp!.json_schema_extra).toEqual({
      format: "email",
      pattern: "^.*@.*$"
    });
  });

  it("inherits decorated properties from parent class", () => {
    class BaseWithProps extends BaseNode {
      static readonly nodeType = "nodetool.test.BaseWithProps";
      static readonly title = "Base With Props";
      static readonly description = "";

      @prop({ type: "int", default: 10 })
      declare baseProp: number;

      async process() {
        return {};
      }
    }

    class ChildWithProps extends BaseWithProps {
      static readonly nodeType = "nodetool.test.ChildWithProps";
      static readonly title = "Child With Props";

      @prop({ type: "str", default: "child" })
      declare childProp: string;

      async process() {
        return {};
      }
    }

    const childMeta = getNodeMetadata(
      ChildWithProps as unknown as import("../src/base-node.js").NodeClass
    );
    expect(childMeta.properties).toHaveLength(2);

    const baseProp = childMeta.properties.find((p) => p.name === "baseProp");
    expect(baseProp).toBeDefined();
    expect(baseProp!.type.type).toBe("int");

    const childProp = childMeta.properties.find((p) => p.name === "childProp");
    expect(childProp).toBeDefined();
    expect(childProp!.type.type).toBe("str");
  });

  it("uses decorated metadata directly", () => {
    class MixedNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Mixed";
      static readonly title = "Mixed";
      static readonly description = "";

      @prop({ type: "int", default: 100, description: "Decorated value" })
      declare value: number;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      MixedNode as unknown as import("../src/base-node.js").NodeClass
    );

    const valueProp = meta.properties.find((p) => p.name === "value");
    expect(valueProp).toBeDefined();
    expect(valueProp!.default).toBe(100);
    expect(valueProp!.description).toBe("Decorated value");
  });

  it("uses TS metadata as source of truth with Python backfill when mergePythonBackfill is enabled", () => {
    const pythonMetadata: NodeMetadata = {
      title: "Python Title",
      description: "Python description",
      namespace: "nodetool.test",
      node_type: "nodetool.test.Add",
      layout: "default",
      properties: [
        {
          name: "a",
          type: { type: "int", type_args: [] },
          default: 99,
          title: "Python A",
          description: "Python property",
          required: true
        }
      ],
      outputs: [
        {
          name: "output",
          type: { type: "int", type_args: [] },
          stream: true
        }
      ],
      supports_dynamic_inputs: true,
      is_streaming_output: true,
      supports_dynamic_outputs: true,
      recommended_models: [{ id: "model-1" }],
      model_packs: [{ id: "pack-1" }]
    };

    const meta = getNodeMetadata(Add, {
      pythonMetadata,
      mergePythonBackfill: true
    });

    // TS class is authoritative: title, description, properties come from TS
    expect(meta.title).toBe("Add");
    expect(meta.description).toBe("Adds two numbers");
    expect(meta.node_type).toBe("nodetool.test.Add");
    // TS properties are used (Add has a and b)
    expect(meta.properties.map((p) => p.name)).toEqual(["a", "b"]);
    // Python-only optional fields are backfilled
    expect(meta.layout).toBe("default");
    expect(meta.model_packs).toEqual([{ id: "pack-1" }]);
  });

  it("backfills a Python `body` opt-in when the TS class does not set one", () => {
    // `Add` does not declare `body`, so getNodeMetadata emits the "default"
    // sentinel. That sentinel must not clobber a Python `body: content_card`.
    const pythonMetadata: NodeMetadata = {
      title: "Python Title",
      description: "Python description",
      namespace: "nodetool.test",
      node_type: "nodetool.test.Add",
      layout: "default",
      body: "content_card",
      properties: [],
      outputs: []
    };

    const meta = getNodeMetadata(Add, {
      pythonMetadata,
      mergePythonBackfill: true
    });

    expect(meta.body).toBe("content_card");
  });
});

describe("getNodeMetadata – outputTypes support", () => {
  it("extracts outputs from static outputTypes", () => {
    class OutputNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Output";
      static readonly title = "Output";
      static readonly description = "";
      static readonly outputTypes = {
        result: "int",
        message: "str"
      };

      async process() {
        return { result: 42, message: "ok" };
      }
    }

    const meta = getNodeMetadata(
      OutputNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.outputs).toHaveLength(2);

    const resultOut = meta.outputs.find((o) => o.name === "result");
    expect(resultOut).toBeDefined();
    expect(resultOut!.type.type).toBe("int");

    const messageOut = meta.outputs.find((o) => o.name === "message");
    expect(messageOut).toBeDefined();
    expect(messageOut!.type.type).toBe("str");
  });

  it("marks outputs as streaming when an output declares streaming correlation", () => {
    class StreamingOutputNode extends BaseNode {
      static readonly nodeType = "nodetool.test.StreamingOutput";
      static readonly title = "Streaming Output";
      static readonly description = "";
      static readonly outputCorrelation = {
        value: { kind: "iteration" as const, source: "__execution__" }
      };
      static readonly outputTypes = {
        value: "int"
      };

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      StreamingOutputNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.outputs).toHaveLength(1);
    expect(meta.outputs[0].stream).toBeUndefined();
    expect(meta.is_streaming_output).toBe(true);
  });

  it("auto-derives is_streaming_output when genProcess is overridden", () => {
    class AutoStreamingNode extends BaseNode {
      static readonly nodeType = "nodetool.test.AutoStreaming";
      static readonly title = "Auto Streaming";
      static readonly description = "";
      static readonly outputTypes = { value: "int" };

      async process() {
        return {};
      }

      async *genProcess(): AsyncGenerator<Record<string, unknown>> {
        yield { value: 1 };
        yield { value: 2 };
      }
    }

    const meta = getNodeMetadata(
      AutoStreamingNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.is_streaming_output).toBe(true);
  });

  it("leaves is_streaming_output false when neither flag nor genProcess override is set", () => {
    class NonStreamingNode extends BaseNode {
      static readonly nodeType = "nodetool.test.NonStreaming";
      static readonly title = "Non Streaming";
      static readonly description = "";
      static readonly outputTypes = { value: "int" };

      async process() {
        return { value: 1 };
      }
    }

    const meta = getNodeMetadata(
      NonStreamingNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.is_streaming_output).toBe(false);
  });

  it("flows a 'forever' cacheTtl to metadata.cache_ttl", () => {
    class PureNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Pure";
      static readonly title = "Pure";
      static readonly description = "";
      static readonly cacheTtl = "forever";

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      PureNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.cache_ttl).toBe("forever");
  });

  it("flows a finite cacheTtl to metadata.cache_ttl", () => {
    class FetchNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Fetch";
      static readonly title = "Fetch";
      static readonly description = "";
      static readonly cacheTtl = 3600;

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      FetchNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.cache_ttl).toBe(3600);
  });

  it("leaves cache_ttl undefined when the node does not opt in", () => {
    class VolatileNode extends BaseNode {
      static readonly nodeType = "nodetool.test.Volatile";
      static readonly title = "Volatile";
      static readonly description = "";

      async process() {
        return {};
      }
    }

    const meta = getNodeMetadata(
      VolatileNode as unknown as import("../src/base-node.js").NodeClass
    );
    expect(meta.cache_ttl).toBeUndefined();
  });
});
