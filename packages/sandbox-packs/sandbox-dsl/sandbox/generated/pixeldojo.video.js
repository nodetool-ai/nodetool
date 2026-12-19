// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { createNode } from "../core.js";
function generate(inputs, options) {
  return createNode("pixeldojo.video.Generate", inputs, { id: options?.id, outputNames: ["output"], outputTypes: { "output": "video" }, defaultOutput: "output" });
}
function edit(inputs, options) {
  return createNode("pixeldojo.video.Edit", inputs, { id: options?.id, outputNames: ["output"], outputTypes: { "output": "video" }, defaultOutput: "output" });
}
export {
  edit,
  generate
};
