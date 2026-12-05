import { workflow, constant, createNode, type OutputHandle } from "@nodetool-ai/dsl";

// List operations run in a Code node. Each extra key becomes an input handle,
// and the body sets one declared output handle per result.
function listOps(inputs: { values: OutputHandle<unknown[]> }) {
  return createNode<{ length: number; first3: unknown[]; extended: unknown[] }>(
    "nodetool.code.Code",
    {
      code: [
        'await output("length", inputs.values.length);',
        'await output("first3", inputs.values.slice(0, 3));',
        'await output("extended", [...inputs.values, 6]);'
      ].join("\n"),
      ...inputs
    },
    {
      outputNames: ["length", "first3", "extended"],
      outputTypes: { length: "int", first3: "list", extended: "list" },
      dynamicOutputs: {
        length: { type: "int", type_args: [] },
        first3: { type: "list", type_args: [] },
        extended: { type: "list", type_args: [] }
      }
    }
  );
}

export const wf = workflow({}, () => {
  const items = constant.list({ value: [1, 2, 3, 4, 5] });
  const ops = listOps({ values: items.outputs.output });
  return {
    length: ops.outputs.length,
    first3: ops.outputs.first3,
    extended: ops.outputs.extended
  };
});
