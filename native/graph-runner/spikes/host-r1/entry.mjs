// The service bundle: the real models, document-services, file sync and
// router rules, behind one function `call(op, text)` that returns text.
import "./guest/env.mjs";
import * as ops from "./service.mjs";

globalThis.__nodetool = {
  async call(op, text) {
    return await ops[op](text);
  }
};
