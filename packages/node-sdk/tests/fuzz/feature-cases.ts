/**
 * Graphs and a registry for the validator branches the plain seed registry
 * cannot reach: model catalogs, required model inputs, credentials, choice
 * values, catalog packs and linked scripts. The registry here declares those
 * features and the graphs use them, so the mutation operators in `corpus.ts`
 * run against real branches rather than the `unknown` path.
 */

import type { NodeMetadata } from "../../src/metadata.js";
import type { GraphValidationRegistry } from "../../src/graph-validation.js";
import type { JsScriptLinkLookup } from "../../src/js-script-link.js";
import type { SeedGraph } from "./seeds.js";

const LLM = (provider: string | undefined, id: string | undefined) => ({
  type: "language_model",
  ...(provider === undefined ? {} : { provider }),
  ...(id === undefined ? {} : { id })
});

const MODEL_CATALOG: Record<string, readonly string[] | undefined> = {
  "openai:language_model": [
    "gpt-5",
    "gpt-5-mini",
    "gpt-4o",
    "gpt-4",
    "gpt-4o-long-name",
    "o3"
  ],
  "openai:image_model": [],
  "openai:asr_model": ["gpt", "zzz"],
  "openai:tts_model": ["zzz"]
};

const REQUIRED_INPUTS: Record<string, readonly string[]> = {
  "gpt-5-mini": [
    "prompt",
    "prompt",
    "negative",
    "tags",
    "count",
    "opts",
    "absent",
    "wired",
    "undeclared"
  ]
};

function prop(
  name: string,
  type: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { name, type: { type }, ...extra };
}

const META: Record<string, Partial<NodeMetadata>> = {
  "feat.Media": {
    required_settings: ["FEAT_KEY", "", "FEAT_KEY", "OTHER_KEY"],
    properties: [
      prop("prompt", "str"),
      prop("negative", "str"),
      prop("tags", "list"),
      prop("count", "int"),
      prop("opts", "dict"),
      prop("wired", "str"),
      prop("absent", "str"),
      prop("model", "language_model"),
      prop("models", "list"),
      prop("config", "dict"),
      prop("mode", "str", { values: ["fast", "slow"] }),
      prop("level", "int", { type: { type: "int", values: [1, 2] } }),
      prop("strength", "float", {
        type: { type: "float", values: [0.1, 0.5] }
      }),
      prop("flag", "bool"),
      prop("empty", "str", { values: [] })
    ] as never,
    outputs: [{ name: "output", type: { type: "str" } }] as never
  },
  "feat.Dyn": {
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true,
    properties: [prop("a", "str")] as never,
    outputs: [{ name: "output", type: { type: "str" } }] as never
  },
  "feat.Listy": {
    properties: [prop("items", "list[str]"), prop("single", "str")] as never,
    outputs: [{ name: "output", type: { type: "str" } }] as never
  },
  "nodetool.code.Code": {
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true,
    properties: [
      prop("code", "str"),
      prop("packages", "list"),
      prop("secrets", "list"),
      prop("script", "dict")
    ] as never,
    outputs: [] as never
  },
  "nodetool.control.Loop": {
    properties: [prop("next", "str"), prop("condition", "bool")] as never,
    outputs: [{ name: "output", type: { type: "str" } }] as never
  },
  "nodetool.control.ForEach": {
    properties: [prop("input_list", "list")] as never,
    outputs: [{ name: "output", type: { type: "str" } }] as never
  },
  "nodetool.control.Collect": {
    is_streaming_input: true,
    properties: [prop("input_item", "str")] as never,
    outputs: [{ name: "output", type: { type: "list" } }] as never
  },
  "nodetool.output.Output": {
    properties: [prop("value", "str")] as never,
    outputs: [] as never
  },
  "nodetool.workflows.base_node.Comment": {
    properties: [] as never,
    outputs: [] as never
  },
  // Types a hand-edited graph spells as the number 0 or the boolean false.
  "0": {
    required_settings: ["ZERO_KEY"],
    properties: [
      prop("model", "language_model"),
      prop("label", "int"),
      prop("text", "str")
    ] as never,
    outputs: [{ name: "output", type: { type: "str" } }] as never
  },
  false: {
    is_streaming_input: true,
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true,
    properties: [prop("a", "str")] as never,
    outputs: [] as never
  },
  // Loaded from a package's metadata with no class registered to run it.
  "feat.MetadataOnly": {
    required_settings: ["FEAT_KEY"],
    properties: [] as never,
    outputs: [] as never
  },
  "feat.Untyped": {
    properties: [{ name: "legacy", values: ["a"] }, { name: "bare" }] as never,
    outputs: [] as never
  }
};

const CATALOG_ENTRIES: Record<string, { pack: string } | undefined> = {
  "pack.WithEntry": { pack: "feat-pack" },
  "pack.NoEntry": undefined,
  "pack.Blank": { pack: "" }
};

const CATALOG_PACKS: Record<string, object | undefined> = {
  "pack.WithEntry": { installBytes: 42, installCommand: "npm i feat-pack" },
  "pack.Blank": { installBytes: 0, installCommand: "" }
};

export interface FeatureRegistryOptions {
  /** Drop every optional registry method, as a browser caller would. */
  bare?: boolean;
  providers?: readonly string[];
  /** Leave `listRequiredTextInputs` out while keeping the model catalog. */
  noRequiredInputs?: boolean;
  /** Report one property issue per node the validator hands to the registry. */
  validating?: boolean;
  /** Spell out in that issue everything the registry was handed. */
  echo?: boolean;
  /** Answer `availability` without the catalog entry and pack lookups. */
  noCatalogDetails?: boolean;
  /** List providers without listing their models. */
  noModelLists?: boolean;
}

export function featureRegistry(
  options: FeatureRegistryOptions = {}
): GraphValidationRegistry {
  const metas = new Map<string, NodeMetadata>();
  for (const [type, partial] of Object.entries(META)) {
    metas.set(type, {
      title: type,
      description: "",
      namespace: type.split(".").slice(0, -1).join("."),
      node_type: type,
      properties: [],
      outputs: [],
      ...partial
    } as unknown as NodeMetadata);
  }
  const has = (type: string): boolean =>
    // Executable with no metadata at all.
    type === "feat.Headless" ||
    (type !== "feat.MetadataOnly" && metas.has(type));
  const base: GraphValidationRegistry = {
    has,
    getMetadata: (type) => metas.get(type),
    validateNode: (node, connected) => {
      if (options.echo) {
        const handed = JSON.stringify([node, [...(connected ?? [])]]);
        return [{ message: `checked ${handed}` } as never];
      }
      return options.validating
        ? [{ message: `checked ${node.type}` } as never]
        : [];
    }
  };
  if (options.bare) {
    return base;
  }
  return {
    ...base,
    availability: (type) =>
      type in CATALOG_ENTRIES
        ? "catalog"
        : has(type)
          ? "executable"
          : "unknown",
    ...(options.noCatalogDetails
      ? {}
      : {
          catalogEntry: (type: string) => CATALOG_ENTRIES[type] as never,
          catalogPack: (type: string) => CATALOG_PACKS[type] as never
        }),
    listProviderIds: () => options.providers ?? ["openai", "anthropic"],
    ...(options.noModelLists
      ? {}
      : {
          listModelIds: (provider: string, kind: string) =>
            MODEL_CATALOG[`${provider}:${kind}`]
        }),
    ...(options.noRequiredInputs
      ? {}
      : {
          listRequiredTextInputs: (_provider, _kind, id) => REQUIRED_INPUTS[id]
        })
  };
}

const node = (
  id: string,
  type: string,
  properties: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
) => ({ id, type, properties, ...extra });

const edge = (
  id: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
  extra: Record<string, unknown> = {}
) => ({ id, source, sourceHandle, target, targetHandle, ...extra });

export const FEATURE_GRAPHS: readonly SeedGraph[] = [
  {
    id: "model-selection",
    graph: {
      nodes: [
        node("ok", "feat.Media", { model: LLM("openai", "gpt-5") }),
        // Near misses: same-length ties, a prefix of exactly three characters.
        node("near", "feat.Media", { model: LLM("openai", "gpt-6") }),
        node("firstChar", "feat.Media", { model: LLM("openai", "xpt-5") }),
        node("asr", "feat.Media", {
          model: { type: "asr_model", provider: "openai", id: "gpt-9" }
        }),
        node("tts", "feat.Media", {
          model: { type: "tts_model", provider: "openai", id: "nothing" }
        }),
        node("img", "feat.Media", {
          model: { type: "image_model", provider: "openai", id: "anything" }
        }),
        node("online", "feat.Media", {
          model: LLM("anthropic", "claude-whatever")
        }),
        node("noProvider", "feat.Media", { model: LLM(undefined, "gpt-5") }),
        node("noId", "feat.Media", { model: LLM("openai", undefined) }),
        node("empty", "feat.Media", { model: LLM("", "") }),
        node("badProvider", "feat.Media", { model: LLM("nope", "gpt-5") }),
        node("listed", "feat.Media", {
          models: [LLM("openai", "gpt-5"), LLM("openai", "o4")]
        }),
        node("nested", "feat.Media", {
          config: { inner: { model: LLM("openai", "gpt-4x") } }
        }),
        node("tooDeep", "feat.Media", {
          config: { a: { b: { c: { d: { model: LLM("nope", "x") } } } } }
        }),
        node("listDeep", "feat.Media", {
          models: [[[[[LLM("nope", "x")]]]]]
        }),
        node(
          "dyn",
          "feat.Dyn",
          {},
          {
            dynamic_properties: { extra: LLM("nope", "x") }
          }
        ),
        node("notModel", "feat.Media", {
          config: { type: "language", provider: "nope", id: "x" },
          prompt: [null, 3, "text"]
        })
      ],
      edges: [
        edge("w1", "ok", "output", "wiredModel", "model"),
        edge("w2", "ok", "output", "dyn", "extra")
      ]
    }
  },
  {
    id: "required-model-inputs",
    graph: {
      nodes: [
        node("src", "feat.Media", { model: LLM("openai", "gpt-5") }),
        node("blank", "feat.Media", {
          model: LLM("openai", "gpt-5-mini"),
          prompt: "",
          negative: "   ",
          tags: [],
          count: 0,
          opts: {},
          wired: ""
        }),
        node("filled", "feat.Media", {
          model: LLM("openai", "gpt-5-mini"),
          prompt: "x",
          negative: "y",
          tags: [1],
          count: 1,
          opts: { a: 1 },
          absent: "z",
          wired: "w"
        }),
        node("nullish", "feat.Media", {
          model: LLM("openai", "gpt-5-mini"),
          prompt: null,
          negative: false
        }),
        node("nestedOnly", "feat.Media", {
          config: { model: LLM("openai", "gpt-5-mini") },
          models: [LLM("openai", "gpt-5-mini")]
        }),
        node("noProviderRef", "feat.Media", {
          model: LLM(undefined, "gpt-5-mini")
        }),
        node("noIdRef", "feat.Media", { model: LLM("openai", undefined) }),
        node("undeclaredHost", "feat.Dyn", {
          model: LLM("openai", "gpt-5-mini")
        })
      ],
      edges: [edge("r1", "src", "output", "blank", "wired")]
    }
  },
  {
    id: "choices-and-properties",
    graph: {
      nodes: [
        node("bad", "feat.Media", {
          mode: "medium",
          level: 3,
          strength: 0.3,
          flag: "text"
        }),
        node("good", "feat.Media", { mode: "fast", level: "2", strength: 0.1 }),
        node("typed", "feat.Media", { mode: 7, level: 1, empty: "anything" }),
        node("odd", "feat.Media", { mode: null, level: {}, strength: 0.9 }),
        node("wiredChoice", "feat.Media", { mode: "medium" }),
        node("src", "feat.Media", {}),
        node("misspelled", "feat.Media", {
          promt: "x",
          nmae: "y",
          mode: "fast"
        }),
        node("misspelledOne", "feat.Media", { promt: "x" }),
        node("dynamicOk", "feat.Dyn", { anything: 1 }),
        node(
          "dynamicOwn",
          "feat.Dyn",
          { a: "x", declared: 1 },
          {
            dynamic_properties: { declared: 1 }
          }
        ),
        node("reserved", "feat.Media", { __internal__: 1 }),
        node("handleLeft", "feat.Media", {
          prompt: { __handle: true, source: "src", sourceHandle: "output" },
          tags: [{ __handle: true }, { __handle: false }],
          config: {
            nested: { __handle: true },
            deep: { a: { b: { c: { d: { __handle: true } } } } }
          },
          negative: { __handle: "yes" }
        }),
        node(
          "aliases",
          "feat.Dyn",
          {},
          {
            dynamic_inputs: { x: { type: { type: "string" } } },
            dynamic_outputs: { y: { type: "integer" } }
          }
        )
      ],
      edges: [edge("c1", "src", "output", "wiredChoice", "mode")]
    }
  },
  {
    id: "credentials",
    graph: {
      nodes: [
        node("needs", "feat.Media", {}),
        node("again", "feat.Media", {}),
        node("plain", "feat.Listy", {}),
        node("missingType", "", {}),
        node("code", "nodetool.code.Code", {
          code: "return {};",
          secrets: ["SECRET_A", "", 4, "SECRET_A", "FEAT_KEY"]
        }),
        node("codeNoSecrets", "nodetool.code.Code", {
          code: "return {};",
          secrets: "SECRET_A"
        }),
        node("packed", "pack.WithEntry", {}),
        node("packedBare", "pack.NoEntry", {}),
        node("comment", "nodetool.workflows.base_node.Comment", {}),
        node("fakeComment", "nodetool.workflows.base_node.Other", {}),
        node("shortComment", "Comment", {}),
        node("ghost", "does.Not.Exist", {})
      ],
      edges: []
    }
  },
  {
    id: "handles-and-fan-in",
    graph: {
      nodes: [
        node("s1", "feat.Media", {}),
        node("s2", "feat.Media", {}),
        node(
          "s3",
          "feat.Dyn",
          {},
          {
            dynamic_outputs: { named: { type: "str" } }
          }
        ),
        node("list", "feat.Listy", {}),
        node("scalar", "feat.Listy", {}),
        node(
          "dynList",
          "feat.Dyn",
          {},
          {
            dynamic_inputs: { many: { type: { type: "list", type_args: [] } } }
          }
        ),
        node(
          "dynScalar",
          "feat.Dyn",
          {},
          {
            dynamic_inputs: { one: { type: { type: "str" } } }
          }
        ),
        node("dynUnknown", "feat.Dyn", {}),
        node("loop", "nodetool.control.Loop", {}),
        node("loopBody", "feat.Media", {})
      ],
      edges: [
        edge("f1", "s1", "output", "list", "items"),
        edge("f2", "s2", "output", "list", "items"),
        edge("f3", "s1", "output", "scalar", "single"),
        edge("f4", "s2", "output", "scalar", "single"),
        edge("f5", "s1", "output", "dynList", "many"),
        edge("f6", "s2", "output", "dynList", "many"),
        edge("f7", "s1", "output", "dynScalar", "one"),
        edge("f8", "s2", "output", "dynScalar", "one"),
        edge("f9", "s1", "output", "dynUnknown", "free"),
        edge("f10", "s2", "output", "dynUnknown", "free"),
        edge("f11", "s1", "output", "scalar", "single", {
          edge_type: "control"
        }),
        edge("f12", "s3", "named", "list", "items"),
        edge("f13", "s3", "missing", "list", "single"),
        edge("f14", "s1", "nothing", "list", "single"),
        edge("f15", "s1", "output", "list", "nothing"),
        edge("f16", "s1", "output", "loop", "next"),
        edge("f17", "loop", "output", "loopBody", "prompt"),
        edge("f18", "loopBody", "output", "loop", "next"),
        edge("f19", "loopBody", "output", "loop", "condition"),
        edge("f20", "s1", "__control__", "s2", "__control__"),
        edge("f21", "", "output", "s2", "prompt"),
        edge("f22", "s1", "", "s2", "prompt"),
        edge("f23", "s1", "output", "s2", ""),
        edge("f24", "s1", "__output", "s2", "__prompt"),
        edge("f25", "s1", "output__", "s2", "negative__")
      ]
    }
  },
  {
    id: "linked-scripts",
    graph: {
      nodes: [
        node(
          "linked",
          "nodetool.code.Code",
          {
            code: "return { out: 1 };",
            script: { id: "script-1", version: 2 }
          },
          {
            dynamic_inputs: { text: { type: { type: "str" } } },
            dynamic_outputs: { out: { type: { type: "int" } } }
          }
        ),
        node(
          "drifted",
          "nodetool.code.Code",
          { code: "return {};", script: { id: "script-1", version: 2 } },
          { dynamic_inputs: { extra: { type: { type: "str" } } } }
        ),
        node(
          "gone",
          "nodetool.code.Code",
          { code: "return {};", script: { id: "script-gone", version: 1 } },
          {}
        ),
        node("unlinked", "nodetool.code.Code", {
          code: "return {};",
          script: {}
        }),
        node("wiredCode", "nodetool.code.Code", { code: "return {};" }),
        node("src", "feat.Media", {}),
        node("sink", "feat.Media", {})
      ],
      edges: [
        edge("l1", "src", "output", "linked", "text"),
        edge("l2", "src", "output", "wiredCode", "code"),
        edge("l3", "linked", "out", "sink", "prompt"),
        edge("l4", "linked", "__output__", "sink", "negative")
      ]
    }
  },
  {
    id: "stream-into-output",
    graph: {
      nodes: [
        node("each", "nodetool.control.ForEach"),
        node("each2", "nodetool.control.ForEach"),
        node("relay", "feat.Dyn"),
        node("relayB", "feat.Dyn"),
        node("collect", "nodetool.control.Collect"),
        node("direct", "nodetool.output.Output"),
        node("viaRelay", "nodetool.output.Output"),
        node("collected", "nodetool.output.Output"),
        node("unrelated", "nodetool.output.Output"),
        node("ghost", "nodetool.output.Output")
      ],
      edges: [
        edge("s1", "each", "output", "direct", "value"),
        edge("s2", "each", "output", "relay", "a"),
        edge("s3", "relay", "output", "viaRelay", "value"),
        edge("s4", "each", "output", "relayB", "a"),
        edge("s5", "relayB", "output", "viaRelay", "value"),
        edge("s6", "each", "output", "collect", "input_item"),
        edge("s7", "collect", "output", "collected", "value"),
        edge("s8", "each2", "output", "direct", "value"),
        edge("s9", "relay", "output", "each", "input_list"),
        edge("s10", "", "output", "ghost", "value"),
        edge("s11", "each", "output", "", "value")
      ]
    }
  },
  {
    id: "stream-single-path",
    graph: {
      nodes: [
        node("lone", "nodetool.control.ForEach"),
        node("loneOut", "nodetool.output.Output")
      ],
      edges: [edge("p1", "lone", "output", "loneOut", "value")]
    }
  },
  {
    id: "editor-only-and-aliases",
    graph: {
      nodes: [
        node("group", "x.workflows.base_node.Group", {}),
        node("reroute", "x.workflows.base_node.Reroute", {}),
        node("notEditor", "x.workflows.base_node.Other", {}),
        node("plainGroup", "x.Group", {}),
        node("a", "feat.Media", {}),
        node("b", "feat.Media", {}),
        {
          id: "flowNode",
          type: "feat.Media",
          data: { dynamic_inputs: { d: { type: { type: "str" } } } }
        },
        {
          id: "flowDyn",
          type: "feat.Dyn",
          data: { dynamic_inputs: { d: { type: { type: "str" } } } }
        }
      ],
      edges: [
        {
          id: "k1",
          source: "a",
          sourceHandle: "",
          source_handle: "output",
          target: "b",
          targetHandle: "",
          target_handle: "prompt"
        },
        {
          id: "k2",
          source: "a",
          source_handle: "output",
          target: "b",
          target_handle: "negative"
        },
        { id: "k3", source: 0, sourceHandle: 0, target: 0, targetHandle: 0 },
        {
          id: "k4",
          source: "a",
          sourceHandle: "output",
          target: "b",
          targetHandle: "prompt",
          type: "control"
        },
        {
          id: "k5",
          source: "a",
          sourceHandle: "output",
          target: "b",
          targetHandle: "tags",
          data: { edge_type: "control" }
        },
        {
          source: "a",
          sourceHandle: "output",
          target: "flowDyn",
          targetHandle: "d"
        },
        {
          id: 7,
          source: "a",
          sourceHandle: "output",
          target: "flowNode",
          targetHandle: "d"
        }
      ]
    }
  },
  {
    id: "depth-limits",
    graph: {
      nodes: [
        node("arrays", "feat.Media", {
          prompt: [[[[{ __handle: true }]]]],
          negative: [[[[[{ __handle: true }]]]]],
          models: [[[[LLM("nope", "x")]]]],
          tags: [[[[[LLM("nope", "y")]]]]]
        }),
        node("objects", "feat.Media", {
          config: {
            a: { b: { c: { d: { __handle: true } } } },
            e: { f: { g: { h: { i: { __handle: true } } } } },
            m: { n: { o: { p: LLM("nope", "x") } } },
            q: { r: { s: { t: { u: LLM("nope", "y") } } } }
          }
        })
      ],
      edges: []
    }
  },
  {
    id: "falsy-ids-and-types",
    graph: {
      nodes: [
        { id: 0, type: "nodetool.control.ForEach", data: {}, properties: {} },
        { id: "zeroOut", type: "nodetool.output.Output", data: {} },
        { id: "selfZero", type: 0, data: {} },
        { id: "cycleA", type: false, data: {} },
        { id: "cycleB", type: "feat.Media", data: {} }
      ],
      edges: [
        edge("z1", "0", "output", "zeroOut", "value"),
        edge("z2", "selfZero", "output", "selfZero", "prompt"),
        edge("z3", "cycleA", "output", "cycleB", "prompt"),
        edge("z4", "cycleB", "output", "cycleA", "prompt")
      ]
    }
  },
  {
    id: "edge-spellings",
    graph: {
      nodes: [
        node("m1", "feat.Media"),
        node("m2", "feat.Media"),
        node("m3", "feat.Media"),
        node("m4", "feat.Media"),
        node("m5", "feat.Media"),
        node("snake", "feat.Media"),
        node("blank", "feat.Media"),
        node("modelNode", "feat.Media", { model: LLM("openai", "gpt-5") }),
        node("controlled", "feat.Media", { model: LLM("anthropic", "x") })
      ],
      edges: [
        // Cycles that close only through a control edge, in each spelling.
        edge("t-12", "m1", "output", "m2", "prompt", { type: "control" }),
        edge("t-21", "m2", "output", "m1", "prompt"),
        edge("d-34", "m3", "output", "m4", "prompt", {
          data: { edge_type: "control" }
        }),
        edge("d-43", "m4", "output", "m3", "prompt"),
        edge("k-5", "m5", "output", "m5", "prompt", { edge_type: "control" }),
        // Snake-case handles, alone and next to an empty camel-case one.
        {
          id: "s-1",
          source: "snake",
          source_handle: "output",
          target: "m1",
          target_handle: "negative"
        },
        {
          id: "s-2",
          source: "blank",
          sourceHandle: "",
          source_handle: "output",
          target: "m2",
          targetHandle: "",
          target_handle: "negative"
        },
        { id: "s-3", source: "blank", target: "m2" },
        // A control edge into a model property does not supply the value.
        edge("c-1", "m5", "output", "controlled", "model", {
          edge_type: "control"
        }),
        edge("c-2", "m5", "output", "modelNode", "model")
      ]
    }
  },
  {
    id: "code-node-imports",
    graph: {
      nodes: [
        node("importer", "nodetool.code.Code", {
          code: "import l from 'skipped-pack';\nimport d from 'left-pad';\nreturn { out: d };",
          packages: []
        })
      ],
      edges: []
    }
  },
  {
    id: "malformed-model-refs",
    graph: {
      nodes: [
        node("nullRef", "feat.Media", { model: null }),
        node("arrayRef", "feat.Media", { model: [] }),
        node("numberRef", "feat.Media", { model: 7 }),
        node("stringRef", "feat.Media", { model: "gpt-5" }),
        node("untagged", "feat.Media", {
          model: { provider: "nope", id: "x" }
        }),
        node("numericTag", "feat.Media", {
          model: { type: 5, provider: "nope", id: "x" }
        }),
        node("foreignTag", "feat.Media", {
          model: { type: "model_ref", provider: "nope", id: "x" }
        }),
        node("bareSuffix", "feat.Media", {
          model: { type: "_model", provider: "nope", id: "x" }
        })
      ],
      edges: []
    }
  },
  {
    id: "typed-dynamic-slots",
    graph: {
      nodes: [
        node("src", "feat.Media", {}),
        node(
          "sink",
          "feat.Dyn",
          {},
          {
            dynamic_inputs: {
              typed: { type: { type: "int" } },
              untyped: {}
            }
          }
        ),
        node("plain", "feat.Listy", {}),
        node("opaque", "feat.Unregistered", {})
      ],
      edges: [
        edge("t1", "src", "output", "sink", "typed"),
        edge("t2", "src", "output", "sink", "untyped"),
        edge("t3", "src", "output", "plain", "single"),
        edge("t4", "src", "output", "plain", "absent"),
        edge("t5", "src", "output", "opaque", "anything"),
        edge("t6", "src", "output", "sink", "__control__")
      ]
    }
  },
  {
    id: "falsy-types",
    graph: {
      nodes: [
        {
          id: 0,
          type: 0,
          properties: {
            model: LLM("zero-provider", "x"),
            label: "abc",
            text: "t",
            slot: "abc"
          },
          dynamic_inputs: {
            label: { type: { type: "int" } },
            slot: { type: { type: "int" } }
          }
        },
        {
          id: "flex",
          type: false,
          properties: {},
          dynamic_outputs: { named: { type: { type: "str" } } }
        },
        node("src", "feat.Media"),
        node("each", "nodetool.control.ForEach"),
        node("out", "nodetool.output.Output")
      ] as never,
      edges: [
        edge("m1", "src", "output", "0", "model"),
        edge("m2", "src", "output", "0", "text"),
        edge("m3", "src", "output", "0", "text"),
        edge("m4", "0", "", "src", "prompt"),
        edge("m5", "src", "output", "0", ""),
        edge("m6", "0", "nothing", "src", "negative"),
        edge("m7", "src", "output", "0", "nothing"),
        edge("m8", "flex", "missing", "src", "prompt"),
        edge("m9", "src", "output", "flex", "free"),
        edge("m10", "each", "output", "flex", "a"),
        edge("m11", "flex", "named", "out", "value")
      ]
    }
  },
  {
    id: "empty-handles-and-slots",
    graph: {
      nodes: [
        node("src", "feat.Media"),
        node(
          "body",
          "nodetool.code.Code",
          { code: "return { out: text + wired };" },
          { dynamic_inputs: { text: { type: { type: "str" } } } }
        ),
        // Declares no output, so the consumed handles are what it must return.
        node("quiet", "nodetool.code.Code", { code: "const x = 1;" }),
        node("emitter", "feat.Dyn"),
        node(
          "spelled",
          "feat.Dyn",
          {},
          {
            dynamic_inputs: {
              bare: "string",
              none: null,
              nested: { type: "list", type_args: [{ type: "string" }] }
            }
          }
        ),
        node(
          "held",
          "feat.Dyn",
          { a: "abc", extra: "abc" },
          {
            dynamic_inputs: {
              a: { type: { type: "int" } },
              extra: { type: { type: "int" } }
            }
          }
        ),
        node(
          "unknownSlots",
          "does.Not.Exist",
          { n: "abc" },
          { dynamic_inputs: { n: { type: { type: "int" } } } }
        ),
        node("headless", "feat.Headless"),
        node("metadataOnly", "feat.MetadataOnly"),
        node("untyped", "feat.Untyped", { legacy: "b", bare: "c" }),
        node("blankPack", "pack.Blank")
      ],
      edges: [
        edge("e1", "src", "output", "body", ""),
        edge("e2", "body", "", "src", "prompt"),
        edge("e3", "src", "output", "body", "wired"),
        edge("e4", "quiet", "ghost", "src", "negative"),
        edge("e5", "quiet", "", "src", "opts"),
        edge("e6", "emitter", "emitted", "src", "tags"),
        edge("e7", "src", "output", "unknownSlots", "x"),
        edge("e8", "src", "output", "unknownSlots", "x"),
        edge("e9", "src", "output", "headless", "x"),
        edge("e10", "src", "output", "headless", "x")
      ]
    }
  }
];

/** A lookup that knows one script, so the other links resolve to nothing. */
export const SCRIPT_LOOKUP: JsScriptLinkLookup = (link) =>
  link.id === "script-1"
    ? {
        id: link.id,
        name: "script",
        version: link.version,
        document: {
          inputs: [{ name: "text" }],
          outputs: [{ name: "out" }]
        } as never
      }
    : undefined;
