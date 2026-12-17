// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { callNode, streamNode } from "../guest-core.js";
function paste(inputs) {
  return callNode("nodetool.image.Paste", inputs);
}
function scale(inputs) {
  return callNode("nodetool.image.Scale", inputs);
}
function resizeImage(inputs) {
  return callNode("nodetool.image.ResizeImage", inputs);
}
function resize(inputs) {
  return callNode("nodetool.image.Resize", inputs);
}
function canvasResize(inputs) {
  return callNode("nodetool.image.CanvasResize", inputs);
}
function crop(inputs) {
  return callNode("nodetool.image.Crop", inputs);
}
function fit(inputs) {
  return callNode("nodetool.image.Fit", inputs);
}
function rotateAndFlip(inputs) {
  return callNode("nodetool.image.RotateAndFlip", inputs);
}
function channels(inputs) {
  return callNode("nodetool.image.Channels", inputs);
}
function blur(inputs) {
  return callNode("nodetool.image.Blur", inputs);
}
function levels(inputs) {
  return callNode("nodetool.image.Levels", inputs);
}
function compositor(inputs) {
  return callNode("nodetool.image.Compositor", inputs);
}
function loadImageFile(inputs) {
  return callNode("nodetool.image.LoadImageFile", inputs);
}
function loadImageFolder(inputs) {
  return callNode("nodetool.image.LoadImageFolder", inputs);
}
loadImageFolder.stream = function(inputs) {
  return streamNode("nodetool.image.LoadImageFolder", inputs);
};
function loadImageAssets(inputs) {
  return callNode("nodetool.image.LoadImageAssets", inputs);
}
loadImageAssets.stream = function(inputs) {
  return streamNode("nodetool.image.LoadImageAssets", inputs);
};
function saveImage(inputs) {
  return callNode("nodetool.image.SaveImage", inputs);
}
function getMetadata(inputs) {
  return callNode("nodetool.image.GetMetadata", inputs);
}
function batchToList(inputs) {
  return callNode("nodetool.image.BatchToList", inputs);
}
function imagesToList(inputs) {
  return callNode("nodetool.image.ImagesToList", inputs ?? {});
}
function painter(inputs) {
  return callNode("nodetool.image.Painter", inputs);
}
function textToImage(inputs) {
  return callNode("nodetool.image.TextToImage", inputs);
}
function imageToImage(inputs) {
  return callNode("nodetool.image.ImageToImage", inputs);
}
function upscale(inputs) {
  return callNode("nodetool.image.Upscale", inputs);
}
function removeBackground(inputs) {
  return callNode("nodetool.image.RemoveBackground", inputs);
}
function estimateDepth(inputs) {
  return callNode("nodetool.image.EstimateDepth", inputs);
}
function relight(inputs) {
  return callNode("nodetool.image.Relight", inputs);
}
function vectorize(inputs) {
  return callNode("nodetool.image.Vectorize", inputs);
}
function segment(inputs) {
  return callNode("nodetool.image.Segment", inputs);
}
function generateLayeredSvg(inputs) {
  return callNode("nodetool.image.GenerateLayeredSvg", inputs);
}
function videoToImage(inputs) {
  return callNode("nodetool.image.VideoToImage", inputs);
}
function decomposeLayers(inputs) {
  return callNode("nodetool.image.DecomposeLayers", inputs);
}
function perceptionMap(inputs) {
  return callNode("nodetool.image.PerceptionMap", inputs);
}
export {
  batchToList,
  blur,
  canvasResize,
  channels,
  compositor,
  crop,
  decomposeLayers,
  estimateDepth,
  fit,
  generateLayeredSvg,
  getMetadata,
  imageToImage,
  imagesToList,
  levels,
  loadImageAssets,
  loadImageFile,
  loadImageFolder,
  painter,
  paste,
  perceptionMap,
  relight,
  removeBackground,
  resize,
  resizeImage,
  rotateAndFlip,
  saveImage,
  scale,
  segment,
  textToImage,
  upscale,
  vectorize,
  videoToImage
};
