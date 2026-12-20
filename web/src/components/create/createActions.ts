/**
 * What a media feed tile can do beyond showing its result.
 *
 * - `Use` loads a generated take's prompt, mode, model, settings, and
 *   references back into the prompt bar — or attaches a plain Library asset as
 *   a reference — so the user can tweak inputs and run again in place.
 * - `Edit` builds an editable workflow behind any generated take (with or
 *   without presets, covering image, video, speech, and music), or opens plain
 *   Library images in Sketch / videos in Timeline.
 * - `Download` saves the result directly.
 */
import {
  compilePresets,
  presetToWorkflow,
  renderedWorkflow,
  type Preset,
  type PresetMode
} from "@nodetool-ai/presets";
import type { Graph } from "../../stores/ApiTypes";
import { presetCatalog } from "../../lib/presets/catalog";
import type { CreateFeedItem } from "./createFeed";
import type { GenerationRequestSettings } from "../../stores/GenerationActivityStore";
import useMediaGenerationStore, {
  type AudioFormat,
  type ImageResolution,
  type PresetMediaMode,
  type VideoResolution
} from "../../stores/MediaGenerationStore";
import {
  useCreateViewStore,
  type CreateMode,
  type CreateReference
} from "../../stores/CreateViewStore";
import { batchSeeds } from "./createRequest";

/** The request a retake sends: the same settings and prompt, a fresh seed. */
export const retakeRequest = (
  item: CreateFeedItem
): (GenerationRequestSettings & { prompt: string; seed: number }) | null => {
  if (!item.request || item.prompt === null) {
    return null;
  }
  const { seed: _previousSeed, ...settings } = item.request;
  const [seed] = batchSeeds(1);
  const request = { ...settings, prompt: item.prompt, seed };
  if (item.presetIds.length > 0) {
    return { ...request, preset_ids: item.presetIds };
  }
  return request;
};

const PRESET_MODES: ReadonlySet<string> = new Set<PresetMode>([
  "video",
  "image_to_video",
  "reference_to_video",
  "image",
  "image_edit",
  "video_edit"
]);

type AudioWorkflowMode = "audio" | "music";
type SupportedWorkflowMode = PresetMode | AudioWorkflowMode;

const AUDIO_WORKFLOW_MODES: ReadonlySet<string> = new Set<AudioWorkflowMode>([
  "audio",
  "music"
]);

interface WorkflowModel {
  provider: string;
  id: string;
}

/** The model and mode an item needs to become a workflow, or null. */
const workflowTarget = (
  item: CreateFeedItem
): { mode: SupportedWorkflowMode; model: WorkflowModel } | null => {
  const { request } = item;
  if (!request) {
    return null;
  }
  const { mode, provider, model } = request;
  if (
    typeof mode !== "string" ||
    typeof provider !== "string" ||
    typeof model !== "string"
  ) {
    return null;
  }
  if (AUDIO_WORKFLOW_MODES.has(mode)) {
    return { mode: mode as AudioWorkflowMode, model: { provider, id: model } };
  }
  if (!PRESET_MODES.has(mode)) {
    return null;
  }
  const resolvedMode =
    mode === "video" && request.capability === "reference_to_video"
      ? "reference_to_video"
      : mode === "video" && request.source_asset_id
        ? "image_to_video"
        : mode;
  return {
    mode: resolvedMode as PresetMode,
    model: { provider, id: model }
  };
};

/**
 * Open as workflow is available for every generated take whose request
 * recorded a supported mode, provider, and model (with or without presets).
 */
export const canOpenAsWorkflow = (item: CreateFeedItem): boolean =>
  workflowTarget(item) !== null;

/**
 * Edit opens the media's own editor, whether the item was generated or
 * uploaded: images open the image editor, videos a timeline, audio the audio
 * editor. Open as workflow is a separate More menu action.
 */
export const canEditFeedItem = (item: CreateFeedItem): boolean =>
  item.assetId !== null &&
  (item.kind === "image" || item.kind === "video" || item.kind === "audio");

/**
 * Use works on generated takes (reloads prompt & settings) and plain Library
 * images/videos (attaches as reference in the prompt bar).
 */
export const canUseFeedItem = (item: CreateFeedItem): boolean =>
  item.request !== null ||
  Boolean(item.prompt) ||
  (item.assetId !== null && (item.kind === "image" || item.kind === "video"));

const audioTakeToWorkflowGraph = (
  mode: AudioWorkflowMode,
  model: WorkflowModel,
  item: CreateFeedItem
): Graph => {
  const prompt = item.prompt ?? "";
  const request = item.request ?? {};
  if (mode === "audio") {
    const voice = typeof request.voice === "string" ? request.voice : undefined;
    const speed = typeof request.speed === "number" ? request.speed : undefined;
    const ttsModel: Record<string, unknown> = {
      type: "tts_model",
      provider: model.provider,
      id: model.id,
      name: model.id
    };
    if (voice) {
      ttsModel.selected_voice = voice;
    }
    const ttsData: Record<string, unknown> = { model: ttsModel };
    if (speed !== undefined) {
      ttsData.speed = speed;
    }
    return {
      nodes: [
        {
          id: "prompt",
          type: "nodetool.input.StringInput",
          data: { name: "text", value: prompt },
          ui_properties: { position: { x: 80, y: 80 } }
        },
        {
          id: "generate",
          type: "nodetool.audio.TextToSpeech",
          data: ttsData,
          ui_properties: { position: { x: 420, y: 80 } }
        },
        {
          id: "output",
          type: "nodetool.output.Output",
          data: { name: "result" },
          ui_properties: { position: { x: 760, y: 80 } }
        }
      ],
      edges: [
        {
          id: "prompt-generate",
          source: "prompt",
          sourceHandle: "output",
          target: "generate",
          targetHandle: "text"
        },
        {
          id: "generate-output",
          source: "generate",
          sourceHandle: "audio",
          target: "output",
          targetHandle: "value"
        }
      ]
    };
  }
  const duration =
    typeof request.duration === "number" ? request.duration : undefined;
  const musicData: Record<string, unknown> = {
    model: {
      type: "music_model",
      provider: model.provider,
      id: model.id,
      name: model.id
    }
  };
  if (duration !== undefined) {
    musicData.duration = duration;
  }
  return {
    nodes: [
      {
        id: "prompt",
        type: "nodetool.input.StringInput",
        data: { name: "prompt", value: prompt },
        ui_properties: { position: { x: 80, y: 80 } }
      },
      {
        id: "generate",
        type: "nodetool.audio.TextToMusic",
        data: musicData,
        ui_properties: { position: { x: 420, y: 80 } }
      },
      {
        id: "output",
        type: "nodetool.output.Output",
        data: { name: "result" },
        ui_properties: { position: { x: 760, y: 80 } }
      }
    ],
    edges: [
      {
        id: "prompt-generate",
        source: "prompt",
        sourceHandle: "output",
        target: "generate",
        targetHandle: "prompt"
      },
      {
        id: "generate-output",
        source: "generate",
        sourceHandle: "audio",
        target: "output",
        targetHandle: "value"
      }
    ]
  };
};

/**
 * Builds an editable workflow graph for any generated take (preset stack,
 * plain image/video render, or speech/music generation).
 */
export const generationToWorkflowGraph = (item: CreateFeedItem): Graph => {
  const target = workflowTarget(item);
  if (!target) {
    throw new Error("This take has no recorded settings to build a workflow from.");
  }
  if (target.mode === "audio" || target.mode === "music") {
    return audioTakeToWorkflowGraph(target.mode, target.model, item);
  }

  const ejected = (() => {
    if (item.presetIds.length > 0) {
      const presets = item.presetIds.map((id) => {
        const preset = presetCatalog.getPreset(id);
        if (!preset) {
          throw new Error(`The preset ${id} is not in the catalogue any more.`);
        }
        return preset;
      });
      const [first] = presets;
      const graph = presetToWorkflow(first as Preset, {
        model: target.model,
        mode: target.mode
      });
      if (presets.length > 1) {
        const compiled = compilePresets(item.presetIds, {
          catalog: presetCatalog,
          modelId: target.model.id,
          mode: target.mode,
          prompt: "{{ prompt }}"
        });
        for (const node of graph.nodes) {
          if (node.id === "template") {
            node.data = { ...node.data, string: compiled.prompt };
          } else if (node.id === "generate") {
            node.data = { ...node.data, ...compiled.params };
          }
        }
      }
      return graph;
    }
    return renderedWorkflow(
      { model: target.model, mode: target.mode },
      item.prompt ?? ""
    );
  })();

  const promptInput = ejected.nodes.find((node) => node.id === "prompt");
  if (promptInput) promptInput.data.value = item.prompt ?? "";
  const generate = ejected.nodes.find((node) => node.id === "generate");
  if (generate && item.request) {
    for (const key of [
      "aspect_ratio",
      "resolution",
      "seed",
      "width",
      "height"
    ] as const) {
      if (item.request[key] !== undefined)
        generate.data[key] = item.request[key];
    }
    if (item.request.duration !== undefined)
      generate.data.duration_seconds = item.request.duration;
    if (typeof item.request.source_asset_id === "string") {
      const type = target.mode === "video_edit" ? "video" : "image";
      let input = ejected.nodes.find((node) => node.id === type);
      if (!input) {
        input = {
          id: type,
          type:
            type === "video"
              ? "nodetool.input.VideoInput"
              : "nodetool.input.ImageInput",
          data: { name: type },
          position: { x: 80, y: 320 }
        };
        ejected.nodes.push(input);
        ejected.edges.push({
          id: `${type}-generate`,
          source: type,
          sourceHandle: "output",
          target: "generate",
          targetHandle: type
        });
      }
      input.data.value = { type, asset_id: item.request.source_asset_id };
    }
  }
  return {
    nodes: ejected.nodes.map(({ position, ...node }) => ({
      ...node,
      ui_properties: { position }
    })),
    edges: ejected.edges
  };
};

/** Resolve the CreateMode matching a recorded generation request. */
const createModeFromRequest = (
  request: GenerationRequestSettings | null,
  fallbackKind: CreateFeedItem["kind"]
): CreateMode => {
  const mode = request?.mode;
  if (mode === "image" || mode === "image_edit" || mode === "audio" || mode === "music") {
    return mode;
  }
  if (mode === "video_edit") {
    return "retake";
  }
  if (mode === "video_extend") {
    return "extend";
  }
  if (mode === "video") {
    if (request?.capability === "reference_to_video") {
      return "reference_to_video";
    }
    if (request?.source_asset_id) {
      return "image_to_video";
    }
    return "video";
  }
  if (fallbackKind === "video") return "video";
  if (fallbackKind === "audio") return "audio";
  return "image";
};

const extractRequestReferences = (
  request: GenerationRequestSettings | null,
  mode: CreateMode
): CreateReference[] => {
  if (!request) {
    return [];
  }
  const refs: CreateReference[] = [];
  const pushRef = (assetId: unknown, contentType: string, label: string) => {
    if (typeof assetId === "string" && assetId.length > 0) {
      refs.push({ assetId, contentType, name: label });
    }
  };
  if (typeof request.source_asset_id === "string") {
    const isVideoSource = mode === "retake" || mode === "extend";
    pushRef(
      request.source_asset_id,
      isVideoSource ? "video/mp4" : "image/png",
      request.source_asset_id
    );
  }
  if (Array.isArray(request.reference_images)) {
    for (const ref of request.reference_images) {
      if (ref && typeof ref === "object" && "asset_id" in ref) {
        const assetId = (ref as { asset_id?: unknown }).asset_id;
        pushRef(assetId, "image/png", String(assetId ?? "image"));
      }
    }
  }
  if (Array.isArray(request.reference_videos)) {
    for (const ref of request.reference_videos) {
      if (ref && typeof ref === "object" && "asset_id" in ref) {
        const assetId = (ref as { asset_id?: unknown }).asset_id;
        pushRef(assetId, "video/mp4", String(assetId ?? "video"));
      }
    }
  }
  return refs;
};

/**
 * Loads a take's mode, prompt, model, settings, and references into the
 * composer stores so the user can tweak inputs and run again.
 */
export const applyTakeToPrompt = (item: CreateFeedItem, draftId: string): void => {
  const createStore = useCreateViewStore.getState();
  const mediaStore = useMediaGenerationStore.getState();
  const request = item.request;
  const mode = createModeFromRequest(request, item.kind);

  createStore.setMode(draftId, mode);
  if (item.prompt !== null) {
    createStore.setPrompt(draftId, item.prompt);
  }
  createStore.clearReferences(draftId);
  const refs = extractRequestReferences(request, mode);
  if (refs.length > 0) {
    createStore.addReferences(draftId, refs);
  }

  if (!request) {
    return;
  }

  const provider = typeof request.provider === "string" ? request.provider : null;
  const modelId = typeof request.model === "string" ? request.model : null;
  const aspectRatio =
    typeof request.aspect_ratio === "string" ? request.aspect_ratio : undefined;
  const duration =
    typeof request.duration === "number" ? request.duration : undefined;

  if (mode === "image" || mode === "image_edit") {
    const resolution =
      request.resolution === "1K" ||
      request.resolution === "2K" ||
      request.resolution === "4K"
        ? (request.resolution as ImageResolution)
        : undefined;
    const model =
      provider && modelId
        ? {
            type: "image_model" as const,
            provider: provider as never,
            id: modelId,
            name: modelId,
            path: ""
          }
        : undefined;
    if (mode === "image") {
      const params: Parameters<typeof mediaStore.setImageParams>[0] = {};
      if (model) {
        params.model = model;
      }
      if (aspectRatio) {
        params.aspectRatio = aspectRatio;
      }
      if (resolution) {
        params.resolution = resolution;
      }
      mediaStore.setImageParams(params);
    } else {
      const params: Parameters<typeof mediaStore.setImageEditParams>[0] = {};
      if (model) {
        params.model = model;
      }
      if (aspectRatio) {
        params.aspectRatio = aspectRatio;
      }
      if (resolution) {
        params.resolution = resolution;
      }
      if (typeof request.strength === "number") {
        params.strength = request.strength;
      }
      if (typeof request.num_inference_steps === "number") {
        params.numInferenceSteps = request.num_inference_steps;
      }
      mediaStore.setImageEditParams(params);
    }
  } else if (
    mode === "video" ||
    mode === "image_to_video" ||
    mode === "reference_to_video" ||
    mode === "retake" ||
    mode === "extend"
  ) {
    const resolution =
      request.resolution === "480p" ||
      request.resolution === "720p" ||
      request.resolution === "1080p" ||
      request.resolution === "4k"
        ? (request.resolution as VideoResolution)
        : undefined;
    const model =
      provider && modelId
        ? {
            type: "video_model" as const,
            provider: provider as never,
            id: modelId,
            name: modelId,
            path: ""
          }
        : undefined;
    if (mode === "video" || mode === "image_to_video" || mode === "reference_to_video") {
      const params: Parameters<typeof mediaStore.setVideoParams>[0] = {};
      if (model) {
        params.model = model;
      }
      if (aspectRatio) {
        params.aspectRatio = aspectRatio;
      }
      if (resolution) {
        params.resolution = resolution;
      }
      if (duration !== undefined) {
        params.duration = duration;
      }
      if (mode === "video") {
        mediaStore.setVideoParams(params);
      } else if (mode === "image_to_video") {
        mediaStore.setImageToVideoParams(params);
      } else {
        mediaStore.setReferenceToVideoParams(params);
      }
    } else if (mode === "retake") {
      const params: Parameters<typeof mediaStore.setRetakeParams>[0] = {};
      if (model) {
        params.model = model;
      }
      mediaStore.setRetakeParams(params);
    } else if (mode === "extend") {
      const params: Parameters<typeof mediaStore.setExtendParams>[0] = {};
      if (model) {
        params.model = model;
      }
      if (duration !== undefined) {
        params.duration = duration;
      }
      mediaStore.setExtendParams(params);
    }
  } else if (mode === "audio") {
    const voice = typeof request.voice === "string" ? request.voice : undefined;
    const model =
      provider && modelId
        ? {
            type: "tts_model" as const,
            provider: provider as never,
            id: modelId,
            name: modelId,
            path: "",
            voices: voice ? [voice] : [],
            selected_voice: voice ?? ""
          }
        : undefined;
    const params: Parameters<typeof mediaStore.setAudioParams>[0] = {};
    if (model) {
      params.model = model;
    }
    if (voice) {
      params.voice = voice;
    }
    if (typeof request.speed === "number") {
      params.speed = request.speed;
    }
    if (
      request.audio_format === "mp3" ||
      request.audio_format === "wav" ||
      request.audio_format === "ogg" ||
      request.audio_format === "flac"
    ) {
      params.format = request.audio_format as AudioFormat;
    }
    mediaStore.setAudioParams(params);
  } else if (mode === "music") {
    const model =
      provider && modelId
        ? {
            type: "music_model" as const,
            provider: provider as never,
            id: modelId,
            name: modelId,
            path: ""
          }
        : undefined;
    const params: Parameters<typeof mediaStore.setMusicParams>[0] = {};
    if (model) {
      params.model = model;
    }
    if (duration !== undefined) {
      params.duration = duration;
    }
    mediaStore.setMusicParams(params);
  }

  if (
    item.presetIds.length > 0 &&
    (mode === "image" ||
      mode === "image_edit" ||
      mode === "video" ||
      mode === "image_to_video" ||
      mode === "reference_to_video" ||
      mode === "retake")
  ) {
    mediaStore.setPresetIds(mode as PresetMediaMode, item.presetIds);
  }
};

/** The content type an item's asset is attached under when its record is not loaded. */
const KIND_CONTENT_TYPE: Record<string, string> = {
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg"
};

/**
 * A finished item as a prompt reference, or null while it has no result.
 * `translate` names a take with no prompt.
 */
export const referenceFromItem = (
  item: CreateFeedItem,
  translate: (key: string, options?: Record<string, unknown>) => string
): CreateReference | null => {
  if (!item.assetId) {
    return null;
  }
  return {
    assetId: item.assetId,
    contentType:
      item.asset?.content_type || KIND_CONTENT_TYPE[item.kind] || "application/octet-stream",
    name:
      item.prompt?.slice(0, 40) ||
      translate("generations.untitled", { kind: translate(`generations.kind.${item.kind}`) })
  };
};
