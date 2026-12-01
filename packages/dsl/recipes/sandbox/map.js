// Map over a list, in the sandbox dialect. See ../map.ts for the notes.
import { workflow, t, map, template } from "@nodetool-ai/sandbox-dsl";
import { template as templateNode } from "@nodetool-ai/sandbox-dsl/nodetool.text";

const definition = workflow(
  { names: t.list(t.string()), punctuation: t.string().optional("!") },
  ({ names, punctuation }) => {
    const suffix = templateNode({ string: "{{ p }}", p: punctuation });
    return {
      greetings: map(names, (name, index) => template`${index}: Hello ${name}${suffix}`)
    };
  }
);

// A typed definition is a function, which an action cannot return. Its
// graph is plain data.
return definition.toJSON();
