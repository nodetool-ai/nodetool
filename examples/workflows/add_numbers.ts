import { workflow, constant, createNode, type OutputHandle } from "@nodetool-ai/dsl";

// Arithmetic runs in a Code node. Each extra key becomes an input handle, and
// the body sets the declared `output` handle.
function add(inputs: { a: OutputHandle<number>; b: OutputHandle<number> }) {
  return createNode<{ output: number }>(
    "nodetool.code.Code",
    { code: 'await output("output", inputs.a + inputs.b);', ...inputs },
    {
      outputNames: ["output"],
      outputTypes: { output: "float" },
      dynamicOutputs: { output: { type: "float", type_args: [] } }
    }
  );
}

const a = constant.float({ value: 3.14 });
const b = constant.float({ value: 2.0 });
const sum = add({ a: a.outputs.output, b: b.outputs.output });

export const wf = workflow(sum);
