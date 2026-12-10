// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { callNode } from "../guest-core.js";
function textToImage(inputs) {
  return callNode("gemini.nano_banana_3.TextToImage", inputs);
}
function edit(inputs) {
  return callNode("gemini.nano_banana_3.Edit", inputs);
}
function upscale(inputs) {
  return callNode("gemini.nano_banana_3.Upscale", inputs);
}
function svgLayering(inputs) {
  return callNode("gemini.nano_banana_3.SvgLayering", inputs);
}
function videoToImage(inputs) {
  return callNode("gemini.nano_banana_3.VideoToImage", inputs);
}
function layerDecomposition(inputs) {
  return callNode("gemini.nano_banana_3.LayerDecomposition", inputs);
}
function segment(inputs) {
  return callNode("gemini.nano_banana_3.Segment", inputs);
}
function densePerception(inputs) {
  return callNode("gemini.nano_banana_3.DensePerception", inputs);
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
