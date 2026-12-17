/**
 * The `media` module's specs — data only, no implementation.
 *
 * Split out so a belt can be assembled synchronously: the registry's eager
 * spec table imports this file, never `media.ts`, so nothing the
 * implementations pull in reaches the entry graph. `media.ts` imports these
 * back and attaches each to its implementation, so there is one spec object
 * behind both halves.
 */

import type { CapabilitySpec } from "./types.js";
import type { JsonSchema } from "@nodetool-ai/runtime";
import { isString } from "../utils/type-guards.js";

export const MAX_COMPARE_IMAGES = 8;

export const DEFAULT_VIDEO_PROMPT = "Describe this video in detail.";
export const DEFAULT_UNDERSTAND_VIDEO_TOKENS = 1500;
export const MAX_UNDERSTAND_VIDEO_TOKENS = 8192;

const ASSET_DESTINATION_PROPERTIES = {
  project_id: {
    type: "string" as const,
    description:
      "Optional destination project id (full id, 12-char prefix, or personal:<user_id>). Defaults to the current project or Personal."
  },
  directory: {
    type: "string" as const,
    description:
      "Optional project-relative subfolder (e.g. 'renders/ep01', or '.' for the project root). Ignored when output_file is set; defaults to 'Generated'."
  }
};

export const GENERATE_IMAGE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 },
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: {
      type: "string" as const,
      description:
        "Provider id from find_model. Optional when `model` is a find_model hit or its `.ref`."
    },
    model: {
      type: "string" as const,
      description:
        "Model id from find_model, or the whole find_model hit / `.ref` object."
    },
    prompt: { type: "string" as const, description: "Text prompt." },
    output_file: {
      type: "string" as const,
      description:
        "Optional workspace-relative path to also write the result. Omit to rely on the asset URI."
    },
    ...ASSET_DESTINATION_PROPERTIES,
    negative_prompt: { type: "string" as const },
    width: { type: "number" as const },
    height: { type: "number" as const },
    aspect_ratio: {
      type: "string" as const,
      description:
        "Output aspect ratio such as \"16:9\", \"3:2\" or \"1:1\". The provider rejects a ratio it does not offer."
    },
    resolution: {
      type: "string" as const,
      description: "Output resolution tier the model lists, such as \"2k\"."
    },
    quality: { type: "string" as const }
  },
  required: ["provider", "model", "prompt"]
};

export const EDIT_IMAGE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 },
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: {
      type: "string" as const,
      description:
        "Provider id from find_model. Optional when `model` is a find_model hit or its `.ref`."
    },
    model: {
      type: "string" as const,
      description:
        "Model id from find_model, or the whole find_model hit / `.ref` object."
    },
    input_file: {
      type: "string" as const,
      description:
        "Workspace-relative path of the source image (or asset:// URI)."
    },
    reference_files: {
      type: "array" as const,
      items: { type: "string" as const },
      description:
        "Extra images the model should match — style, subject, or an earlier approved result. Each is a workspace-relative path or asset:// URI, and they are sent after input_file."
    },
    prompt: {
      type: "string" as const,
      description: "Text prompt describing the desired transformation."
    },
    output_file: {
      type: "string" as const,
      description: "Optional workspace-relative path to also write the result."
    },
    ...ASSET_DESTINATION_PROPERTIES,
    negative_prompt: { type: "string" as const },
    target_width: { type: "number" as const },
    target_height: { type: "number" as const },
    aspect_ratio: {
      type: "string" as const,
      description:
        "Output aspect ratio such as \"16:9\", \"3:2\" or \"1:1\". The provider rejects a ratio it does not offer."
    },
    resolution: {
      type: "string" as const,
      description: "Output resolution tier the model lists, such as \"2k\"."
    },
    quality: { type: "string" as const },
    strength: { type: "number" as const }
  },
  required: ["provider", "model", "input_file", "prompt"]
};

export const SEGMENT_IMAGE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: {
      type: "string" as const,
      description:
        "Provider id from find_model. Optional when `model` is a find_model hit or its `.ref`."
    },
    model: {
      type: "string" as const,
      description:
        "Model id from find_model, or the whole find_model hit / `.ref` object."
    },
    input_file: {
      type: "string" as const,
      description:
        "Workspace-relative path of the image to segment (or asset:// URI)."
    },
    prompt: {
      type: "string" as const,
      description:
        'The concept to segment, e.g. "the red car". Leave it out to ask the model for whatever objects it finds.'
    },
    points: {
      type: "array" as const,
      description:
        "Clicks that point at one object, in source-image pixels. `include: false` marks a point that is NOT part of it.",
      items: {
        type: "object" as const,
        properties: {
          x: { type: "number" as const },
          y: { type: "number" as const },
          include: { type: "boolean" as const }
        },
        required: ["x", "y"]
      }
    },
    box: {
      type: "object" as const,
      description: "A rectangle around one object, in source-image pixels.",
      properties: {
        x: { type: "number" as const },
        y: { type: "number" as const },
        width: { type: "number" as const },
        height: { type: "number" as const }
      },
      required: ["x", "y", "width", "height"]
    },
    max_masks: {
      type: "number" as const,
      description: "Upper bound on how many masks to return."
    },
    min_confidence: {
      type: "number" as const,
      description: "Drop masks the model scores below this (0-1)."
    },
    ...ASSET_DESTINATION_PROPERTIES
  },
  required: ["provider", "model", "input_file"]
};

export const GENERATE_VIDEO_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 },
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: {
      type: "string" as const,
      description:
        "Provider id from find_model. Optional when `model` is a find_model hit or its `.ref`."
    },
    model: {
      type: "string" as const,
      description:
        "Model id from find_model, or the whole find_model hit / `.ref` object."
    },
    prompt: { type: "string" as const },
    output_file: {
      type: "string" as const,
      description: "Optional workspace-relative path to also write the result."
    },
    ...ASSET_DESTINATION_PROPERTIES,
    negative_prompt: { type: "string" as const },
    num_frames: { type: "number" as const },
    duration_seconds: {
      type: "number" as const,
      description:
        "Requested clip length. Models honour this loosely, clamp it to the lengths they support, and some ignore it — measure the result with analyze_video before cutting to it."
    },
    aspect_ratio: { type: "string" as const },
    resolution: { type: "string" as const }
  },
  required: ["provider", "model", "prompt"]
};

export const ANIMATE_IMAGE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 },
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: { type: "string" as const },
    model: { type: "string" as const },
    input_file: {
      type: "string" as const,
      description:
        "Workspace-relative path of the source image (or asset:// URI)."
    },
    end_frame_file: {
      type: "string" as const,
      description:
        "Optional workspace-relative path (or asset:// URI) of the image the clip ends on. Only models that take a last frame accept it; the call fails on one that does not."
    },
    output_file: {
      type: "string" as const,
      description: "Optional workspace-relative path to also write the result."
    },
    ...ASSET_DESTINATION_PROPERTIES,
    prompt: { type: "string" as const },
    num_frames: { type: "number" as const },
    duration_seconds: {
      type: "number" as const,
      description:
        "Requested clip length. Models honour this loosely, clamp it to the lengths they support, and some ignore it — measure the result with analyze_video before cutting to it."
    },
    aspect_ratio: { type: "string" as const },
    resolution: { type: "string" as const }
  },
  required: ["provider", "model", "input_file"]
};

export const VIDEO_FROM_REFERENCES_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: { type: "string" as const },
    model: { type: "string" as const },
    reference_files: {
      type: "array" as const,
      items: { type: "string" as const },
      description:
        "The references that condition the clip — workspace-relative paths or asset:// URIs. Images, videos and audio (mp3/wav/ogg/m4a/flac: a voiced take or music the clip should follow, for models that take audio references) may be mixed; each is routed by its own type. At least one image or video is required."
    },
    output_file: {
      type: "string" as const,
      description: "Optional workspace-relative path to also write the result."
    },
    ...ASSET_DESTINATION_PROPERTIES,
    prompt: {
      type: "string" as const,
      description:
        "What happens in the shot. The references say who and what is in it, so describe the action and the camera rather than re-describing the subject."
    },
    use_reference_video_audio: {
      type: "boolean" as const,
      description:
        "Keep the audio of the first reference video instead of what the model would synthesize. Only some models accept it; one that does not rejects the call."
    },
    negative_prompt: { type: "string" as const },
    num_frames: { type: "number" as const },
    duration_seconds: {
      type: "number" as const,
      description:
        "Requested clip length. Models honour this loosely, clamp it to the lengths they support, and some ignore it — measure the result with analyze_video before cutting to it."
    },
    aspect_ratio: { type: "string" as const },
    resolution: { type: "string" as const }
  },
  required: ["provider", "model", "reference_files"]
};

export const GENERATE_SPEECH_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: { type: "string" as const },
    model: { type: "string" as const },
    text: { type: "string" as const, description: "Text to speak." },
    output_file: {
      type: "string" as const,
      description:
        "Optional workspace-relative path to also write the audio file (mp3/wav/pcm depending on provider)."
    },
    ...ASSET_DESTINATION_PROPERTIES,
    voice: {
      type: "string" as const,
      description:
        "A preset voice name from the model's voice list, or any voice id the provider accepts (a cloned or voice-library voice)."
    },
    voice_id: {
      type: "string" as const,
      description: "Same as `voice`. Used when `voice` is not set."
    },
    speed: {
      type: "number" as const,
      description: "Speech speed (e.g. 0.25–4.0)."
    },
    instructions: {
      type: "string" as const,
      description:
        "Delivery direction for models that take one (e.g. 'whispering, tired')."
    }
  },
  required: ["provider", "model", "text"]
};

export const GENERATE_MUSIC_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    background: {
      type: "boolean" as const,
      description:
        "Return at once with a generation_id while the provider works; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    provider: { type: "string" as const },
    model: { type: "string" as const },
    prompt: {
      type: "string" as const,
      description:
        "What the music should sound like — style, mood, instruments."
    },
    lyrics: {
      type: "string" as const,
      description:
        "Optional lyrics, for models that sing. Omit for an instrumental."
    },
    duration_seconds: {
      type: "number" as const,
      description:
        "Requested length. Models honour this loosely and some ignore it — probe the result with media_probe before cutting to it."
    },
    output_file: {
      type: "string" as const,
      description:
        "Optional workspace-relative path to also write the audio file."
    },
    ...ASSET_DESTINATION_PROPERTIES
  },
  required: ["provider", "model", "prompt"]
};

export const TRANSCRIBE_AUDIO_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: { type: "string" as const },
    model: { type: "string" as const },
    input_file: {
      type: "string" as const,
      description:
        "Workspace-relative path of the audio file to transcribe (or asset:// URI)."
    },
    language: {
      type: "string" as const,
      description: "Optional ISO 639-1 language hint (e.g. 'en')."
    },
    prompt: {
      type: "string" as const,
      description: "Optional context to bias the model."
    }
  },
  required: ["provider", "model", "input_file"]
};

export const EMBED_TEXT_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: { type: "string" as const },
    model: { type: "string" as const },
    text: {
      oneOf: [
        { type: "string" as const },
        { type: "array" as const, items: { type: "string" as const } }
      ],
      description: "A single string or an array of strings to embed."
    },
    dimensions: {
      type: "number" as const,
      description:
        "Optional target dimensions if the model supports truncation."
    }
  },
  required: ["provider", "model", "text"]
};

export const CRITIQUE_IMAGE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: {
      type: "string" as const,
      description: "Provider id of a vision-capable chat model (find_model)."
    },
    model: { type: "string" as const, description: "Model id." },
    image: {
      type: "string" as const,
      description:
        "Image to critique: asset id, asset:// URI, URL, or data URI."
    },
    brief: {
      type: "string" as const,
      description:
        "What the image is supposed to be — the original creative brief, " +
        "including mood, constraints, and any must-have elements."
    },
    taste_profile: {
      type: "string" as const,
      description:
        "Optional description of the user's aesthetic, so the judge weighs " +
        "that rather than generic taste."
    }
  },
  required: ["provider", "model", "image", "brief"]
};

export const COMPARE_IMAGES_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: {
      type: "string" as const,
      description: "Provider id of a vision-capable chat model (find_model)."
    },
    model: { type: "string" as const, description: "Model id." },
    images: {
      type: "array" as const,
      items: { type: "string" as const },
      minItems: 2,
      maxItems: MAX_COMPARE_IMAGES,
      description:
        "2-8 candidate images: asset ids, asset:// URIs, URLs, or data URIs."
    },
    brief: {
      type: "string" as const,
      description: "The creative brief the images are judged against."
    },
    taste_profile: {
      type: "string" as const,
      description:
        "Optional description of the user's aesthetic, so the judge weighs " +
        "that rather than generic taste."
    }
  },
  required: ["provider", "model", "images", "brief"]
};

export const SCORE_ADHERENCE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: {
      type: "string" as const,
      description: "Provider id of a vision-capable chat model (find_model)."
    },
    model: { type: "string" as const, description: "Model id." },
    image: {
      type: "string" as const,
      description: "Image to score: asset id, asset:// URI, URL, or data URI."
    },
    brief: {
      type: "string" as const,
      description: "The creative brief the image must adhere to."
    },
    questions: {
      type: "array" as const,
      items: { type: "string" as const },
      description:
        "Optional explicit yes/no checks. When omitted, the brief is " +
        "decomposed into up to 12 atomic checks automatically."
    }
  },
  required: ["provider", "model", "image", "brief"]
};

export const UNDERSTAND_VIDEO_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: {
      type: "string" as const,
      description:
        "Provider id of a chat model that reads video, e.g. gemini (find_model)."
    },
    model: { type: "string" as const, description: "Model id." },
    video: {
      type: "string" as const,
      description: "Video to read: asset id, asset:// URI, URL, or data URI."
    },
    prompt: {
      type: "string" as const,
      description: `What to ask about the video. Default: "${DEFAULT_VIDEO_PROMPT}"`
    },
    max_tokens: {
      type: "integer" as const,
      minimum: 1,
      maximum: MAX_UNDERSTAND_VIDEO_TOKENS,
      description:
        `Answer length cap. Default ${DEFAULT_UNDERSTAND_VIDEO_TOKENS}, ` +
        `max ${MAX_UNDERSTAND_VIDEO_TOKENS}.`
    }
  },
  required: ["provider", "model", "video"]
};

export const understandVideoSpec: CapabilitySpec = {
  name: "understand_video",
  description:
    "Send a video plus an instruction to a multimodal chat model and return " +
    "the model's answer as text. Use it to describe or summarize a clip, " +
    "answer questions about what happens in it, or extract on-screen text. " +
    "A provider that reads video natively (Gemini) gets the whole clip with " +
    "its audio; every other vision model is sent stills sampled from it, " +
    "which carry no audio and no motion between frames. For a single still " +
    "use critique_image instead. The reply carries `truncated`: a reasoning " +
    "model can spend the whole token budget thinking and return a fragment, " +
    "so a `truncated` answer is half an answer — raise max_tokens or read it " +
    "again with a non-reasoning model rather than acting on it.",
  inputSchema: UNDERSTAND_VIDEO_SCHEMA,
  // Unlisted in `TOOL_PERMISSION_CATEGORIES`, so the gate classes it
  // `external` — the same category the vision judges carry.
  category: "external",
  userMessage: () => "Reading a video with a multimodal model"
};

export const generateImageSpec: CapabilitySpec = {
  name: "generate_image",
  description:
    "Generate an image from a text prompt using a provider+model selected via find_model (capability=text_to_image). The result is saved as an asset (asset:// URI returned); pass `output_file` to also write a workspace copy.",
  inputSchema: GENERATE_IMAGE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Generating image with ${String(params["provider"])}:${String(params["model"])}`
};

export const GENERATE_TEXT_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    provider: {
      type: "string" as const,
      description: "Provider id from find_model."
    },
    model: {
      type: "string" as const,
      description:
        "Model id from find_model, or the whole find_model hit / `.ref` object."
    },
    prompt: { type: "string" as const, description: "User prompt." },
    system: {
      type: "string" as const,
      description: "Optional system instruction."
    },
    images: {
      type: "array" as const,
      items: { type: "string" as const },
      description:
        "Optional image references as asset:// URIs, /api/storage/ keys, data URIs, or public URLs."
    },
    max_tokens: {
      type: "number" as const,
      description: "Maximum output tokens. Default 2048, max 16384."
    },
    temperature: { type: "number" as const }
  },
  required: ["provider", "model", "prompt"]
};

export const generateTextSpec: CapabilitySpec = {
  name: "generate_text",
  description:
    "Run one language-model roundtrip, optionally with images, using a provider+model selected via find_model (capability=generate_message). Returns the model's text without creating an asset.",
  inputSchema: GENERATE_TEXT_SCHEMA,
  category: "external",
  userMessage: (params) =>
    `Generating text with ${String(params["provider"])}:${String(params["model"])}`
};

export const editImageSpec: CapabilitySpec = {
  name: "edit_image",
  description:
    "Transform a source image with a text prompt using a provider+model selected via find_model (capability=image_to_image). Source can be an asset URI (asset://...) or a workspace path. Pass `reference_files` to hand the model more images to match — the user's attachment, or an earlier result whose style a new image must keep. Result is saved as an asset.",
  inputSchema: EDIT_IMAGE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Editing image with ${String(params["provider"])}:${String(params["model"])}`
};

export const segmentImageSpec: CapabilitySpec = {
  name: "segment_image",
  description:
    "Find objects in an image and return one mask per object, using a " +
    "provider+model selected via find_model (capability=segment_image). Name " +
    "the object in `prompt`, point at it with `points` or `box`, or pass " +
    "neither to get whatever the model finds. Each mask is saved as an asset " +
    "(white inside the object) and carries its label, confidence and bounding " +
    "box, so a later call can cut the object out or edit only that region.",
  inputSchema: SEGMENT_IMAGE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Segmenting image with ${String(params["provider"])}:${String(params["model"])}`
};

export const generateVideoSpec: CapabilitySpec = {
  name: "generate_video",
  description:
    "Generate a video from a text prompt using a provider+model selected via find_model (capability=text_to_video). Pass find_model's hit or its `.ref` as `model`, or `{provider, model}` strings. Result is saved as an asset (asset:// URI returned).",
  inputSchema: GENERATE_VIDEO_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Generating video with ${String(params["provider"])}:${String(params["model"])}`
};

export const animateImageSpec: CapabilitySpec = {
  name: "animate_image",
  description:
    "Animate a source image into a video using a provider+model selected via find_model (capability=image_to_video). Source can be a workspace path or asset URI; result is saved as an asset. The image becomes the first frame, so the clip stays close to it. Do not use it for the shots of a film, trailer or ad: a still rendered for a shot comes back near-static. Generate those with generate_video_from_references from the reference images (characters, product, location, style frame).",
  inputSchema: ANIMATE_IMAGE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Animating image with ${String(params["provider"])}:${String(params["model"])}`
};

export const videoFromReferencesSpec: CapabilitySpec = {
  name: "generate_video_from_references",
  description:
    "Generate a video conditioned on a set of reference images and/or videos, " +
    "using a provider+model selected via find_model " +
    "(capability=reference_to_video). Reach for this instead of animate_image " +
    "when more than one reference defines the shot — a character sheet plus a " +
    "garment, a product plus a location, a clip whose motion the new shot " +
    "should follow. `prompt` then describes the action and the camera, not the " +
    "subjects. This is the tool for the shots of a film, trailer or ad: pass " +
    "the reference images of the cast, product, location and style, never a " +
    "still rendered for the shot. Result is saved as an asset.",
  inputSchema: VIDEO_FROM_REFERENCES_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Generating video from references with ${String(params["provider"])}:${String(params["model"])}`
};

export const generateSpeechSpec: CapabilitySpec = {
  name: "generate_speech",
  description:
    "Synthesize speech audio from text using a provider+model selected via find_model (capability=text_to_speech). Result is saved as an asset (asset:// URI returned).",
  inputSchema: GENERATE_SPEECH_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Synthesizing speech with ${String(params["provider"])}:${String(params["model"])}`
};

export const generateMusicSpec: CapabilitySpec = {
  name: "generate_music",
  description:
    "Generate music from a text prompt using a provider+model selected via " +
    "find_model (capability=text_to_music). Result is saved as an asset " +
    "(asset:// URI returned). This is the music counterpart of " +
    "generate_speech — reach for it instead of running an audio node, which " +
    "makes you build and validate a graph to make one piece of music.",
  inputSchema: GENERATE_MUSIC_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Generating music with ${String(params["provider"])}:${String(params["model"])}`
};

export const transcribeAudioSpec: CapabilitySpec = {
  name: "transcribe_audio",
  description:
    "Transcribe an audio file to text using a provider+model selected via find_model (capability=automatic_speech_recognition). Source can be a workspace path or asset:// URI.",
  inputSchema: TRANSCRIBE_AUDIO_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Transcribing audio with ${String(params["provider"])}:${String(params["model"])}`
};

export const READ_MEDIA_BYTES_SCHEMA = {
  type: "object",
  properties: {
    uri: {
      type: "string",
      description:
        "The media to read: an asset:// URI (what generate_image returns as asset_uri), a bare asset id, a /api/storage/ key, a package:// URI, a data: URI, or an http(s) URL."
    }
  },
  required: ["uri"]
} as const;

export const readMediaBytesSpec: CapabilitySpec = {
  name: "read_media_bytes",
  description:
    "Read the bytes behind a media reference — the way to get at an image, audio or video you just generated. Returns `content_base64` (revive it with fromBase64), `mime_type` and `size`, so the bytes feed image.* or a sandbox pack directly. Takes an asset:// URI, a bare asset id, a /api/storage/ key, a package:// URI, a data: URI, or an http(s) URL. For a file in the workspace use read_file instead.",
  inputSchema: READ_MEDIA_BYTES_SCHEMA,
  category: "read",
  userMessage: (params) => `Reading ${String(params["uri"])}`
};

export const embedTextSpec: CapabilitySpec = {
  name: "embed_text",
  description:
    "Compute embedding vector(s) for a text or list of texts using a provider+model selected via find_model (capability=generate_embedding).",
  inputSchema: EMBED_TEXT_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Embedding text with ${String(params["provider"])}:${String(params["model"])}`
};

export const critiqueImageSpec: CapabilitySpec = {
  name: "critique_image",
  description:
    "Have a vision model critique a generated image against the brief and " +
    "return directional feedback: concrete defects with locations and fixes, " +
    "plus a pass/revise verdict. Use the fixes to revise the prompt and " +
    "regenerate; if the critique names no specific defect, prefer generating " +
    "fresh variations over further iteration.",
  inputSchema: CRITIQUE_IMAGE_SCHEMA,
  // Unlisted in `TOOL_PERMISSION_CATEGORIES`, so the gate classes it
  // `external` today. Carried over unchanged: a reclassification belongs in
  // its own diff, not in a port.
  category: "external",
  userMessage: () => "Critiquing image against the brief"
};

export const compareImagesSpec: CapabilitySpec = {
  name: "compare_images",
  description:
    "Pick the image that best fulfills a brief from 2-8 candidates using a " +
    "vision model as a pairwise judge. Runs a knockout tournament; every " +
    "match is judged twice with the presentation order swapped (VLM verdicts " +
    "are order-sensitive) and a tiebreak call settles disagreements. Returns " +
    "the winner plus every match verdict. All candidates remain available — " +
    "treat the ranking as triage, not deletion.",
  inputSchema: COMPARE_IMAGES_SCHEMA,
  category: "external",
  userMessage: (params) => {
    const n = Array.isArray(params["images"]) ? params["images"].length : 0;
    return n ? `Comparing ${n} images against the brief` : "Comparing images";
  }
};

export const scoreImageAdherenceSpec: CapabilitySpec = {
  name: "score_image_adherence",
  description:
    "Score how faithfully an image matches a brief by decomposing the brief " +
    "into binary yes/no checks and answering each one with a vision model. " +
    "Returns the per-check answers and the fraction that passed — an " +
    "explainable adherence score, not an opaque rating. Pass `questions` to " +
    "skip decomposition and check exactly those.",
  inputSchema: SCORE_ADHERENCE_SCHEMA,
  category: "external",
  userMessage: () => "Scoring image adherence to the brief"
};

/** Where a file reaches `media_edit` and `media_probe` from, said once for both. */
const MEDIA_FILE_DESCRIPTION =
  "A workspace-relative path, or an `asset://` URI or `/api/storage/` key, " +
  "which is copied into the workspace first. Any other URL is refused — " +
  "nothing here fetches the network.";

const STAGE_INPUTS_DESCRIPTION =
  "Files to copy into the workspace before the edit, as " +
  '{"<workspace-relative name>": "<asset:// URI, /api/storage/ key, ' +
  'or data: URI>"}, to name them in the edit afterwards. At most 8 files, ' +
  "100 MiB each and 256 MiB total. Local asset:// inputs use the configured " +
  "local upload limit (2 GiB by default), also bounding the total.";

export const MEDIA_EDIT_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    operation: {
      type: "string" as const,
      enum: [
        "trim",
        "concat",
        "extract_audio",
        "extract_frames",
        "scale",
        "crop",
        "rotate",
        "convert",
        "add_audio",
        "mix_audio",
        "fade",
        "normalize",
        "overlay"
      ],
      description:
        "trim: input, start/end seconds. concat: sources (2+ videos), joined at " +
        "the first one's size and rate. extract_audio: input to an audio file. " +
        "extract_frames: input, `times` in seconds or `fps` + `max_frames`, " +
        "into the output_file folder. scale: input, width and/or height " +
        "(`fit` when both). crop: input, x, y, width, height. rotate: input, " +
        "degrees 90/180/270. convert: input to the container and codecs the " +
        "output_file extension names. add_audio: input video plus `audio`; " +
        "`mode` replace (default) or mix, `volume` for the added track; the " +
        "result is as long as the picture. mix_audio: sources (2+ audio " +
        "files), optional per-source `volumes`. fade: input, fade_in and/or " +
        "fade_out seconds, picture and sound. normalize: input, loudness to " +
        "-16 LUFS. overlay: input video plus `overlay` (image or video) at " +
        "x/y, optional width/height for the overlay and start/end window."
    },
    input: { type: "string" as const, description: `The file to edit. ${MEDIA_FILE_DESCRIPTION}` },
    sources: {
      type: "array" as const,
      items: { type: "string" as const },
      description: `Files for concat and mix_audio, in order. Each is ${MEDIA_FILE_DESCRIPTION.toLowerCase()}`
    },
    audio: { type: "string" as const, description: `The soundtrack for add_audio. ${MEDIA_FILE_DESCRIPTION}` },
    overlay: { type: "string" as const, description: `The picture for overlay. ${MEDIA_FILE_DESCRIPTION}` },
    output_file: {
      type: "string" as const,
      description:
        "Workspace-relative output path; its extension picks the container " +
        "(.mp4 .m4v .mov .mkv .webm for video, .wav .mp3 .m4a .aac .ogg .flac " +
        "for audio). For extract_frames, the folder the frames go in. Saved " +
        "as an asset when the edit succeeds."
    },
    start: { type: "number" as const, description: "Seconds: trim start, overlay window start, extract_frames start." },
    end: { type: "number" as const, description: "Seconds: trim end, overlay window end." },
    width: { type: "integer" as const, description: "Pixels: scale or crop width, overlay width, concat frame width." },
    height: { type: "integer" as const, description: "Pixels: scale or crop height, overlay height, concat frame height." },
    x: { type: "integer" as const, description: "Pixels from the left: crop or overlay position." },
    y: { type: "integer" as const, description: "Pixels from the top: crop or overlay position." },
    degrees: { type: "integer" as const, enum: [90, 180, 270], description: "Clockwise rotation." },
    fit: {
      type: "string" as const,
      enum: ["fill", "contain", "cover"],
      description: "How scale treats a new aspect ratio: stretch (fill, the default), letterbox, or crop."
    },
    times: {
      type: "array" as const,
      items: { type: "number" as const },
      description: "extract_frames: the seconds to take a frame at (up to 100)."
    },
    fps: { type: "number" as const, description: "extract_frames: frames per second to take; concat: output rate." },
    max_frames: { type: "integer" as const, description: "extract_frames with fps: most frames to write (default 10, max 100)." },
    image_format: { type: "string" as const, enum: ["png", "jpeg"], description: "extract_frames image type. Default png." },
    fade_in: { type: "number" as const, description: "fade: seconds of fade from black and silence." },
    fade_out: { type: "number" as const, description: "fade: seconds of fade to black and silence." },
    mode: { type: "string" as const, enum: ["replace", "mix"], description: "add_audio: replace the sound (default) or mix under it." },
    volume: { type: "number" as const, description: "add_audio: gain for the added track, 0-10. Default 1." },
    volumes: {
      type: "array" as const,
      items: { type: "number" as const },
      description: "mix_audio: one gain per source, 0-10. Default 1 each."
    },
    inputs: {
      type: "object" as const,
      description: STAGE_INPUTS_DESCRIPTION,
      additionalProperties: { type: "string" as const }
    }
  },
  required: ["operation", "output_file"]
};

export const mediaEditSpec: CapabilitySpec = {
  name: "media_edit",
  description:
    "Edit audio and video files in the workspace with one typed operation: " +
    "trim, concat, extract_audio, extract_frames, scale, crop, rotate, " +
    "convert, add_audio, mix_audio, fade, normalize or overlay. Runs in " +
    "process; no ffmpeg install is needed and no command line is taken. " +
    "Inputs and outputs stay inside the workspace, and an asset:// URI " +
    "names an input directly. Speed changes and burned-in subtitles are not " +
    "offered yet. Probe with media_probe first to plan a cut.",
  inputSchema: MEDIA_EDIT_SCHEMA,
  category: "write",
  userMessage: (params) => {
    const op = isString(params["operation"]) ? params["operation"] : "edit";
    const out = isString(params["output_file"]) ? params["output_file"] : "";
    return out ? `Media ${op} → ${out}` : `Media ${op}`;
  }
};

export const MEDIA_PROBE_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    path: { type: "string" as const, description: `Media to inspect. ${MEDIA_FILE_DESCRIPTION}` },
    inputs: {
      type: "object" as const,
      description: STAGE_INPUTS_DESCRIPTION,
      additionalProperties: { type: "string" as const }
    }
  },
  required: ["path"]
};

export const mediaProbeSpec: CapabilitySpec = {
  name: "media_probe",
  description:
    "Read a media file's container and streams: duration_seconds, " +
    "has_video, has_audio, width, height, fps, rotation, alpha, codecs, " +
    "sample_rate and channels, all as numbers and booleans. Takes a " +
    "workspace path or an asset:// URI. Use it before media_edit to decide " +
    "what to cut.",
  inputSchema: MEDIA_PROBE_SCHEMA,
  // An asset:// path is copied into the workspace before it is read.
  category: "write",
  userMessage: (params) => {
    const target = isString(params["path"]) ? params["path"] : "a file";
    return `Inspecting ${target}`;
  }
};

export const YT_DLP_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    url: {
      type: "string" as const,
      description: "http(s) URL of the video to download."
    },
    output_file: {
      type: "string" as const,
      description:
        "Workspace-relative output path or yt-dlp template. " +
        "Default: downloads/yt-dlp/%(id)s.%(ext)s."
    },
    format: {
      type: "string" as const,
      description:
        "Optional yt-dlp format selector (the -f value). Default bv*+ba/b. " +
        "Each side of a top-level + downloads on its own and the two are " +
        "muxed without re-encoding; a + inside parentheses is refused."
    },
    timeout_seconds: {
      type: "number" as const,
      description: "Wall-clock timeout. Default 300, max 900."
    }
  },
  required: ["url"]
};

export const ytDlpSpec: CapabilitySpec = {
  name: "yt_dlp",
  description:
    "Download a video with yt-dlp into the workspace. Requires a public " +
    "http(s) URL — internal and loopback addresses are refused — and writes " +
    "only inside the workspace, up to 2 GiB per format. Install yt-dlp if " +
    "the binary is missing; no ffmpeg is needed. Returns the output path and " +
    "an asset handle when possible.",
  inputSchema: YT_DLP_SCHEMA,
  category: "external",
  userMessage: (params) => {
    const url = isString(params["url"]) ? params["url"] : "a URL";
    const msg = `Downloading video from ${url}`;
    return msg.length > 160 ? "Downloading a video" : msg;
  }
};

/** The media tools one `generate_batch` request may name. */
export const BATCH_GENERATION_TOOLS = [
  "generate_image",
  "edit_image",
  "generate_video",
  "animate_image",
  "generate_video_from_references",
  "generate_speech",
  "generate_music"
] as const;

/** The most requests one `generate_batch` call accepts. */
export const MAX_BATCH_REQUESTS = 32;

export const GENERATE_BATCH_SCHEMA: JsonSchema = {
  type: "object" as const,
  properties: {
    requests: {
      type: "array" as const,
      maxItems: MAX_BATCH_REQUESTS,
      description:
        "The generations to run. Each names a media tool and passes that tool's own arguments.",
      items: {
        type: "object" as const,
        properties: {
          tool: {
            type: "string" as const,
            enum: [...BATCH_GENERATION_TOOLS],
            description: "The media tool this request runs."
          },
          label: {
            type: "string" as const,
            description: "A short name the user reads, such as \"Shot 3 still\"."
          },
          args: {
            type: "object" as const,
            description:
              "The arguments of `tool`, exactly as a direct call takes them, including provider and model."
          }
        },
        required: ["tool", "args"]
      }
    },
    concurrency: {
      type: "number" as const,
      description: "How many requests run at once. Default 3, max 8."
    }
  },
  required: ["requests"]
};

export const generateBatchSpec: CapabilitySpec = {
  name: "generate_batch",
  description:
    "Run a list of media generations in one call: images, edits, videos, animations, videos from references, speech or music. The user sees one progress bar with a time estimate, which unfolds into each request. Use it instead of many separate generation calls when the requests do not depend on each other. Returns every request's asset URI or error, in request order. A failed request does not stop the others.",
  inputSchema: GENERATE_BATCH_SCHEMA,
  // The progress message names the call's own id, so a client puts the bar on this call's row.
  needsToolCallId: true,
  category: "write",
  userMessage: (params) => {
    const count = Array.isArray(params["requests"]) ? params["requests"].length : 0;
    return count === 1 ? "Generating 1 request" : `Generating ${count} requests`;
  }
};

/** Every spec this module declares, in declaration order. */
export const mediaSpecs: readonly CapabilitySpec[] = [
  generateTextSpec,
  generateImageSpec,
  editImageSpec,
  segmentImageSpec,
  generateVideoSpec,
  animateImageSpec,
  videoFromReferencesSpec,
  generateSpeechSpec,
  generateMusicSpec,
  generateBatchSpec,
  transcribeAudioSpec,
  embedTextSpec,
  readMediaBytesSpec,
  critiqueImageSpec,
  compareImagesSpec,
  scoreImageAdherenceSpec,
  understandVideoSpec,
  mediaEditSpec,
  mediaProbeSpec,
  ytDlpSpec
];
