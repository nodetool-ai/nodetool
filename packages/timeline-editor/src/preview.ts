/**
 * Public barrel for Timeline preview playback, compositing, audio graph, and preview overlays.
 */

export {
  renderRasterClipFrames,
  type RasterClipFrame
} from "./components/preview/rasterClipFrames.js";
export {
  validateTimelinePerfReport,
  type TimelinePerfReport,
  type TimelinePerfRun
} from "./components/perf/report.js";
export { readTrpcBatchId } from "./components/perf/trpcInput.js";
export { TimelineTracksPanel } from "./components/dock/TimelineTracksPanel.js";

export * from "./components/preview/AudioGraph.js";
export * from "./components/preview/audioScrub.js";
export * from "./components/preview/auditionedClips.js";
export * from "./components/preview/bakeDecoding.js";
export * from "./components/preview/BitmapFrameScope.js";
export * from "./components/preview/captionRender.js";
export * from "./components/preview/compositeLayers.js";
export * from "./components/preview/DecodedFrameSource.js";
export * from "./components/preview/decodedFrameSourcePool.js";
export * from "./components/preview/denoiseSources.js";
export * from "./components/preview/fontLoading.js";
export * from "./components/preview/gpu/canvas2dCompositor.js";
export * from "./components/preview/gpu/compositor.js";
export * from "./components/preview/gpu/createCompositor.js";
export * from "./components/preview/gpu/source.js";
export * from "./components/preview/gpu/types.js";
export * from "./components/preview/gpu/videoFrameVersion.js";
export * from "./components/preview/matteOverlay.js";
export * from "./components/preview/midiRender.js";
export type {
  MidiRenderRequest,
  MidiRenderResponse
} from "./components/preview/midiRenderWorkerClient.js";
export * from "./components/preview/model3dFreeCameraGesture.js";
export * from "./components/preview/Model3DLayerSource.js";
export * from "./components/preview/model3dOrbitGesture.js";
export * from "./components/preview/PlaybackClock.js";
export * from "./components/preview/playbackSync.js";
export * from "./components/preview/previewFailure.js";
export * from "./components/preview/previewQuality.js";
export * from "./components/preview/samplerAudio.js";
export * from "./components/preview/shapeRender.js";
export * from "./components/preview/textRender.js";
export * from "./components/preview/useTrackingSelection.js";
export * from "./components/preview/videoHealth.js";
export * from "./components/preview/videoProxyWatch.js";
export * from "./components/preview/videoSlotPool.js";
export * from "./components/preview/vstRender.js";

export * from "./components/preview/ClipTrackingOverlay.js";
export * from "./components/preview/Model3DOrbitOverlay.js";
export * from "./components/preview/PreviewArea.js";
export * from "./components/preview/PreviewCompositor.js";
export * from "./components/preview/PreviewRecovery.js";
export * from "./components/preview/ReframeFocusOverlay.js";
export * from "./components/preview/TransformGizmoOverlay.js";
