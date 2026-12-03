// The lean.bin entry: the service bundle plus the Zod alternatives.
import "./guest/env.mjs";
import * as alternatives from "./alternatives.mjs";
import * as ops from "./service.mjs";

globalThis.__nodetool = {
  async call(op, text) {
    return await (alternatives[op] ?? ops[op])(text);
  }
};
