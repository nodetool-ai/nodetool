// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { createNode } from "../core.js";
function textToImage(inputs, options) {
  return createNode("gemini.nano_banana_3.TextToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: { "output": "image" }, defaultOutput: "output" });
}
function edit(inputs, options) {
  return createNode("gemini.nano_banana_3.Edit", inputs, { id: options?.id, outputNames: ["output"], outputTypes: { "output": "image" }, defaultOutput: "output" });
}
function upscale(inputs, options) {
  return createNode("gemini.nano_banana_3.Upscale", inputs, { id: options?.id, outputNames: ["output"], outputTypes: { "output": "image" }, defaultOutput: "output" });
}
function svgLayering(inputs, options) {
  return createNode("gemini.nano_banana_3.SvgLayering", inputs, { id: options?.id, outputNames: ["svg", "preview", "description"], outputTypes: { "svg": "svg_element", "preview": "image", "description": "str" } });
}
function videoToImage(inputs, options) {
  return createNode("gemini.nano_banana_3.VideoToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: { "output": "image" }, defaultOutput: "output" });
}
function layerDecomposition(inputs, options) {
  return createNode("gemini.nano_banana_3.LayerDecomposition", inputs, { id: options?.id, outputNames: ["layers"], outputTypes: { "layers": "list[image]" }, defaultOutput: "layers" });
}
function segment(inputs, options) {
  return createNode("gemini.nano_banana_3.Segment", inputs, { id: options?.id, outputNames: ["cutouts", "masks", "labels"], outputTypes: { "cutouts": "list[image]", "masks": "list[image]", "labels": "list[str]" } });
}
function densePerception(inputs, options) {
  return createNode("gemini.nano_banana_3.DensePerception", inputs, { id: options?.id, outputNames: ["output", "description"], outputTypes: { "output": "image", "description": "str" } });
}
export {
  densePerception,
  edit,
  layerDecomposition,
  segment,
  svgLayering,
  textToImage,
  upscale,
  videoToImage
};
