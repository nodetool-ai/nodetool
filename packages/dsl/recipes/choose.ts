/**
 * Branch at run time.
 *
 * A JavaScript `if` on an input runs while the graph is built, when the input
 * has no value yet. `choose(condition, { then, else })` builds both branches
 * and runs only the selected one.
 *
 * - Build each branch's nodes inside its callback. A node built before
 *   `choose` runs whatever the condition is.
 * - Both branches must return the same type (`int` and `float` may mix).
 * - Callbacks return synchronously.
 */
import { workflow, t, choose, template } from "@nodetool-ai/dsl";

export const chooseGreeting = workflow(
  { name: t.string(), formal: t.boolean().optional(false) },
  ({ name, formal }) => ({
    greeting: choose(formal, {
      then: () => template`Good evening, ${name}.`,
      else: () => template`Hi ${name}!`
    })
  })
);
