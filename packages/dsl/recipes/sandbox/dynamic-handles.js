// Code and Template dynamic handles, in the sandbox dialect.
// See ../dynamic-handles.ts for the notes.
import { workflow, t, createNode } from "@nodetool-ai/sandbox-dsl";
import { template } from "@nodetool-ai/sandbox-dsl/nodetool.text";

function sumAndLabel(inputs) {
  return createNode(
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

const definition = workflow({ a: t.int().optional(2), b: t.int().optional(3) }, ({ a, b }) => {
  const sum = sumAndLabel({ a, b });
  return {
    total: sum.outputs.total,
    sentence: template({
      string: "The sum is {{ total }} ({{ label }}).",
      total: sum.outputs.total,
      label: sum.outputs.label
    })
  };
});

// A typed definition is a function, which an action cannot return. Its
// graph is plain data.
return definition.toJSON();
