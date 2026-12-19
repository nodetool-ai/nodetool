// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { callNode } from "../guest-core.js";
function generate(inputs) {
  return callNode("pixeldojo.image.Generate", inputs);
}
export {
  generate
};
