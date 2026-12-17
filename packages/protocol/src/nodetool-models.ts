/**
 * The curated catalog behind the `nodetool` provider — NodeTool's own managed
 * models. Each entry names the delegate that actually serves it; the provider
 * runs the delegate on platform-owned keys and the spend is metered against
 * the user's credit balance. BYOK providers are untouched by any of this.
 *
 * The catalog is also the Studio beginner shell's model menu: the shell shows
 * a plain dropdown of the entries of one kind instead of the full provider
 * browser, so `name` and `blurb` are user-facing copy and the order here is
 * the order a beginner sees (cheapest/fastest first, default first).
 *
 * Pure data on purpose: the runtime provider routes with it, model-pricing
 * translates ids through it, and the web curated-model config points at it.
 */

export interface NodetoolVoiceDef {
  /** Voice id the delegate endpoint accepts. */
  id: string;
  /** User-facing voice name. */
  name: string;
}

export interface NodetoolModelDef {
  /** Public model id under the `nodetool` provider, e.g. "nodetool/flux-schnell". */
  id: string;
  name: string;
  kind: NodetoolModelKind;
  /** One line of user-facing copy for the Studio dropdown. */
  blurb?: string;
  /** Image/video task hints for the pickers. */
  tasks?: string[];
  delegate: {
    provider: string;
    model: string;
  };
  /**
   * Delegate serving image-to-image, when the endpoint behind {@link delegate}
   * only takes text. FAL splits most image families into a generate and an
   * edit endpoint; a curated still model claims `image_to_image` only when
   * this is set.
   */
  editDelegate?: {
    provider: string;
    model: string;
  };
  /**
   * Delegate serving text-to-video, when the endpoint behind {@link delegate}
   * animates an existing frame. Same split as {@link editDelegate}: a curated
   * clip model claims `text_to_video` only when this is set.
   */
  textDelegate?: {
    provider: string;
    model: string;
  };
  /** Selectable voices, for `tts` entries. */
  voices?: readonly NodetoolVoiceDef[];
}

export type NodetoolModelKind = "language" | "image" | "video" | "tts";

export const NODETOOL_PROVIDER_ID = "nodetool";

export const NODETOOL_MODELS: readonly NodetoolModelDef[] = [
  {
    id: "nodetool/director",
    name: "NodeTool Director",
    kind: "language",
    blurb: "Writes and directs. Not user-selectable.",
    delegate: { provider: "gemini", model: "gemini-4-neon-preview" }
  },
  {
    id: "nodetool/free",
    name: "NodeTool Free",
    kind: "language",
    blurb: "Free text models, chosen by OpenRouter. Uses no credits.",
    delegate: { provider: "openrouter", model: "openrouter/free" }
  },
  {
    id: "nodetool/nano-banana-lite",
    name: "Nano Banana Lite",
    kind: "image",
    blurb: "Fastest Nano Banana stills, good for quick exploration.",
    tasks: ["text_to_image", "image_to_image", "image_edit"],
    delegate: { provider: "gemini", model: "gemini-3.1-flash-lite-image" },
    editDelegate: { provider: "gemini", model: "gemini-3.1-flash-lite-image" }
  },
  {
    id: "nodetool/nano-banana",
    name: "Nano Banana",
    kind: "image",
    blurb: "Balanced stills, and it can work from your reference images.",
    tasks: ["text_to_image", "image_to_image", "image_edit"],
    delegate: { provider: "gemini", model: "gemini-3.1-flash-image" },
    editDelegate: { provider: "gemini", model: "gemini-3.1-flash-image" }
  },
  {
    id: "nodetool/nano-banana-pro",
    name: "Nano Banana Pro",
    kind: "image",
    blurb: "Highest-detail Nano Banana stills with reference support.",
    tasks: ["text_to_image", "image_to_image", "image_edit"],
    delegate: { provider: "gemini", model: "gemini-3-pro-image" },
    editDelegate: { provider: "gemini", model: "gemini-3-pro-image" }
  },
  {
    id: "nodetool/seedream-flash",
    name: "Seedream 5.0 Flash",
    kind: "image",
    blurb: "Fast Seedream 5.0 stills for quick iteration.",
    tasks: ["text_to_image", "image_to_image", "image_edit"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/seedream-5-0-flash-260915"
    },
    editDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/seedream-5-0-flash-260915"
    }
  },
  {
    id: "nodetool/seedream",
    name: "Seedream 4.5",
    kind: "image",
    blurb: "Detailed stills with strong lighting and composition.",
    tasks: ["text_to_image", "image_to_image", "image_edit"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/seedream-4-5-251128"
    },
    editDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/seedream-4-5-251128"
    }
  },
  {
    id: "nodetool/seedream-pro",
    name: "Seedream 5.0 Pro",
    kind: "image",
    blurb: "Flagship Seedream stills with maximum detail.",
    tasks: ["text_to_image", "image_to_image", "image_edit"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/seedream-5-0-pro-260628"
    },
    editDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/seedream-5-0-pro-260628"
    }
  },
  {
    id: "nodetool/seedance-mini",
    name: "Seedance 2.0 Preview",
    kind: "video",
    blurb: "Fastest Seedance preview clips for quick blocking.",
    tasks: ["image_to_video", "text_to_video", "reference_to_video"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-0-mini"
    },
    textDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-0-mini"
    }
  },
  {
    id: "nodetool/seedance-fast",
    name: "Seedance 2.0 Fast",
    kind: "video",
    blurb: "Faster clips, good for blocking out a cut.",
    tasks: ["image_to_video", "text_to_video", "reference_to_video"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-0-fast-260128"
    },
    textDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-0-fast-260128"
    }
  },
  {
    id: "nodetool/seedance-2",
    name: "Seedance 2.0",
    kind: "video",
    blurb: "High-quality Seedance 2.0 motion with reference support.",
    tasks: ["image_to_video", "text_to_video", "reference_to_video"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-0-260128"
    },
    textDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-0-260128"
    }
  },
  {
    id: "nodetool/seedance",
    name: "Seedance 2.5",
    kind: "video",
    blurb: "Flagship motion and reference fidelity.",
    tasks: ["image_to_video", "text_to_video", "reference_to_video"],
    delegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-5-260628"
    },
    textDelegate: {
      provider: "comfy_cloud",
      model: "byteplus/dreamina-seedance-2-5-260628"
    }
  },
  {
    id: "nodetool/kokoro",
    name: "NodeTool Voice",
    kind: "tts",
    blurb: "Eight voices for reading a script aloud.",
    tasks: ["text_to_speech"],
    delegate: { provider: "gemini", model: "gemini-2.5-flash-preview-tts" },
    voices: [
      { id: "af_heart", name: "Ada — warm, female" },
      { id: "af_nova", name: "Nova — bright, female" },
      { id: "af_sky", name: "Sky — soft, female" },
      { id: "am_michael", name: "Michael — warm, male" },
      { id: "am_echo", name: "Echo — even, male" },
      { id: "am_fenrir", name: "Fenrir — deep, male" },
      { id: "af_bella", name: "Bella — rich, female" },
      { id: "am_puck", name: "Puck — playful, male" }
    ]
  }
] as const;

export const nodetoolModelById = (id: string): NodetoolModelDef | null =>
  NODETOOL_MODELS.find((m) => m.id === id) ?? null;

/** The curated entries of one kind, in menu order. */
export const nodetoolModelsOfKind = (
  kind: NodetoolModelKind
): NodetoolModelDef[] => NODETOOL_MODELS.filter((m) => m.kind === kind);

/**
 * The delegate behind a nodetool model id, or null for an unknown id. Pass
 * `"image_to_image"` or `"text_to_video"` to get the endpoint the entry names
 * for that task, when it names one.
 */
export const resolveNodetoolDelegate = (
  id: string,
  task?: string
): { provider: string; model: string } | null => {
  const def = nodetoolModelById(id);
  if (!def) return null;
  if (task === "image_to_image" && def.editDelegate) return def.editDelegate;
  if (task === "text_to_video" && def.textDelegate) return def.textDelegate;
  return def.delegate;
};
