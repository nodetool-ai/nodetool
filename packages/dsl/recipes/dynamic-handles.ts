/**
 * Dynamic handles: Template and Code nodes.
 *
 * Some nodes take inputs the node type does not declare. Every extra key you
 * pass becomes an input handle of that name.
 *
 * - Template: each `{{ name }}` in `string` reads the input `name`. The
 *   `template` tag builds the same node from a JavaScript template literal.
 * - Code: extra keys arrive on `inputs` in the body. The node declares no
 *   outputs, so declare them with `createNode` (`outputNames`, `outputTypes`
 *   and `dynamicOutputs`) and set each one with `await output(name, value)`.
 *   The return value carries no outputs.
 */
import { workflow, t, text, createNode, type OutputHandle } from "@nodetool-ai/dsl";

/** A Code node with two typed outputs. */
function sumAndLabel(inputs: { a: number | OutputHandle<number>; b: number | OutputHandle<number> }) {
  return createNode<{ total: number; label: string }>(
    "nodetool.code.Code",
    {
      code: [
        "const total = inputs.a + inputs.b;",
        'await output("total", total);',
        'await output("label", `${inputs.a} + ${inputs.b} = ${total}`);'
      ].join("\n"),
      ...inputs
    },
    {
      outputNames: ["total", "label"],
      outputTypes: { total: "int", label: "str" },
      dynamicOutputs: {
        total: { type: "int", type_args: [] },
        label: { type: "str", type_args: [] }
      }
    }
  );
}

export const dynamicHandles = workflow(
  { a: t.int().optional(2), b: t.int().optional(3) },
  ({ a, b }) => {
    const sum = sumAndLabel({ a, b });
    return {
      total: sum.outputs.total,
      sentence: text.template({
        string: "The sum is {{ total }} ({{ label }}).",
        total: sum.outputs.total,
        label: sum.outputs.label
      })
    };
  }
);
