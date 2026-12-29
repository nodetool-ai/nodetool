// The node types the default guest runs, so the editor runs a graph in process
// only when the parity suite showed its nodes behave as on the server.
//
// Every class of the core workflow modules runs, as it always has. Beyond
// them, a node runs when parity/baseline.json records it at parity on a
// success path. Nodes covered only by an error path stay on the server, since
// their success may need a secret or the network the runner does not grant.
// Nodes that keep state in SQLite stay on the server too, because a runner
// without a SQLite directory loses that state when the run ends.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const CORE_MODULES = [
  "@nodetool-ai/core-nodes/nodes/constant",
  "@nodetool-ai/core-nodes/nodes/control",
  "@nodetool-ai/core-nodes/nodes/input"
];

// Audio sources cannot finish in the original single-node parity fixtures.
// Their finite render and effect paths are qualified by gr_audio_render_tests
// and the editor's LocalRunTests, using the same PCM hashes as TypeScript.
const AUDIO_SIGNAL_TYPES = [
  "nodetool.audio.synth.Oscillator",
  "nodetool.audio.synth.LFO",
  "nodetool.audio.synth.Gate",
  "nodetool.audio.synth.Sampler",
  "nodetool.audio.synth.Trigger",
  "nodetool.audio.realtime.AudioToChunks",
  "nodetool.audio.realtime.ChunksToAudio",
  "nodetool.audio.realtime.AudioOutput"
];

// Provider-backed nodes require an embedder-granted provider bridge (such as
// the local daemon's provider sidecar) and are rejected by GraphRunner::canRun
// when no provider grant is present.
const PROVIDER_NODE_TYPES = [
  "anthropic.text.WebSearch",
  "claude_code.text.WebSearch",
  "codex.image.CreateImage",
  "codex.text.WebSearch",
  "gemini.audio.TextToSpeech",
  "gemini.audio.Transcribe",
  "gemini.image.ImageGeneration",
  "gemini.text.Embedding",
  "gemini.text.GroundedSearch",
  "gemini.video.ImageToVideo",
  "gemini.video.TextToVideo",
  "kie.dynamic_schema.KieAI",
  "lib.browser.Screenshot",
  "lib.comfy.RunComfyGraphOnCloud",
  "lib.comfy.RunWorkflow",
  "lib.comfy.RunWorkflowOnCloud",
  "lib.comfy.RunWorkflowOnWorker",
  "lib.stable_diffusion_cpp.GenerateImage",
  "lib.wan2gp.Generate",
  "lib.wan2gp.ImageToVideo",
  "lib.wan2gp.ListModels",
  "lib.wan2gp.TextToVideo",
  "mistral.embeddings.Embedding",
  "mistral.text.ChatComplete",
  "mistral.text.CodeComplete",
  "mistral.vision.ImageToText",
  "mistral.vision.OCR",
  "nodetool.agents.Agent",
  "nodetool.agents.Classifier",
  "nodetool.agents.CreateThread",
  "nodetool.agents.Decision",
  "nodetool.agents.EnhancePrompt",
  "nodetool.agents.Extractor",
  "nodetool.agents.Summarizer",
  "nodetool.audio.AudioToAudio",
  "nodetool.audio.TextToMusic",
  "nodetool.audio.TextToSpeech",
  "nodetool.creative.Director",
  "nodetool.creative.ShotChain",
  "nodetool.generators.ChartGenerator",
  "nodetool.generators.DataGenerator",
  "nodetool.generators.ListGenerator",
  "nodetool.generators.SVGGenerator",
  "nodetool.generators.StructuredOutputGenerator",
  "nodetool.image.EstimateDepth",
  "nodetool.image.ImageToImage",
  "nodetool.image.Relight",
  "nodetool.image.RemoveBackground",
  "nodetool.image.Segment",
  "nodetool.image.TextToImage",
  "nodetool.image.Upscale",
  "nodetool.image.Vectorize",
  "nodetool.model3d.ImageTo3D",
  "nodetool.model3d.RenderToImage",
  "nodetool.model3d.TextTo3D",
  "nodetool.script.VoiceScript",
  "nodetool.script.WriteScript",
  "nodetool.storyboard.CreateStoryboard",
  "nodetool.storyboard.RenderClips",
  "nodetool.storyboard.RenderStills",
  "nodetool.text.AutomaticSpeechRecognition",
  "nodetool.text.Embedding",
  "nodetool.text.Rerank",
  "nodetool.video.ImageToVideo",
  "nodetool.video.LipSync",
  "nodetool.video.ReferenceToVideo",
  "nodetool.video.TextToVideo",
  "nodetool.video.VideoToVideo",
  "openai.agents.LiveAgent",
  "openai.agents.RealtimeAgent",
  "openai.agents.RealtimeTranscription",
  "openai.audio.TextToSpeech",
  "openai.audio.Transcribe",
  "openai.audio.Translate",
  "openai.image.CreateImage",
  "openai.image.EditImage",
  "openai.image.ImageVariation",
  "openai.text.Embedding",
  "openai.text.Moderation",
  "openai.text.WebSearch",
  "vertex.audio.TextToSpeech",
  "vertex.audio.Transcribe",
  "vertex.image.ImageGeneration",
  "vertex.text.Embedding",
  "vertex.text.GroundedSearch",
  "vertex.video.ImageToVideo",
  "vertex.video.TextToVideo",
  "xai.image.GenerateImage",
  "xai.text.ChatComplete",
  "xai.text.WebSearch",
  "xai.vision.ImageToText"
];

// Stateful SQLite and vector nodes require HostOptions::sqliteDirectory and are
// rejected by GraphRunner::canRun when no SQLite directory is granted.
const SQLITE_NODE_TYPES = [
  "lib.sqlite.GetDatabasePath",
  "vector.Collection",
  "vector.Count",
  "vector.GetDocuments",
  "vector.HybridSearch",
  "vector.IndexAggregatedText",
  "vector.IndexEmbedding",
  "vector.IndexImage",
  "vector.IndexString",
  "vector.IndexTextChunk",
  "vector.Peek",
  "vector.QueryImage",
  "vector.QueryText",
  "vector.RemoveOverlap"
];

// Nodes supported by native host capabilities (media, image/vips, canvas,
// GPU, WASM, C++ kernel subgraphs, and daemon/SQLite document stores) beyond
// the original single-node parity baseline.
const NATIVE_PORTED_TYPES = [
  "lib.charts.ChartRenderer",
  "lib.grid.SliceImageGrid",
  "lib.svg.SVGToImage",
  "lib.video.download.YtDlpDownload",
  "messaging.discord.DiscordBotTrigger",
  "messaging.telegram.TelegramBotTrigger",
  "nodetool.audio.CreateSilence",
  "nodetool.audio.MonoToStereo",
  "nodetool.audio.OverlayAudio",
  "nodetool.blender.BakeTimelineClip",
  "nodetool.blender.ExportModel",
  "nodetool.blender.PrepareForEngine",
  "nodetool.blender.RenderAnimation",
  "nodetool.blender.RenderImage",
  "nodetool.blender.RenderPasses",
  "nodetool.entity.CreateEntity",
  "nodetool.entity.ListEntities",
  "nodetool.entity.LoadEntity",
  "nodetool.fake.GenerateImage",
  "nodetool.game.MusicLoop",
  "nodetool.game.SeamlessImage",
  "nodetool.game.SlotPrompt",
  "nodetool.game.SoundEffect",
  "nodetool.game.SpriteSheet",
  "nodetool.game.StageGameAssets",
  "nodetool.game.Tileset",
  "nodetool.image.BatchToList",
  "nodetool.image.Painter",
  "nodetool.model3d.Boolean3D",
  "nodetool.model3d.Decimate",
  "nodetool.model3d.LoadModel3DFile",
  "nodetool.script.FillScript",
  "nodetool.script.LoadScript",
  "nodetool.script.ScriptToSubtitles",
  "nodetool.script.ScriptToTimeline",
  "nodetool.sketch.CreateSketch",
  "nodetool.sketch.RenderSketch",
  "nodetool.sketch.SketchLayers",
  "nodetool.storyboard.AssembleTimeline",
  "nodetool.storyboard.LoadStoryboard",
  "nodetool.storyboard.RecastStoryboard",
  "nodetool.storyboard.StoryboardShots",
  "nodetool.text.LoadTextAssets",
  "nodetool.timeline.AddClips",
  "nodetool.timeline.FillTimelineText",
  "nodetool.timeline.RenderTimeline",
  "nodetool.timeline.RetargetTimeline",
  "nodetool.timeline.Transcript",
  "nodetool.variable.GetVariable",
  "nodetool.video.AddAudio",
  "nodetool.video.AddSubtitles",
  "nodetool.video.Blur",
  "nodetool.video.ChromaKey",
  "nodetool.video.ColorBalance",
  "nodetool.video.Concat",
  "nodetool.video.Denoise",
  "nodetool.video.EaseCurve",
  "nodetool.video.Element",
  "nodetool.video.ExtractAudio",
  "nodetool.video.ExtractFrame",
  "nodetool.video.ForEachFrame",
  "nodetool.video.Fps",
  "nodetool.video.FrameToVideo",
  "nodetool.video.GetVideoInfo",
  "nodetool.video.Keyframe",
  "nodetool.video.LoadVideoFile",
  "nodetool.video.Overlay",
  "nodetool.video.Resize",
  "nodetool.video.Reverse",
  "nodetool.video.Rotate",
  "nodetool.video.Saturation",
  "nodetool.video.SaveVideo",
  "nodetool.video.SetSpeed",
  "nodetool.video.Sharpness",
  "nodetool.video.Shot",
  "nodetool.video.Stabilize",
  "nodetool.video.Transition",
  "nodetool.video.Trim",
  "nodetool.workflows.app_node.App",
  "nodetool.workflows.workflow_node.Workflow"
];

export function localAdmission(baselinePath = join(here, "..", "parity", "baseline.json")) {
  const { nodes } = JSON.parse(readFileSync(baselinePath, "utf8"));
  const types = Object.entries(nodes)
    .filter(([, entry]) =>
      entry.status === "parity" &&
      !(entry.reason ?? "").includes("only the error path"))
    .map(([type]) => type)
    .sort();
  return {
    modules: CORE_MODULES,
    types: [
      ...new Set([
        ...types,
        ...AUDIO_SIGNAL_TYPES,
        ...PROVIDER_NODE_TYPES,
        ...SQLITE_NODE_TYPES,
        ...NATIVE_PORTED_TYPES
      ])
    ].sort()
  };
}
