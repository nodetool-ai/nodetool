import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  analyzeCodeBody as acornAnalyzeCodeBody,
  inferredCodeInputNames as acornInferredInputs,
  inferredCodeOutputNames as acornInferredOutputs,
  inputsMemberReads as acornInputsMemberReads,
  outputCallNames as acornOutputCallNames,
  parseCodeBody as acornParseCodeBody,
  returnShapes as acornReturnShapes,
  streamCallNames as acornStreamCallNames,
} from "../../node-sdk/src/code-analysis.js";

import {
  NT_DOC_STATUS,
  loadWasmWorkflowCore,
  loadWorkflowCore,
  type WorkflowCoreModule,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

interface CppReturnShape {
  keys: string[];
  opaque: boolean;
  notAnObject: boolean;
}

interface CppCodeAnalysis {
  ok: boolean;
  parseOk: boolean;
  inputsRead: string[];
  inputsOpaque: boolean;
  streamNames: string[];
  streamNonLiteral: boolean;
  streamUsesAny: boolean;
  outputCallNames: string[];
  outputCallNonLiteral: boolean;
  topLevelReturnShapes: CppReturnShape[][];
  inferredInputs: string[];
  inferredOutputs: string[];
}

interface CorpusCase {
  readonly name: string;
  readonly code: string;
}

const DIFFERENTIAL_CORPUS: readonly CorpusCase[] = [
  {
    name: "empty body",
    code: "",
  },
  {
    name: "basic inputs dot, optional chaining, and bracket string reads",
    code: `
      const a = inputs.alpha;
      const b = inputs?.beta;
      const c = inputs["gamma"];
      const d = inputs['delta\\x20one'];
      return { res: a + b + c + d };
    `,
  },
  {
    name: "comments and string literals do not trigger false reads or returns",
    code: `
      // inputs.line_comment return { fake1: 1 } emit("fake_e1", 1)
      /* inputs.block_comment
         stream("fake_stream")
         return { fake2: 2 } */
      const s1 = "inputs.str1 emit('fake_e2') return { fake3: 3 }";
      const s2 = 'inputs.str2 \\' escaped';
      return { real_out: inputs.real_in + s1 + s2 };
    `,
  },
  {
    name: "template literals with nested ${...} interpolations",
    code: `
      const msg = \`outer \${\`inner \${inputs.deep_a} \${inputs["deep_b"]}\`} tail \${inputs.outer_c}\`;
      const fake = \`inputs.not_interp emit("not_emit")\`;
      return { text: msg + fake };
    `,
  },
  {
    name: "regex literals vs division / disambiguation",
    code: `
      const r1 = /inputs\\.fake_regex\\/still_regex[\\/inputs.in_class]/gi;
      if (inputs.cond) /inputs\\.after_if/.test("x");
      const q = (100 + 20) / inputs.div_a / inputs.div_b;
      const arrDiv = [1, 2][0] / inputs.div_c;
      const fnDiv = Math.abs(-4) / inputs.div_d;
      const plusRegex = 1 + /inputs\\.after_plus/.source.length;
      return { q: q + arrDiv + fnDiv + plusRegex + r1.source.length };
    `,
  },
  {
    name: "destructuring shadowing of inputs suppresses inputsMemberReads",
    code: `
      const { nested: { target: inputs } } = getPayload();
      const x = inputs.shadowed_a + inputs["shadowed_b"];
      return { x };
    `,
  },
  {
    name: "array destructuring shadowing of stream suppresses streamCallNames",
    code: `
      const [, [stream = fallback]] = getStreams();
      const v = stream("shadowed_stream");
      const f = stream.first("shadowed_first");
      return { v, f };
    `,
  },
  {
    name: "function parameter destructuring shadows inputs",
    code: `
      function helper({ a: inputs }) {
        return inputs.param_shadowed;
      }
      const x = inputs.top_also_shadowed_by_global_bound_check;
      return { x: helper({ a: {} }) + x };
    `,
  },
  {
    name: "arrow function parameter destructuring shadows stream",
    code: `
      const fn = ([stream]) => stream("ignored");
      stream.open("also_ignored");
      return { ok: fn };
    `,
  },
  {
    name: "catch clause destructuring shadows inputs",
    code: `
      try {
        doWork(inputs.try_read);
      } catch ({ inputs }) {
        console.log(inputs.err);
      }
      return { done: true };
    `,
  },
  {
    name: "assignment destructuring shadows inputs",
    code: `
      ({ a: inputs } = getObj());
      return { out: inputs.ignored };
    `,
  },
  {
    name: "property named inputs on another object or object literal key is not global inputs",
    code: `
      const o = { inputs: 123 };
      const v = o.inputs.foo;
      const real = inputs.actual;
      return { v, real };
    `,
  },
  {
    name: "dynamic inputs[key] and bare inputs mark inputsOpaque",
    code: `
      const k = "dyn";
      const a = inputs[k];
      const b = inputs.named_one;
      const copy = { ...inputs };
      return { a, b, copy };
    `,
  },
  {
    name: "nested function, arrow, object method, and class method returns are excluded",
    code: `
      function helper() {
        return { nested_fn: 1 };
      }
      const exprFn = async function*() {
        yield 1;
        return { nested_expr: 2 };
      };
      const arrowBlock = (x) => {
        return { nested_arrow: x };
      };
      const arrowConcise = x => ({ nested_concise: x });
      const obj = {
        method() { return { nested_method: 3 }; },
        get prop() { return { nested_getter: 4 }; },
        async *gen() { return { nested_gen: 5 }; }
      };
      class Box {
        run() { return { nested_class_method: 6 }; }
        static build() { return { nested_static: 7 }; }
      }
      if (inputs.branch) {
        return { top_first: 1 };
      }
      return { top_last: helper(), other: arrowBlock(1) };
    `,
  },
  {
    name: "ternary returnShapes splits branches and skips multi-shape in inferredOutputs",
    code: `
      return inputs.flag ? { a: 1, b: 2 } : { a: 3 };
    `,
  },
  {
    name: "nested ternary returnShapes splits all 3 branches",
    code: `
      return inputs.x === 1 ? { one: 1 } : inputs.x === 2 ? { two: 2 } : 42;
    `,
  },
  {
    name: "last non-object or opaque return falls back to earlier valid object return",
    code: `
      if (inputs.fast) {
        return { valid_a: 1, "valid-b": 2, ["computed_lit"]: 3 };
      }
      if (inputs.spread) {
        return { ...base, hidden: 1 };
      }
      if (inputs.computed) {
        return { [dynamicKey]: 1 };
      }
      return null;
    `,
  },
  {
    name: "parenthesized return object literal",
    code: `
      return ({ paren_a: inputs.x, paren_b: 2 });
    `,
  },
  {
    name: "ASI newline after return produces bare notAnObject return",
    code: `
      if (inputs.a) {
        return { valid_before: 1 };
      }
      return
      { not_returned: 2 };
    `,
  },
  {
    name: "emit and output calls override return and ignore method calls on objects",
    code: `
      other.emit("ignored_method_emit", 1);
      other.output("ignored_method_output", 2);
      function insideHelper() {
        emit("from_helper", 1);
      }
      await output("main_out", inputs.src);
      return { ignored_return: 99 };
    `,
  },
  {
    name: "emit with non-literal argument sets outputCallNonLiteral",
    code: `
      const name = "dyn";
      emit(name, 1);
      output("static_out", 2);
    `,
  },
  {
    name: "stream(), stream.first(), stream.open(), stream.any() and non-literal stream",
    code: `
      const a = stream("s_direct");
      const b = await stream.first("s_first");
      const c = stream.open("s_open");
      const all = stream.any();
      other.stream("ignored_other");
      emit("out_stream", [a, b, c, all]);
    `,
  },
  {
    name: "reserved CODE_NODE_OWN_PROPERTIES filtered from inferred inputs and outputs",
    code: `
      const a = inputs.code + inputs.timeout + inputs.packages + inputs.user_in;
      return { code: 1, script: 2, user_out: a };
    `,
  },
  {
    name: "emit with only reserved property name does not fall through to return",
    code: `
      emit("code", 1);
      return { should_not_fallback: 2 };
    `,
  },
  {
    name: "syntax error returns empty inferred inputs and outputs",
    code: `const x = \`unterminated \${inputs.a`,
  },
];

describe("C++20 code_inference differential corpus vs packages/node-sdk/src/code-analysis.ts (acorn)", () => {
  it("matches acorn analysis across the entire corpus on both N-API and WASM", async () => {
    let napiCore: WorkflowCoreModule | null = null;
    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      napiCore = await loadWorkflowCore({ napiPath: NAPI_ADDON_PATH });
    }
    const wasmCore = await loadWasmWorkflowCore();

    for (const tc of DIFFERENTIAL_CORPUS) {
      const wasmRes = wasmCore.analyzeCode(tc.code);
      expect(wasmRes.status, `${tc.name} WASM status`).toBe(NT_DOC_STATUS.OK);
      if (napiCore !== null) {
        const napiRes = napiCore.analyzeCode(tc.code);
        expect(napiRes.status, `${tc.name} N-API status`).toBe(NT_DOC_STATUS.OK);
        expect(wasmRes, `${tc.name} WASM vs N-API byte parity`).toEqual(napiRes);
      }

      const cpp = JSON.parse(wasmRes.json) as CppCodeAnalysis;
      const acornParsed = acornParseCodeBody(tc.code);

      if ("error" in acornParsed) {
        expect(cpp.parseOk, `${tc.name} parseOk`).toBe(false);
        expect(cpp.inferredInputs, `${tc.name} inferredInputs`).toEqual([]);
        expect(cpp.inferredOutputs, `${tc.name} inferredOutputs`).toEqual([]);
        continue;
      }

      expect(cpp.parseOk, `${tc.name} parseOk`).toBe(true);

      const expectedInputs = acornInferredInputs(tc.code);
      const expectedOutputs = acornInferredOutputs(tc.code);
      const expectedMemberReads = acornInputsMemberReads(acornParsed.statements);
      const expectedStreams = acornStreamCallNames(acornParsed.statements);
      const expectedEmits = acornOutputCallNames(acornParsed.statements);
      const expectedReturns = acornAnalyzeCodeBody(acornParsed.statements).returns.map((ret) =>
        acornReturnShapes(ret.argument).map((s) => ({
          keys: [...s.keys],
          opaque: s.opaque,
          notAnObject: s.notAnObject,
        }))
      );

      expect(cpp.inferredInputs, `${tc.name} inferredInputs`).toEqual(expectedInputs);
      expect(cpp.inferredOutputs, `${tc.name} inferredOutputs`).toEqual(expectedOutputs);
      expect(cpp.inputsRead, `${tc.name} inputsRead`).toEqual(expectedMemberReads.names);
      expect(cpp.inputsOpaque, `${tc.name} inputsOpaque`).toBe(expectedMemberReads.opaque);
      expect(cpp.streamNames, `${tc.name} streamNames`).toEqual(expectedStreams.names);
      expect(cpp.streamNonLiteral, `${tc.name} streamNonLiteral`).toBe(expectedStreams.nonLiteral);
      expect(cpp.streamUsesAny, `${tc.name} streamUsesAny`).toBe(expectedStreams.usesAny);
      expect(cpp.outputCallNames, `${tc.name} outputCallNames`).toEqual(expectedEmits.names);
      expect(cpp.outputCallNonLiteral, `${tc.name} outputCallNonLiteral`).toBe(
        expectedEmits.nonLiteral
      );
      expect(cpp.topLevelReturnShapes, `${tc.name} topLevelReturnShapes`).toEqual(expectedReturns);
    }
  });

  it("retains connected outgoing handles when Code node source changes mid-keystroke or drops outputs", async () => {
    const wasmCore = await loadWasmWorkflowCore();
    const contracts = JSON.stringify({
      "nodetool.code.Code": {
        properties: [{ name: "code", type: { type: "str" }, default: "" }],
        outputs: [],
        supports_dynamic_inputs: true,
        supports_dynamic_outputs: true,
      },
      "nodetool.text.Text": {
        properties: [{ name: "text", type: { type: "str" }, default: "" }],
        outputs: [{ name: "output", type: { type: "str" } }],
      },
    });
    const seed = "11111111111111111111111111111111";
    const h = wasmCore.createWorkflowHandle();
    try {
      expect(
        h.applyOp(
          JSON.stringify({
            op: "addNode",
            node: {
              id: "c1",
              type: "nodetool.code.Code",
              data: { code: "return { wired_out: inputs.in_a, dropped_out: 1 };" },
              dynamic_properties: { manual_in: "keep_me" },
            },
          }),
          seed,
          0,
          contracts
        ).status
      ).toBe(NT_DOC_STATUS.OK);

      expect(
        h.applyOp(
          JSON.stringify({ op: "addNode", node: { id: "t1", type: "nodetool.text.Text" } }),
          seed,
          1,
          contracts
        ).status
      ).toBe(NT_DOC_STATUS.OK);

      expect(
        h.applyOp(
          JSON.stringify({
            op: "addEdge",
            edge: { id: "e1", source: "c1", sourceHandle: "wired_out", target: "t1", targetHandle: "text" },
          }),
          seed,
          2,
          contracts
        ).status
      ).toBe(NT_DOC_STATUS.OK);

      // Mid-keystroke syntax error must NOT sever wired_out
      const midKeystroke = h.applyOp(
        JSON.stringify({ op: "setProperty", id: "c1", name: "code", value: "return { new_out: inputs." }),
        seed,
        3,
        contracts
      );
      expect(midKeystroke.status).toBe(NT_DOC_STATUS.OK);
      const midNode = JSON.parse(midKeystroke.json).document.graph.nodes[0];
      expect(midNode.dynamic_properties).toMatchObject({ manual_in: "keep_me", in_a: "" });
      expect(Object.keys(midNode.dynamic_outputs)).toEqual(["wired_out"]);

      // Valid edit replacing outputs adds new_out, retains wired_out, drops dropped_out
      const validEdit = h.applyOp(
        JSON.stringify({ op: "setProperty", id: "c1", name: "code", value: "return { new_out: inputs.in_b };" }),
        seed,
        4,
        contracts
      );
      expect(validEdit.status).toBe(NT_DOC_STATUS.OK);
      const finalNode = JSON.parse(validEdit.json).document.graph.nodes[0];
      expect(finalNode.dynamic_properties).toMatchObject({
        manual_in: "keep_me",
        in_a: "",
        in_b: "",
      });
      expect(Object.keys(finalNode.dynamic_outputs).sort()).toEqual(["new_out", "wired_out"]);
    } finally {
      h.dispose();
    }
  });
});
