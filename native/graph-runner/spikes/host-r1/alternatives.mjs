// The bench alternatives that need the Zod timeline schema: alternative A of
// README.md and the isolated steps. Only lean.bin (alternatives-entry.mjs)
// bundles this module.
import { timelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { FAIL, compileSchema } from "./compile-schema.mjs";
import { heldText, useAlternativeCheck } from "./service.mjs";

const now = () => performance.now();
const EMPTY = { tracks: [], clips: [], markers: [] };
let compiled = null;
const compiledDocument = () => (compiled ??= compileSchema(timelineDocument));

export function compileDocument() {
  const t = now();
  const { stats } = compiledDocument();
  return JSON.stringify({ ms: now() - t, ...stats });
}

// The document through the compiled parse, the rest through Zod. A document
// the compiled parse refuses goes to Zod, which makes the error.
useAlternativeCheck((request, updateInput) => {
  const { document: sent, ...rest } = request;
  const parsed = compiledDocument().parse(sent);
  if (parsed === FAIL) return { input: updateInput.parse(request), dropped: true };
  return {
    input: { ...updateInput.parse({ ...rest, document: EMPTY }), document: parsed, rawDocument: sent },
    dropped: compiledDocument().state.unknown
  };
});

export function step(text) {
  const { name } = JSON.parse(text);
  const held = heldText();
  const value = name === "JSON.parse" ? held : JSON.parse(held);
  let t;
  switch (name) {
    case "JSON.parse":
      t = now();
      JSON.parse(value);
      return String(now() - t);
    case "JSON.stringify":
      t = now();
      JSON.stringify(value);
      return String(now() - t);
    case "zod":
      t = now();
      timelineDocument.parse(value);
      return String(now() - t);
    case "compiled": {
      const run = compiledDocument();
      t = now();
      const result = run.parse(value);
      const ms = now() - t;
      if (result === FAIL) throw new Error("compiled parse failed");
      return String(ms);
    }
    case "compiled equals zod":
      return String(JSON.stringify(compiledDocument().parse(value)) === JSON.stringify(timelineDocument.parse(value)));
    default:
      throw new Error(name);
  }
}
