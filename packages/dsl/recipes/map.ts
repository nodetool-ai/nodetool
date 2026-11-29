/**
 * Map over a list.
 *
 * `map(list, (item, index) => result)` runs the callback's nodes once per
 * item and returns the list of results, in order. An empty list gives `[]`.
 *
 * - The callback runs once while the graph is built. `item` and `index` are
 *   handles, not values: build nodes from them, do not branch on them.
 * - A node built outside the callback and used inside it runs once and is
 *   shared by every item (here: `suffix`).
 * - `t.list(t.image())` maps over images the same way.
 */
import { workflow, t, map, template, text } from "@nodetool-ai/dsl";

export const mapOverList = workflow(
  { names: t.list(t.string()), punctuation: t.string().optional("!") },
  ({ names, punctuation }) => {
    const suffix = text.template({ string: "{{ p }}", p: punctuation });
    return {
      greetings: map(names, (name, index) => template`${index}: Hello ${name}${suffix}`)
    };
  }
);
