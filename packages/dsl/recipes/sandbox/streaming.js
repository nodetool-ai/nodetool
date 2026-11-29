// Streaming outputs, in the sandbox dialect. See ../streaming.ts for the notes.
import { workflow, t } from "@nodetool-ai/sandbox-dsl";
import { repeatCount, take, collect, count } from "@nodetool-ai/sandbox-dsl/nodetool.control";

const definition = workflow({ count: t.int().optional(4) }, ({ count: total }) => {
  // Emits 0, 1, 2, 3 on `output`, one item at a time.
  const numbers = repeatCount({ count: total });
  const firstTwo = take({ input_item: numbers.outputs.output, n: 2 });
  return {
    all: collect({ input_item: numbers.outputs.output }),
    first_two: collect({ input_item: firstTwo.outputs.output }),
    how_many: count({ input_item: numbers.outputs.output }),
    last: numbers.outputs.output
  };
});

// A typed definition is a function, which an action cannot return. Its
// graph is plain data.
return definition.toJSON();
