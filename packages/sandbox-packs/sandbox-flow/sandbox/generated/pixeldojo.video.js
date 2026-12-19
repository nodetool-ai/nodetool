// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { callNode } from "../guest-core.js";
function generate(inputs) {
  return callNode("pixeldojo.video.Generate", inputs);
}
function edit(inputs) {
  return callNode("pixeldojo.video.Edit", inputs);
}
export {
  edit,
  generate
};
