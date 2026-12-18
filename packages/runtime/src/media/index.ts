/**
 * Media processing: pure-JS container probes on Mediabunny, plus decode,
 * filter graphs, stream copy, and encode via the `ffmpeg` CLI.
 */

export { hasDecoder, hasEncoder, hasFilter, hasNativeMedia } from "./codecs.js";
export {
  packetTimes,
  probeDurationSec,
  probeHasAudio,
  probeMedia,
  probeVideoStream,
  type AudioStreamInfo,
  type MediaProbe,
  type MediaSource,
  type ProbeOptions,
  type VideoStreamInfo
} from "./probe.js";
export {
  decodeAudioChunks,
  decodeAudioToPcm,
  type PcmAudio,
  type PcmOptions
} from "./audio.js";
export {
  openFilterComplex,
  openFilterGraph,
  type FilterComplexInput,
  type FilterRun,
  type MediaFrame,
  type MediaKind,
  type Rational
} from "./filter-graph.js";
export {
  openRgbaFrameReader,
  openVideoFrameEncoder,
  type RgbaFrame,
  type RgbaFrameReader,
  type VideoEncoderSpec,
  type VideoFrameEncoder
} from "./rgba.js";
export {
  copyContainerFor,
  encodeAudioToFile,
  muxAudioWithVideoCopy,
  muxStreamCopy,
  streamCodecs,
  type CopyContainer
} from "./mux.js";
export { convertAudioToWav, trimVideo } from "./convert.js";
export { transcodeVideo } from "./transcode.js";
export { concatCopy, concatSegments, type ConcatSegment } from "./concat.js";
export { lastFramePng, pngFrames } from "./frames.js";
export { verifyDecodes } from "./verify.js";
export {
  DEFAULT_VIDEO_ENCODER,
  transformMedia,
  type StreamPlan,
  type TransformInput
} from "./transform.js";
