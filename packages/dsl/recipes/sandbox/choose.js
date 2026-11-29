// Branch at run time, in the sandbox dialect. See ../choose.ts for the notes.
import { workflow, t, choose, template } from "@nodetool-ai/sandbox-dsl";

const definition = workflow(
  { name: t.string(), formal: t.boolean().optional(false) },
  ({ name, formal }) => ({
    greeting: choose(formal, {
      then: () => template`Good evening, ${name}.`,
      else: () => template`Hi ${name}!`
    })
  })
);

// A typed definition is a function, which an action cannot return. Its
// graph is plain data.
return definition.toJSON();
