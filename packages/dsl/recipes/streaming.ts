/**
 * Streaming outputs.
 *
 * A streaming node emits one value per item instead of one value per run.
 * Its output handle is a stream: a node wired to it runs once per item, and
 * a stream-input node (Take, Collect, Count) reads the whole stream.
 *
 * - Wire a stream into `control.collect` to get a list.
 * - Wire a stream into an Output and the run reports the last item.
 * - `control.take` keeps the stream going. Collect it again to get a list.
 *
 * LLM nodes stream the same way: `chunk` is the stream of tokens, `text` is
 * the final string. Wire `text` unless the next node needs every token.
 */
import { workflow, t, control } from "@nodetool-ai/dsl";

export const streaming = workflow(
  { count: t.int().optional(4) },
  ({ count }) => {
    // Emits 0, 1, 2, 3 on `output`, one item at a time.
    const numbers = control.repeatCount({ count });
    const firstTwo = control.take({ input_item: numbers.outputs.output, n: 2 });
    return {
      all: control.collect({ input_item: numbers.outputs.output }),
      first_two: control.collect({ input_item: firstTwo.outputs.output }),
      how_many: control.count({ input_item: numbers.outputs.output }),
      last: numbers.outputs.output
    };
  }
);
