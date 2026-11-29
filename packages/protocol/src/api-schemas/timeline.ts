import { z } from "zod";
import { editingInstanceId } from "./sync.js";
import { BLEND_MODE_TUPLE } from "../blend-modes.js";
import {
  creativeContext,
  productionTakeMetadata,
  productionRequirement
} from "../production-authoring.js";
import { captionWord } from "../caption-word.js";
export { captionWord, type CaptionWord } from "../caption-word.js";

const blendModeEnum = z.enum(BLEND_MODE_TUPLE);

/**
 * Curves a clip fade ramps along. The gain functions live in
 * `@nodetool-ai/timeline` (`audioFade.ts`), which cannot be imported here
 * without a cycle; `clipFadeShape.protocol.test.ts` there fails if the two
 * lists drift apart.
 */
export const CLIP_FADE_SHAPE_TUPLE = [
  "linear",
  "sCurve",
  "plus3dB",
  "minus3dB"
] as const;

export const clipFadeShapeEnum = z.enum(CLIP_FADE_SHAPE_TUPLE);

// ── Shared sub-schemas ───────────────────────────────────────────────────────

/** Key tonics the music model accepts (MUSIC-MODE.md MF6). */
export const MUSIC_KEY_TONICS = [
  "C", "C#", "Db", "D", "D#", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab",
  "A", "A#", "Bb", "B"
] as const;

/** A project key. Stored on the tempo object (MUSIC-MODE.md MD2). */
export const musicKey = z.object({
  tonic: z.enum(MUSIC_KEY_TONICS),
  mode: z.enum(["major", "minor"])
});
export type MusicKey = z.infer<typeof musicKey>;

/**
 * Document-level constant tempo. Milliseconds stay the stored master clock —
 * ticks are read against `bpm` — so changing the tempo rescales every midi
 * clip's timing around `offsetMs` and leaves every other clip where it is.
 */
export const timelineTempo = z.object({
  bpm: z.number().positive(),
  /** Where beat one sits on the timeline, in ms. */
  offsetMs: z.number().min(0),
  timeSignature: z.object({
    beatsPerBar: z.number().int().positive(),
    beatUnit: z.number().int().positive()
  }),
  /** Project key for music generation. Absent lets the model pick one. */
  key: musicKey.optional()
});
export type TimelineTempo = z.infer<typeof timelineTempo>;

/** The twelve ACE-Step track names a music track can carry (MUSIC-MODE.md MD4). */
export const MUSIC_ROLES = [
  "vocals", "backing_vocals", "drums", "bass", "guitar", "keyboard",
  "percussion", "strings", "synth", "fx", "brass", "woodwinds"
] as const;
export const musicRole = z.enum(MUSIC_ROLES);
export type MusicRole = z.infer<typeof musicRole>;

/** The three music generation tasks of the first release. */
export const MUSIC_TASKS = ["text2music", "repaint", "lego"] as const;
export const musicTask = z.enum(MUSIC_TASKS);
export type MusicTask = z.infer<typeof musicTask>;

/** Most prompts one sequence keeps in its music prompt history (MD3). */
export const MAX_MUSIC_PROMPT_HISTORY = 50;

/** Marks a music project and holds its prompt history (MUSIC-MODE.md MD3). */
export const timelineMusic = z.object({
  /** Crossfade length in ms for touching audio clips on one track (CE7). Default 10, 0 turns it off. */
  autoCrossfadeMs: z.number().min(0).max(1000).optional(),
  promptHistory: z.array(z.string()).max(MAX_MUSIC_PROMPT_HISTORY).optional()
});
export type TimelineMusic = z.infer<typeof timelineMusic>;

const frameIndex = z.number().int().min(0);

/**
 * The generation record of one music take (MUSIC-MODE.md MD5, TK-3). Every
 * frame value counts 48 kHz frames. `ClipVersion` already holds the provider,
 * DiT model, caption, request id and duration.
 */
export const musicGenerationRecord = z.object({
  task: musicTask,
  /** Backend and pinned commit, e.g. "acestep.cpp@07abf07". */
  backend: z.string(),
  lmModel: z.string().optional(),
  steps: z.number().int().min(0),
  /** Only for a backend that takes an instruction string. */
  instruction: z.string().optional(),
  trackRole: musicRole.optional(),
  bpm: z.number().positive(),
  key: musicKey.optional(),
  beatsPerBar: z.number().int().positive(),
  beatUnit: z.number().int().positive(),
  seed: z.number().int(),
  /** Language model output. A replay with these codes skips the language model. */
  audioCodes: z.string().optional(),
  candidateIndex: z.number().int().min(0),
  segmentIndex: z.number().int().min(0),
  /** Timeline position at 48 kHz. */
  targetStartFrame: frameIndex,
  targetEndFrame: frameIndex,
  contextAssetId: z.string().optional(),
  /** Timeline position at 48 kHz. */
  contextStartFrame: frameIndex.optional(),
  contextEndFrame: frameIndex.optional(),
  /** Length asked of the model. */
  requestFrames: z.number().int().positive(),
  splice: z
    .object({
      parentAssetId: z.string(),
      /** In the parent asset. */
      startFrame: frameIndex,
      endFrame: frameIndex,
      crossfadeFrames: z.number().int().min(0),
      /** Set when the parent was not 48 kHz stereo and was resampled once. */
      parentResampled: z.boolean().optional()
    })
    .optional(),
  alignment: z
    .object({
      offsetFrames: z.number().int(),
      corrected: z.boolean(),
      confidence: z.number().min(0),
      /** Measured tempo divided by project tempo. */
      tempoRatio: z.number().positive(),
      lastBeatErrorMs: z.number().min(0),
      drifting: z.boolean().optional()
    })
    .optional(),
  gainDb: z.number().optional()
});
export type MusicGenerationRecord = z.infer<typeof musicGenerationRecord>;


export const clipVersion = z.object({
  id: z.string(),
  createdAt: z.string(),
  jobId: z.string(),
  assetId: z.string(),
  workflowUpdatedAt: z.string(),
  dependencyHash: z.string(),
  paramOverridesSnapshot: z.record(z.string(), z.unknown()),
  costCredits: z.number().optional(),
  durationMs: z.number().optional(),
  status: z.enum(["success", "failed", "cancelled"]),
  favorite: z.boolean().optional(),
  /** Take metadata (P0 AI Video, PRD § 8.10). Without these fields Zod
   * strips them on every PATCH, breaking take labels/provenance round-trips. */
  label: z.string().optional(),
  source: z
    .enum([
      "imported",
      "generated",
      "extended",
      "inpainted",
      "object_replace",
      "video_to_video"
    ])
    .optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  prompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  parentTakeId: z.string().optional(),
  /** Stable production candidate identity captured before dispatch. */
  ...productionTakeMetadata.shape,
  /** Immutable direct-generation inputs for recipe-based New take replay. */
  generationRecipe: z
    .object({
      schemaVersion: z.literal(1),
      task: z.literal("text_to_video"),
      prompt: z.string().trim().min(1),
      provider: z.string().trim().min(1),
      model: z.string().trim().min(1),
      durationMs: z.number().finite().positive(),
      negativePrompt: z.string().trim().min(1).optional(),
      aspectRatio: z.string().trim().min(1).optional(),
      resolution: z.string().trim().min(1).optional(),
      width: z.number().finite().positive().optional(),
      height: z.number().finite().positive().optional(),
      strength: z.number().finite().optional(),
      numInferenceSteps: z.number().int().positive().optional(),
      seed: z.number().int().optional(),
      referenceAssetIds: z.array(z.string().trim().min(1)).optional()
    })
    .optional(),
  /** Immutable Script context for a Change line delivery candidate. */
  lineDelivery: z
    .object({
      action: z.literal("change_line_delivery"),
      modelTask: z.literal("text_to_speech"),
      requestId: z.string(),
      sourceContext: z.object({
        scriptId: z.string().trim().min(1),
        lineId: z.string().trim().min(1),
        speakerId: z.string().trim().min(1).optional(),
        text: z.string().trim().min(1),
        voice: z.object({
          provider: z.string().trim().min(1),
          model: z.string().trim().min(1),
          voice: z.string().trim().min(1)
        }),
        direction: z.string().trim().min(1).optional(),
        language: z.string().trim().min(1).optional(),
        pace: z.enum(["slow", "normal", "fast"]).optional(),
        targetDurationMs: z.number().finite().positive().optional()
      }),
      instructions: z.string().trim().min(1).optional(),
      speed: z.number().finite().min(0.25).max(4).optional()
    })
    .optional(),
  sourceMapping: z
    .object({
      inPointMs: z.number().optional(),
      outPointMs: z.number().optional(),
      speedMultiplier: z.number().optional(),
      speedBaked: z.boolean().optional()
    })
    .optional(),
  mediaEdit: z
    .object({
      action: z.literal("video_edit"),
      modelTask: z.literal("video_to_video"),
      referenceAssetIds: z.array(z.string().trim().min(1)).optional(),
      entityIds: z.array(z.string().trim().min(1)).optional(),
      requestId: z.string(),
      instruction: z.string(),
      provider: z.string(),
      model: z.string(),
      sourceContext: z.object({
        sequenceId: z.string(),
        clipId: z.string(),
        sourceAssetId: z.string(),
        sourceTakeId: z.string().optional(),
        sourceStartMs: z.number(),
        sourceEndMs: z.number(),
        timelineStartMs: z.number(),
        timelineDurationMs: z.number(),
        speedMultiplier: z.number()
      }),
      strength: z.number().optional(),
      resolution: z.string().optional()
    })
    .optional(),
  /** Generation record of a music take. */
  musicGeneration: musicGenerationRecord.optional()
});
export type ClipVersion = z.infer<typeof clipVersion>;

export const timelineMarker = z.object({
  id: z.string(),
  timeMs: z.number(),
  label: z.string(),
  color: z.string().optional(),
  note: z.string().optional(),
  /** Length of a range marker. Absent or 0 is a point marker. */
  durationMs: z.number().min(0).optional(),
  /** Who placed the marker, as free text. */
  author: z.string().optional()
});
export type TimelineMarker = z.infer<typeof timelineMarker>;

// ── Captions ─────────────────────────────────────────────────────────────────

/**
 * Authored look of a caption layer. Every field is optional: an absent one
 * keeps the drawing default, so a caption written before styling existed
 * renders exactly as it did.
 */
export const captionStyle = z.object({
  fontFamily: z.string().optional(),
  fontSizeFrac: z.number().optional(),
  color: z.string().optional(),
  activeColor: z.string().optional(),
  outline: z.object({ color: z.string(), widthPx: z.number() }).optional(),
  bottomMarginFrac: z.number().optional(),
  background: z
    .object({
      color: z.string(),
      paddingPx: z.number(),
      radiusPx: z.number().optional()
    })
    .optional()
});
export type CaptionStyle = z.infer<typeof captionStyle>;

/**
 * Word-level caption data carried by a caption clip. Sourced from the
 * transcription of the beat's voiceover. A single fixed render style is used
 * for the MVP, so no style fields are persisted yet.
 */
export const clipCaption = z.object({
  words: z.array(captionWord),
  /** Caption look. Without this field Zod strips it on every PATCH, so a
   * restyled caption reverts to the built-in look on the next save. */
  style: captionStyle.optional()
});
export type ClipCaption = z.infer<typeof clipCaption>;

// ── Transcript (Studio) ────────────────────────────────────────────────────

/**
 * One line of the Studio transcript. Each line owns the clips generated from
 * it (`clipIds` — typically a voiceover audio clip and a caption clip).
 * `beatStartMs` is the line's position on the timeline, recomputed whenever
 * beats are added, removed, reordered, or re-flowed.
 */
export const transcriptLine = z.object({
  id: z.string(),
  text: z.string(),
  beatStartMs: z.number(),
  clipIds: z.array(z.string())
});
export type TranscriptLine = z.infer<typeof transcriptLine>;

// ── Track DSP effects ────────────────────────────────────────────────────────

export const trackGainEffect = z.object({
  id: z.string(),
  type: z.literal("gain"),
  enabled: z.boolean(),
  gainDb: z.number()
});

export const trackEq3Effect = z.object({
  id: z.string(),
  type: z.literal("eq3"),
  enabled: z.boolean(),
  lowFreq: z.number(),
  lowGainDb: z.number(),
  midFreq: z.number(),
  midQ: z.number(),
  midGainDb: z.number(),
  highFreq: z.number(),
  highGainDb: z.number()
});

export const trackFilterEffect = z.object({
  id: z.string(),
  type: z.literal("filter"),
  enabled: z.boolean(),
  mode: z.enum(["lowpass", "highpass", "bandpass"]),
  frequency: z.number(),
  q: z.number()
});

export const trackCompressorEffect = z.object({
  id: z.string(),
  type: z.literal("compressor"),
  enabled: z.boolean(),
  thresholdDb: z.number(),
  ratio: z.number(),
  attackMs: z.number(),
  releaseMs: z.number(),
  kneeDb: z.number()
});

/** `TrackFableEffect` in `@nodetool-ai/timeline`: one FableSynth FX stage. */
export const trackFableEffect = z.object({
  id: z.string(),
  type: z.literal("fable"),
  enabled: z.boolean(),
  kind: z.enum(["eq", "ott", "comp", "drive", "lab", "chorus", "echo", "reverb", "limiter"]),
  params: z.record(z.string(), z.number())
});

// ── Track video effects ──────────────────────────────────────────────────────

export const trackColorCorrectionEffect = z.object({
  exposure: z.number().min(-5).max(5).optional(),
  rolloff: z.number().min(0).max(1).optional(),
  whites: z.number().min(-2).max(2).optional(),
  id: z.string(),
  type: z.literal("colorCorrection"),
  enabled: z.boolean(),
  brightness: z.number(),
  contrast: z.number(),
  saturation: z.number(),
  hue: z.number(),
  temperature: z.number(),
  tint: z.number(),
  shadows: z.number(),
  highlights: z.number()
});

export const trackVideoBlurEffect = z.object({
  id: z.string(),
  type: z.literal("videoBlur"),
  enabled: z.boolean(),
  radius: z.number()
});

export const trackSharpenEffect = z.object({
  id: z.string(),
  type: z.literal("sharpen"),
  enabled: z.boolean(),
  amount: z.number(),
  threshold: z.number()
});

export const trackVignetteEffect = z.object({
  id: z.string(),
  type: z.literal("vignette"),
  enabled: z.boolean(),
  intensity: z.number(),
  radius: z.number(),
  softness: z.number(),
  centerX: z.number().min(0).max(1).optional(),
  centerY: z.number().min(0).max(1).optional(),
  roundness: z.number().min(-1).max(1).optional()
});

export const trackChromaKeyEffect = z.object({
  id: z.string(),
  type: z.literal("chromaKey"),
  enabled: z.boolean(),
  keyColor: z.string(),
  tolerance: z.number(),
  softness: z.number(),
  spill: z.number()
});

/** Plug-in format reported by the host scan (`vst3` on all platforms, `au` on macOS). */
export const vstPluginFormat = z.enum(["vst3", "au"]);
export type VstPluginFormat = z.infer<typeof vstPluginFormat>;

/** `VstPluginRef` in `@nodetool-ai/timeline`: the VST3/AU plug-in a track or insert loads. */
export const vstPluginRef = z.object({
  uid: z.string().min(1).max(512),
  name: z.string().max(256),
  vendor: z.string().max(256),
  path: z.string().min(1).max(4096),
  format: vstPluginFormat.optional()
});

/** Base64 plug-in state above this is refused, so one track cannot bloat the document. */
export const VST_STATE_MAX_CHARS = 8_000_000;

/** `TrackVstEffect` in `@nodetool-ai/timeline`: a third-party VST3/AU insert effect. */
export const trackVstEffect = z.object({
  id: z.string(),
  type: z.literal("vst"),
  enabled: z.boolean(),
  plugin: vstPluginRef.nullable(),
  state: z.string().max(VST_STATE_MAX_CHARS).nullable(),
  wet: z.number().min(0).max(1)
});

export const trackEffect = z.discriminatedUnion("type", [
  trackGainEffect,
  trackEq3Effect,
  trackFilterEffect,
  trackCompressorEffect,
  trackFableEffect,
  trackVstEffect,
  trackColorCorrectionEffect,
  trackVideoBlurEffect,
  trackSharpenEffect,
  trackVignetteEffect,
  trackChromaKeyEffect
]);
export type TrackEffect = z.infer<typeof trackEffect>;

/** `ClipEchoEffect` in `@nodetool-ai/timeline`. */
export const clipEchoEffect = z.object({
  id: z.string(),
  type: z.literal("echo"),
  enabled: z.boolean(),
  delayMs: z.number().min(1).max(5000),
  feedback: z.number().min(0).max(0.95),
  mix: z.number().min(0).max(1)
});

/** `ClipReverbEffect` in `@nodetool-ai/timeline`. */
export const clipReverbEffect = z.object({
  id: z.string(),
  type: z.literal("reverb"),
  enabled: z.boolean(),
  decaySec: z.number().min(0.05).max(20),
  mix: z.number().min(0).max(1)
});

/** `ClipDistortionEffect` in `@nodetool-ai/timeline`. */
export const clipDistortionEffect = z.object({
  id: z.string(),
  type: z.literal("distortion"),
  enabled: z.boolean(),
  driveDb: z.number().min(0).max(60),
  outputDb: z.number().min(-60).max(24)
});

/**
 * One real-time audio effect on a clip: the audio track DSP types plus echo,
 * reverb and distortion. See `ClipAudioEffect` in `@nodetool-ai/timeline`.
 */
export const clipAudioEffect = z.discriminatedUnion("type", [
  trackGainEffect,
  trackEq3Effect,
  trackFilterEffect,
  trackCompressorEffect,
  clipEchoEffect,
  clipReverbEffect,
  clipDistortionEffect
]);
export type ClipAudioEffect = z.infer<typeof clipAudioEffect>;

// ── MIDI ─────────────────────────────────────────────────────────────────────

/**
 * How many notes one midi clip may carry. A clip is a phrase, not a song: the
 * cap keeps a runaway generator from writing a document no editor can open,
 * and it is checked here so the limit is the same on every surface.
 */
export const MIDI_MAX_NOTES_PER_CLIP = 4096;

/** Most points one expression curve of one note may carry. */
export const MIDI_MAX_EXPRESSION_POINTS_PER_NOTE = 256;
/** Most controller lanes one midi clip may carry. */
export const MIDI_MAX_CONTROLLER_LANES_PER_CLIP = 32;
/** Most points one controller lane may carry. */
export const MIDI_MAX_POINTS_PER_LANE = 4096;
/** The pitch-bend range of the built-in synth, in semitones. */
export const MIDI_PITCH_BEND_RANGE_SEMITONES = 2;

/** One point of a per-note expression curve. `tick` counts from the note's start. */
export const midiExpressionPoint = z.object({
  tick: z.number().int().min(0),
  value: z.number().finite()
});
export type MidiExpressionPoint = z.infer<typeof midiExpressionPoint>;

const expressionCurve = (min: number, max: number) =>
  z
    .array(midiExpressionPoint)
    .max(MIDI_MAX_EXPRESSION_POINTS_PER_NOTE)
    .superRefine((points, ctx) => {
      points.forEach((point, i) => {
        if (point.value < min || point.value > max) {
          ctx.addIssue({
            code: "custom",
            path: [i, "value"],
            message: `value must be within ${min}..${max}.`
          });
        }
      });
    });

/**
 * Per-note expression. Before the first point the value is neutral, between
 * points it interpolates linearly, after the last point it holds.
 * Pitch is in semitones (-48..48), volume a linear gain (0..4), pan -1..1 and
 * brightness 0..1 (neutral 0.5).
 */
export const midiNoteExpression = z.object({
  pitch: expressionCurve(-48, 48).optional(),
  volume: expressionCurve(0, 4).optional(),
  pan: expressionCurve(-1, 1).optional(),
  brightness: expressionCurve(0, 1).optional()
});
export type MidiNoteExpression = z.infer<typeof midiNoteExpression>;

/**
 * One note inside a midi clip. `startTick`/`durationTick` are ticks (960 per
 * quarter note, `MIDI_PPQ` in `@nodetool-ai/timeline`) measured from the
 * clip's *content* start, not from its window — exactly as an audio clip's
 * samples are measured from the head of its source. Trimming the window
 * therefore hides notes rather than deleting them.
 */
export const midiNote = z
  .object({
    id: z.string(),
    pitch: z.number().int().min(0).max(127),
    velocity: z.number().int().min(1).max(127),
    startTick: z.number().int().min(0),
    durationTick: z.number().int().positive(),
    /** A muted note is not played and emits no events. It stays in the
     * document and can still be edited. */
    muted: z.boolean().optional(),
    /** MIDI channel 0..15. Absent means 0. The built-in synth ignores it. */
    channel: z.number().int().min(0).max(15).optional(),
    /** The note-off velocity, 0..127. Absent keeps the existing output. */
    releaseVelocity: z.number().int().min(0).max(127).optional(),
    /** Per-note expression curves, with ticks measured from the note's start. */
    expression: midiNoteExpression.optional()
  })
  .superRefine((note, ctx) => {
    if (!note.expression) return;
    for (const [name, points] of Object.entries(note.expression)) {
      if (!points) continue;
      for (let i = 0; i < points.length; i++) {
        if (points[i].tick > note.durationTick) {
          ctx.addIssue({
            code: "custom",
            path: ["expression", name, i, "tick"],
            message: `tick must be <= the note's durationTick (${note.durationTick}).`
          });
        }
        if (i > 0 && points[i].tick < points[i - 1].tick) {
          ctx.addIssue({
            code: "custom",
            path: ["expression", name, i, "tick"],
            message: "points must be sorted by non-decreasing tick."
          });
        }
      }
    }
  });
export type MidiNote = z.infer<typeof midiNote>;

/** One point of a controller lane. `tick` is a clip content tick, like a note's startTick. */
export const midiControllerPoint = z.object({
  id: z.string(),
  tick: z.number().int().min(0),
  value: z.number().int()
});
export type MidiControllerPoint = z.infer<typeof midiControllerPoint>;

export const midiControllerKind = z.enum([
  "cc",
  "pitchBend",
  "channelPressure",
  "polyPressure"
]);
export type MidiControllerKind = z.infer<typeof midiControllerKind>;

/**
 * A controller lane of a midi clip: CC, pitch bend, channel pressure or poly
 * pressure. Values are 0..127 except pitch bend, which is -8192..8191.
 */
export const midiControllerLane = z
  .object({
    id: z.string(),
    kind: midiControllerKind,
    cc: z.number().int().min(0).max(127).optional(),
    pitch: z.number().int().min(0).max(127).optional(),
    channel: z.number().int().min(0).max(15).optional(),
    interpolation: z.enum(["linear", "step"]).optional(),
    points: z.array(midiControllerPoint).max(MIDI_MAX_POINTS_PER_LANE)
  })
  .superRefine((lane, ctx) => {
    if (lane.kind === "cc" && lane.cc === undefined) {
      ctx.addIssue({ code: "custom", path: ["cc"], message: "cc is required for a cc lane." });
    }
    if (lane.kind !== "cc" && lane.cc !== undefined) {
      ctx.addIssue({ code: "custom", path: ["cc"], message: "cc is only allowed on a cc lane." });
    }
    if (lane.kind === "polyPressure" && lane.pitch === undefined) {
      ctx.addIssue({ code: "custom", path: ["pitch"], message: "pitch is required for a polyPressure lane." });
    }
    if (lane.kind !== "polyPressure" && lane.pitch !== undefined) {
      ctx.addIssue({ code: "custom", path: ["pitch"], message: "pitch is only allowed on a polyPressure lane." });
    }
    const [min, max] = lane.kind === "pitchBend" ? [-8192, 8191] : [0, 127];
    const ids = new Set<string>();
    lane.points.forEach((point, i) => {
      if (point.value < min || point.value > max) {
        ctx.addIssue({
          code: "custom",
          path: ["points", i, "value"],
          message: `value must be within ${min}..${max}.`
        });
      }
      if (i > 0 && point.tick < lane.points[i - 1].tick) {
        ctx.addIssue({
          code: "custom",
          path: ["points", i, "tick"],
          message: "points must be sorted by non-decreasing tick."
        });
      }
      if (ids.has(point.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["points", i, "id"],
          message: `duplicate point id "${point.id}".`
        });
      }
      ids.add(point.id);
    });
  });
export type MidiControllerLane = z.infer<typeof midiControllerLane>;

/** The controller lanes of one midi clip: at most 32, one per identity. */
export const midiControllerLanes = z
  .array(midiControllerLane)
  .max(MIDI_MAX_CONTROLLER_LANES_PER_CLIP)
  .superRefine((lanes, ctx) => {
    const seen = new Set<string>();
    const ids = new Set<string>();
    lanes.forEach((lane, i) => {
      if (ids.has(lane.id)) {
        ctx.addIssue({
          code: "custom",
          path: [i, "id"],
          message: `duplicate lane id "${lane.id}".`
        });
      }
      ids.add(lane.id);
      const key = `${lane.kind}|${lane.cc ?? ""}|${lane.pitch ?? ""}|${lane.channel ?? 0}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: [i],
          message: "two lanes share the same (kind, cc, pitch, channel)."
        });
      }
      seen.add(key);
    });
  });

/** An ADSR envelope, in milliseconds with a 0..1 sustain level. */
export const midiEnvelope = z.object({
  attackMs: z.number().min(0),
  decayMs: z.number().min(0),
  sustain: z.number().min(0).max(1),
  releaseMs: z.number().min(0)
});
export type MidiEnvelope = z.infer<typeof midiEnvelope>;

/** The filter shapes the FableSynth-derived voices offer. */
export const midiFilterType = z.enum(["lp12", "lp24", "bp12", "hp12", "notch", "hp24", "bp24", "none"]);
export type MidiFilterType = z.infer<typeof midiFilterType>;

/** The tonal wavetables WT-1 and BL-1 play. */
export const midiWavetableName = z.enum([
  "prime",
  "bloom",
  "pulse",
  "vox",
  "chime",
  "glitch"
]);
export type MidiWavetableName = z.infer<typeof midiWavetableName>;

/** DR-1's percussive tables. A pad can also play any tonal table. */
export const midiDrumTableName = z.enum(["thud", "crack", "tine", "grit"]);
export type MidiDrumTableName = z.infer<typeof midiDrumTableName>;

/** One of WT-1's two wavetable oscillators. */
export const wavetableOscillator = z.object({
  on: z.boolean().optional(),
  octave: z.number().int().min(-3).max(3).optional(),
  spread: z.number().min(0).max(1).optional(),
  blend: z.number().min(0).max(1).optional(),
  pan: z.number().min(-1).max(1).optional(),
  table: midiWavetableName,
  /** Morph position across the table's frames, 0..1. */
  position: z.number().min(0).max(1),
  /** Offset from the played note, in semitones. */
  semitones: z.number(),
  /** Further offset in cents. */
  fine: z.number(),
  /** Output level, 0..1.2. */
  level: z.number().min(0).max(1.2),
  /** Detuned copies of the oscillator, 1..7. */
  unison: z.number().int().min(1).max(7),
  /** How far the copies spread, 0..1 (1 = ±50 cents). */
  detune: z.number().min(0).max(1)
});
export type WavetableOscillator = z.infer<typeof wavetableOscillator>;

/** One DR-1 pad: a tuned one-shot with its own envelope and filter. */
export const drumPad = z.object({
  pan: z.number().min(-1).max(1).optional(),
  tune: z.number().min(-48).max(48).optional(),
  chokeGroup: z.number().int().min(0).max(4).optional(),
  choke: z.number().int().min(0).max(4).optional(),
  name: z.string(),
  table: z.union([midiWavetableName, midiDrumTableName]),
  position: z.number().min(0).max(1),
  /** Pitch offset from the pad's base note, in semitones. */
  semitones: z.number(),
  /** How far the pitch envelope starts above the pad's pitch, in semitones. */
  pitchEnvAmount: z.number(),
  pitchEnvDecayMs: z.number().min(0),
  noiseLevel: z.number().min(0).max(1),
  /** Noise colour, -1 (dark) to 1 (bright). */
  noiseColor: z.number().min(-1).max(1),
  /** Ring-modulator carrier in Hz. */
  ringHz: z.number().positive(),
  ringMix: z.number().min(0).max(1),
  attackMs: z.number().min(0),
  /** How long the envelope holds at full before decaying, in ms. */
  holdMs: z.number().min(0),
  decayMs: z.number().min(0),
  /** Decay shape, 0 (a straight line) to 1 (exponential). */
  curve: z.number().min(0).max(1),
  /** The pad's filter, or null for no filter. */
  filter: z
    .object({
      type: midiFilterType,
      cutoffHz: z.number().positive(),
      resonance: z.number().min(0).max(1)
    })
    .nullable(),
  level: z.number().min(0).max(1.2),
  /** How much velocity scales the level, 0..1. */
  velocityToLevel: z.number().min(0).max(1)
});
export type DrumPad = z.infer<typeof drumPad>;

/**
 * The voice a midi track plays.
 *
 * `subtractive` is the built-in synth. Wavetable, bass and drum are ports of the
 * FableSynth instruments (github.com/georgi/fablesynth): WT-1 the wavetable
 * synth, BL-1 the acid bassline, DR-1 the drum machine. `vst` is a VST3
 * instrument the desktop app hosts.
 */
export const samplerLoopMode = z.enum(["oneShot", "sustain"]);
export type SamplerLoopMode = z.infer<typeof samplerLoopMode>;

export const samplerZone = z.object({
  id: z.string().min(1),
  name: z.string(),
  assetId: z.string().regex(/^$|^[a-f0-9]{32}$/, "Use a full audio asset id"),
  mediaPath: z.string().min(1).optional(),
  rootNote: z.number().int().min(0).max(127),
  lowNote: z.number().int().min(0).max(127),
  highNote: z.number().int().min(0).max(127),
  lowVelocity: z.number().int().min(0).max(127).optional(),
  highVelocity: z.number().int().min(0).max(127).optional(),
  gainDb: z.number().min(-60).max(12),
  pan: z.number().min(-1).max(1).optional(),
  tuneCents: z.number().min(-100).max(100).optional(),
  loopMode: samplerLoopMode.optional(),
  loopStart: z.number().min(0).max(1).optional(),
  loopEnd: z.number().min(0).max(1).optional(),
  loopCrossfadeMs: z.number().min(0).max(500).optional(),
  releaseAssetId: z.string().regex(/^$|^[a-f0-9]{32}$/, "Use a full audio asset id").optional(),
  releaseMediaPath: z.string().min(1).optional(),
  releaseGainDb: z.number().min(-60).max(12).optional()
}).refine(zone => zone.lowNote <= zone.highNote, {
  message: "The lowest key must not exceed the highest key"
}).refine(zone => (zone.lowVelocity ?? 0) <= (zone.highVelocity ?? 127), {
  message: "The lowest velocity must not exceed the highest velocity"
}).refine(zone => (zone.loopStart ?? 0) <= (zone.loopEnd ?? 1), {
  message: "The loop start must not exceed the loop end"
}).refine(zone => zone.assetId.length > 0 || Boolean(zone.mediaPath), {
  message: "A sampler zone needs an assetId or a mediaPath"
});

export const samplerMidiInstrument = z.object({
    type: z.literal("sampler"),
    zones: z.array(samplerZone).max(64),
    oneShot: z.boolean(),
    attackMs: z.number().min(0).max(10000),
    decayMs: z.number().min(0).max(10000).optional(),
    sustain: z.number().min(0).max(1).optional(),
    releaseMs: z.number().min(0).max(30000),
    velocityCurve: z.number().min(-1).max(1).optional(),
    glideMs: z.number().min(0).max(2000).optional(),
    voiceLimit: z.number().int().min(1).max(64).optional(),
    pitchBendRange: z.number().min(1).max(24).optional(),
    gainDb: z.number().min(-60).max(12)
  });

/** Native JUCE devices shipped by the desktop instrument registry. */
export const JUCE_DEVICE_IDS = [
  "prophetx", "rhodex", "hammondx", "grainy", "dxxx", "dreadx",
  "junox", "guitarx", "choirx", "moogx", "bassx", "drumx", "impactx",
  "physix", "worldx", "physix-piano", "physix-strings", "physix-brass",
  "physix-percussion", "physix-plucked"
] as const;

export const juceMidiInstrument = z.object({
  type: z.literal("juce"),
  device: z.enum(JUCE_DEVICE_IDS, { error: "Unknown JUCE device. Choose a shipped JUCE device id." }),
  state: z.string().max(VST_STATE_MAX_CHARS).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "JUCE state must be base64"),
  gainDb: z.number().min(-120).max(24)
});
export type JuceMidiInstrument = z.infer<typeof juceMidiInstrument>;

/** A VST3/AU instrument hosted by the desktop app. Silent wherever no host runs. */
export const vstMidiInstrument = z.object({
  type: z.literal("vst"),
  plugin: vstPluginRef.nullable(),
  state: z.string().max(VST_STATE_MAX_CHARS).nullable(),
  gainDb: z.number().min(-60).max(12)
});

/**
 * The FableSynth device parameters with no core field, by FableSynth param
 * id. The live device plays them; the server render reads only the core.
 */
const fableParams = z.record(z.string(), z.number());

/** Physically modeled percussion/mallet instrument schema (ported from RipplerX, MOD1). */
export const modalModelEnum = z.enum([
  "string", "beam", "squared", "membrane", "plate", "drumhead",
  "marimba", "openTube", "closedTube", "marimba2", "bell", "djembe"
]);
export type ModalModel = z.infer<typeof modalModelEnum>;

export const modalCouplingEnum = z.enum(["parallel", "serial"]);
export type ModalCoupling = z.infer<typeof modalCouplingEnum>;

export const modalNoiseFilterModeEnum = z.enum(["lp", "bp", "hp"]);
export type ModalNoiseFilterMode = z.infer<typeof modalNoiseFilterModeEnum>;

export const modalPresetIdEnum = z.enum([
  "modal-marimba", "modal-concert-marimba", "modal-vibes", "modal-tubular-bells",
  "modal-church-bell", "modal-kalimba", "modal-steel-drum", "modal-concert-tom",
  "modal-djembe", "modal-plucked-harp", "modal-crystal-glass", "modal-wood-block",
  "modal-open-tube", "modal-closed-tube"
]);
export type ModalPresetId = z.infer<typeof modalPresetIdEnum>;

export const modalMidiInstrument = z.object({
  type: z.literal("modal"),
  preset: modalPresetIdEnum.optional(),
  malletMix: z.number().min(0).max(1).optional(),
  malletRes: z.number().min(0).max(1).optional(),
  malletStiff: z.number().min(100).max(5000).optional(),
  velMalletMix: z.number().min(-1).max(1).optional(),
  velMalletRes: z.number().min(-1).max(1).optional(),
  velMalletStiff: z.number().min(-1).max(1).optional(),
  noiseOsc: z.number().min(0).max(1).optional(),
  noiseMix: z.number().min(0).max(1).optional(),
  noiseRes: z.number().min(0).max(1).optional(),
  noiseFilterMode: modalNoiseFilterModeEnum.optional(),
  noiseFilterFreq: z.number().min(20).max(20000).optional(),
  noiseFilterQ: z.number().min(0.707).max(4).optional(),
  noiseAttackMs: z.number().min(1).max(20000).optional(),
  noiseDecayMs: z.number().min(1).max(20000).optional(),
  noiseSustain: z.number().min(0).max(1).optional(),
  noiseReleaseMs: z.number().min(1).max(20000).optional(),
  noiseAttackTension: z.number().min(-1).max(1).optional(),
  noiseDecayTension: z.number().min(-1).max(1).optional(),
  noiseReleaseTension: z.number().min(-1).max(1).optional(),
  velNoiseMix: z.number().min(-1).max(1).optional(),
  velNoiseRes: z.number().min(-1).max(1).optional(),
  velNoiseFreq: z.number().min(-1).max(1).optional(),
  velNoiseQ: z.number().min(-1).max(1).optional(),
  velNoiseAttack: z.number().min(-1).max(1).optional(),
  velNoiseDecay: z.number().min(-1).max(1).optional(),
  velNoiseSustain: z.number().min(-1).max(1).optional(),
  velNoiseRelease: z.number().min(-1).max(1).optional(),
  aOn: z.boolean().optional(),
  aModel: modalModelEnum.optional(),
  aPartials: z.number().int().min(1).max(64).optional(),
  aDecay: z.number().min(0.01).max(100).optional(),
  aDamp: z.number().min(-1).max(1).optional(),
  aTone: z.number().min(-1).max(1).optional(),
  aHit: z.number().min(0.02).max(0.5).optional(),
  aRelease: z.number().min(0.001).max(1).optional(),
  aInharm: z.number().min(0).max(1).optional(),
  aRatio: z.number().min(0.1).max(10).optional(),
  aCut: z.number().min(-1).max(1).optional(),
  aRadius: z.number().min(0).max(1).optional(),
  aCoarse: z.number().min(-48).max(48).optional(),
  aFine: z.number().min(-99).max(99).optional(),
  velADecay: z.number().min(-1).max(1).optional(),
  velAHit: z.number().min(-1).max(1).optional(),
  velAInharm: z.number().min(-1).max(1).optional(),
  velADamp: z.number().min(-1).max(1).optional(),
  velATone: z.number().min(-1).max(1).optional(),
  bOn: z.boolean().optional(),
  bModel: modalModelEnum.optional(),
  bPartials: z.number().int().min(1).max(64).optional(),
  bDecay: z.number().min(0.01).max(100).optional(),
  bDamp: z.number().min(-1).max(1).optional(),
  bTone: z.number().min(-1).max(1).optional(),
  bHit: z.number().min(0.02).max(0.5).optional(),
  bRelease: z.number().min(0.001).max(1).optional(),
  bInharm: z.number().min(0).max(1).optional(),
  bRatio: z.number().min(0.1).max(10).optional(),
  bCut: z.number().min(-1).max(1).optional(),
  bRadius: z.number().min(0).max(1).optional(),
  bCoarse: z.number().min(-48).max(48).optional(),
  bFine: z.number().min(-99).max(99).optional(),
  velBDecay: z.number().min(-1).max(1).optional(),
  velBHit: z.number().min(-1).max(1).optional(),
  velBInharm: z.number().min(-1).max(1).optional(),
  velBDamp: z.number().min(-1).max(1).optional(),
  velBTone: z.number().min(-1).max(1).optional(),
  coupling: modalCouplingEnum.optional(),
  abMix: z.number().min(0).max(1).optional(),
  abSplit: z.number().min(0.01).max(1).optional(),
  gainDb: z.number().min(-24).max(24).optional(),
  pitchBendRange: z.number().int().min(1).max(24).optional(),
  stereoizer: z.boolean().optional(),
  polyphony: z.number().int().min(1).max(16).optional(),
  reuseVoices: z.boolean().optional(),
  fadeoutRepeats: z.boolean().optional()
});
export type ModalMidiInstrument = z.infer<typeof modalMidiInstrument>;

export const midiInstrument = z.discriminatedUnion("type", [
  juceMidiInstrument,
  samplerMidiInstrument,
  modalMidiInstrument,
  vstMidiInstrument,
  z.object({
    type: z.literal("subtractive"),
    waveform: z.enum(["saw", "square", "triangle", "sine"]),
    /** Envelope attack in ms. */
    attackMs: z.number().min(0),
    /** Envelope decay in ms. */
    decayMs: z.number().min(0),
    /** Sustain level, 0..1 of the peak. */
    sustain: z.number().min(0).max(1),
    /** Envelope release in ms. */
    releaseMs: z.number().min(0),
    /** Lowpass cutoff in Hz. */
    cutoffHz: z.number().positive(),
    /** Lowpass Q. */
    resonance: z.number().positive(),
    /** Output gain in dB. */
    gainDb: z.number()
  }),
  z.object({
    type: z.literal("wavetable"),
    preset: z.string().optional(),
    subOn: z.boolean().optional(),
    subShape: z.enum(["sine", "square"]).optional(),
    noiseOn: z.boolean().optional(),
    noiseType: z.enum(["white", "pink"]).optional(),
    filterOn: z.boolean().optional(),
    velToAmp: z.number().min(0).max(1).optional(),
    velToCutoff: z.number().min(-1).max(1).optional(),
    mono: z.boolean().optional(),
    legato: z.boolean().optional(),
    glideMs: z.number().min(0).max(2000).optional(),
    pitchBendRange: z.number().min(0).max(24).optional(),
    modWheel: z.number().min(0).max(1).optional(),
    masterVolume: z.number().min(0).max(1.5).optional(),
    lfo: z.object({
      shape: z.enum(["sine", "tri", "saw", "square", "sh"]).optional(),
      rateHz: z.number().positive().optional(),
      tempoSync: z.boolean().optional(),
      syncDiv: z.number().int().min(0).optional(),
      riseSec: z.number().min(0).optional(),
      phase: z.number().min(0).max(1).optional(),
      retrig: z.boolean().optional(),
      toPitch: z.number().min(-1).max(1).optional(),
      toPos: z.number().min(-1).max(1).optional(),
      toCutoff: z.number().min(-1).max(1).optional()
    }).optional(),
    fableParams: fableParams.optional(),
    oscA: wavetableOscillator,
    oscB: wavetableOscillator,
    /** Sine sub-oscillator level, 0..1. */
    subLevel: z.number().min(0).max(1),
    /** Sub octave below the note: -2, -1, or 0. */
    subOctave: z.number().int().min(-2).max(0),
    /** White noise level, 0..1. */
    noiseLevel: z.number().min(0).max(1),
    filterType: midiFilterType,
    cutoffHz: z.number().positive(),
    /** Filter resonance, 0..1. */
    resonance: z.number().min(0).max(1),
    /** Anti-aliased tanh drive into the filter, 0..1. */
    drive: z.number().min(0).max(1),
    /** How far the mod envelope sweeps the cutoff, in octaves. */
    filterEnvAmount: z.number(),
    /** How far the played note tracks the cutoff, 0..1. */
    keyTrack: z.number().min(0).max(1),
    ampEnv: midiEnvelope,
    modEnv: midiEnvelope,
    gainDb: z.number()
  }),
  z.object({
    type: z.literal("bass"),
    preset: z.string().optional(),
    waveform: z.enum(["saw", "square", "triangle", "sine"]).optional(),
    pulseWidth: z.number().optional(),
    fine: z.number().optional(),
    oscLevel: z.number().optional(),
    hardSync: z.boolean().optional(),
    syncSemitones: z.number().optional(),
    analogDrift: z.number().optional(),
    filterSustain: z.number().min(0).max(1).optional(),
    filterReleaseMs: z.number().min(0).optional(),
    retrigger: z.boolean().optional(),
    saturation: z.number().optional(),
    fableParams: fableParams.optional(),
    table: midiWavetableName,
    position: z.number().min(0).max(1),
    /** Offset from the played note, in semitones. */
    semitones: z.number(),
    subShape: z.enum(["sine", "square"]),
    /** Sub octave below the note: -1 or -2. */
    subOctave: z.number().int().min(-2).max(-1),
    subLevel: z.number().min(0).max(1),
    filterType: midiFilterType,
    cutoffHz: z.number().positive(),
    resonance: z.number().min(0).max(1),
    drive: z.number().min(0).max(1),
    /** How far the filter envelope sweeps the cutoff, in octaves. */
    filterEnvAmount: z.number(),
    keyTrack: z.number().min(0).max(1),
    filterAttackMs: z.number().min(0),
    filterDecayMs: z.number().min(0),
    ampEnv: midiEnvelope,
    /** How much an accented note adds to its level and filter sweep, 0..1. */
    accentAmount: z.number().min(0).max(1),
    /** The velocity at which a note counts as accented. */
    accentVelocity: z.number().int().min(1).max(127),
    /** How long a note overlapping the one before it glides, in ms. */
    slideMs: z.number().min(0),
    gainDb: z.number()
  }),
  z.object({
    type: z.literal("drum"),
    kit: z.enum(["808", "uzu"]).optional(),
    preset: z.string().optional(),
    noteMap: z.enum(["gm", "sequential", "dr1"]).optional(),
    voiceLimit: z.number().int().positive().optional(),
    fableParams: fableParams.optional(),
    /** The MIDI note pad 0 answers to. Pads run `baseNote`..`baseNote + 15`. */
    baseNote: z.number().int().min(0).max(127),
    pads: z.array(drumPad),
    gainDb: z.number()
  })
]);
export type MidiInstrument = z.infer<typeof midiInstrument>;



/** `ChordQuality` in `@nodetool-ai/timeline`: the FableSynth chord qualities. */
export const chordQuality = z.enum([
  "maj", "min", "dim", "aug", "sus2", "sus4", "five", "six", "m6", "dom7",
  "maj7", "m7", "mMaj7", "m7b5", "dim7", "aug7", "sus7", "add9", "madd9",
  "dom9", "maj9", "m9", "dom7b9", "dom7s9", "m11", "dom11", "maj13", "dom13"
]);
export type ChordQuality = z.infer<typeof chordQuality>;

/** One chord region of a `chord` track, in document ticks from `tempo.offsetMs`. */
export const timelineChord = z.object({
  id: z.string(),
  startTick: z.number().int().min(0),
  durationTick: z.number().int().positive(),
  root: z.number().int().min(0).max(11),
  quality: chordQuality,
  inversion: z.number().int().min(0).max(5)
});
export type TimelineChord = z.infer<typeof timelineChord>;

/** How many chords one chord track may hold. */
export const MAX_CHORDS_PER_TRACK = 4096;

const harmonyLane = <T extends z.ZodTypeAny>(item: T) => z.array(item).length(16);

/** `ClipHarmony` in `@nodetool-ai/timeline`: a midi clip's arp, comping and scale snapping. */
export const clipHarmony = z.object({
  style: z.enum(["off", "arp", "comp"]),
  input: z.enum(["chords", "notes"]),
  chordTrackId: z.string().optional(),
  octave: z.number().int().min(0).max(8).optional(),
  order: z.enum(["up", "down", "updown", "played", "random"]).optional(),
  rate: z.number().positive().max(4).optional(),
  octaves: z.number().int().min(1).max(3).optional(),
  gate: z.number().min(0.05).max(0.95).optional(),
  hits: harmonyLane(z.boolean()).optional(),
  accents: harmonyLane(z.boolean()).optional(),
  seed: z.number().int().optional(),
  comp: harmonyLane(z.number().int().min(0).max(15)).optional(),
  ties: harmonyLane(z.boolean()).optional(),
  strumMs: z.number().min(0).max(60).optional(),
  strumDirection: z.enum(["up", "down", "alt"]).optional(),
  voicing: z.enum(["close", "drop2", "drop24", "open"]).optional(),
  scale: z.enum(["off", "key", "chords"]).optional(),
  scaleType: z
    .enum([
      "auto", "major", "minor", "dorian", "mixolydian", "phrygian", "lydian",
      "locrian", "harmMinor", "melMinor", "phrygDom", "lydDom", "locrian2",
      "altered", "wholeTone", "dimHW", "dimWH", "majPent", "minPent", "blues"
    ])
    .optional(),
  scaleKey: z.number().int().min(0).max(11).optional()
});
export type ClipHarmony = z.infer<typeof clipHarmony>;

// ── Step Sequencer (SQ) ─────────────────────────────────────────────────────

export const STEP_PATTERN_MAX_ROWS = 128;
export const STEP_PATTERN_MAX_STEPS = 64;

export const STEP_RATE_VALUES = [
  "4", "2", "1", "1/2", "1/4", "1/8", "1/16", "1/32", "1/64",
  "1T", "2T", "4T", "8T", "16T", "32T",
  "1D", "2D", "4D", "8D", "16D", "32D", "64D"
] as const;

export const stepRate = z.enum(STEP_RATE_VALUES);
export type StepRate = z.infer<typeof stepRate>;

export const STEP_PLAYBACK_MODES = [
  "forward",
  "backward",
  "pingPong",
  "pendulum",
  "wander",
  "shuffle",
  "random"
] as const;
export const stepPlaybackMode = z.enum(STEP_PLAYBACK_MODES);
export type StepPlaybackMode = z.infer<typeof stepPlaybackMode>;

export const STEP_EDIT_MODES = [
  "onOff",
  "velocity",
  "value",
  "gate",
  "tie",
  "note",
  "octave",
  "repeat",
  "chance",
  "offset",
  "stepRate",
  "skip",
  "loop"
] as const;
export const stepEditMode = z.enum(STEP_EDIT_MODES);
export type StepEditMode = z.infer<typeof stepEditMode>;

export const stepAutomationMode = z.enum(["latch", "slide"]);
export type StepAutomationMode = z.infer<typeof stepAutomationMode>;

export const stepSwingDivision = z.enum(["1/8", "1/16"]);
export type StepSwingDivision = z.infer<typeof stepSwingDivision>;

export const stepPitchSource = z.enum(["off", "key", "chords"]);
export type StepPitchSource = z.infer<typeof stepPitchSource>;

export const STEP_ROW_SORTS = [
  "none",
  "typeAsc",
  "typeDesc",
  "typeAndNoteAsc",
  "typeAndNoteDesc",
  "typeAndNameAsc",
  "typeAndNameDesc",
  "typeAndKitPadAsc",
  "typeAndKitPadDesc"
] as const;
export const stepRowSort = z.enum(STEP_ROW_SORTS);
export type StepRowSort = z.infer<typeof stepRowSort>;

export const STEP_SCALE_IDS = [
  "chromatic", "major", "minor", "dorian", "mixolydian", "phrygian", "lydian",
  "locrian", "harmMinor", "melMinor", "phrygDom", "lydDom", "locrian2",
  "altered", "wholeTone", "dimHW", "dimWH", "majPent", "minPent", "blues"
] as const;
export const stepScaleId = z.enum(STEP_SCALE_IDS);
export type StepScaleId = z.infer<typeof stepScaleId>;

export const stepKey = z.object({
  tonic: z.number().int().min(0).max(11),
  mode: z.enum(["major", "minor"])
});
export type StepKey = z.infer<typeof stepKey>;

export const STEP_DEGREES = [
  "root", "2nd", "3rd", "4th", "5th", "6th", "7th"
] as const;
export const stepDegree = z.enum(STEP_DEGREES);
export type StepDegree = z.infer<typeof stepDegree>;

export const stepAutomationTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cc"), cc: z.number().int().min(0).max(127) }),
  z.object({ kind: z.literal("pitchBend") }),
  z.object({ kind: z.literal("channelPressure") }),
  z.object({ kind: z.literal("device"), deviceId: z.string().min(1), param: z.string().min(1) })
]);
export type StepAutomationTarget = z.infer<typeof stepAutomationTarget>;

export const stepRowAssignment = z.discriminatedUnion("type", [
  z.object({ type: z.literal("note"), pitch: z.number().int().min(0).max(127) }),
  z.object({ type: z.literal("melodic"), pitch: z.number().int().min(0).max(127) }),
  z.object({ type: z.literal("kit"), pad: z.number().int().min(0).max(15) }),
  z.object({ type: z.literal("degree"), degree: stepDegree, octave: z.number().int().min(-2).max(8) }),
  z.object({ type: z.literal("automation"), target: stepAutomationTarget })
]);
export type StepRowAssignment = z.infer<typeof stepRowAssignment>;

export const stepCondition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("always") }),
  z
    .object({
      type: z.literal("recurrence"),
      iteration: z.number().int().min(1).max(16),
      cycles: z.number().int().min(2).max(16)
    })
    .refine((c) => c.iteration <= c.cycles, {
      message: "iteration must be <= cycles."
    }),
  z.object({ type: z.literal("first") }),
  z.object({ type: z.literal("last") })
]);
export type StepCondition = z.infer<typeof stepCondition>;

export const stepCell = z.object({
  on: z.boolean().optional(),
  velocity: z.number().int().min(1).max(127).optional(),
  gate: z.number().int().min(1).max(100).optional(),
  tie: z.boolean().optional(),
  note: z.number().int().min(-12).max(12).optional(),
  octave: z.number().int().min(-2).max(8).optional(),
  repeat: z.number().int().min(1).max(16).optional(),
  chance: z.number().int().min(0).max(100).optional(),
  offset: z.number().int().min(-50).max(50).optional(),
  stepRate: stepRate.optional(),
  skip: z.boolean().optional(),
  value: z.number().finite().optional(),
  condition: stepCondition.optional(),
  midiChannel: z.number().int().min(1).max(16).optional(),
  articulation: z.number().int().min(0).max(255).optional(),
  velocityRamp: z.number().int().min(-100).max(100).optional(),
  velocityCurve: z.number().int().min(-100).max(100).optional(),
  distribution: z.number().int().min(-100).max(100).optional()
});
export type Step = z.infer<typeof stepCell>;

export const stepRow = z
  .object({
    id: z.string().min(1),
    assignment: stepRowAssignment,
    name: z.string().optional(),
    color: z.string().optional(),
    mute: z.boolean(),
    solo: z.boolean(),
    lengthSteps: z.number().int().min(1).max(STEP_PATTERN_MAX_STEPS),
    loopStart: z.number().int().min(0).max(STEP_PATTERN_MAX_STEPS - 1),
    loopEnd: z.number().int().min(1).max(STEP_PATTERN_MAX_STEPS),
    stepRate,
    playback: stepPlaybackMode,
    midiChannel: z.number().int().min(1).max(16),
    automationMode: stepAutomationMode,
    subrows: z.array(stepEditMode),
    subrowsExpanded: z.boolean().optional(),
    steps: z.array(stepCell).min(1).max(STEP_PATTERN_MAX_STEPS)
  })
  .superRefine((row, ctx) => {
    if (row.steps.length !== row.lengthSteps) {
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: `steps length (${row.steps.length}) must equal lengthSteps (${row.lengthSteps}).`
      });
    }
    if (row.loopStart >= row.loopEnd || row.loopEnd > row.lengthSteps) {
      ctx.addIssue({
        code: "custom",
        path: ["loopEnd"],
        message: `loop range [${row.loopStart}, ${row.loopEnd}) is outside 0..${row.lengthSteps}.`
      });
    }
    if (new Set(row.subrows).size !== row.subrows.length) {
      ctx.addIssue({
        code: "custom",
        path: ["subrows"],
        message: "Two subrows of one row cannot share a mode."
      });
    }
  });
export type StepRow = z.infer<typeof stepRow>;

export const stepPattern = z.object({
  version: z.literal(1),
  seed: z.number().int().min(0).max(0xffffffff),
  lengthSteps: z.number().int().min(1).max(STEP_PATTERN_MAX_STEPS),
  stepRate,
  playback: stepPlaybackMode,
  legato: z.boolean(),
  swing: z.number().int().min(0).max(100),
  swingDivision: stepSwingDivision,
  pitchSource: stepPitchSource,
  key: stepKey.optional(),
  scale: stepScaleId,
  noTranspose: z.boolean(),
  scaleQuantize: z.boolean(),
  midiChannel: z.number().int().min(1).max(16),
  automationMode: stepAutomationMode,
  mono: z.boolean(),
  name: z.string(),
  rowSort: stepRowSort.optional(),
  rows: z.array(stepRow).max(STEP_PATTERN_MAX_ROWS)
});
export type StepPattern = z.infer<typeof stepPattern>;

/**
 * Stored JSON envelope for a user-saved Step Sequencer pattern or template
 * asset (`application/x-nodetool-step-pattern`, SQ43, SQ44, D92).
 */
export const stepPatternAssetEnvelope = z.object({
  version: z.literal(1),
  name: z.string().min(1),
  kind: z.enum(["pattern", "template"]),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  folder: z.string().optional(),
  pattern: stepPattern,
  instrument: midiInstrument.optional(),
  instrumentPreset: z.string().min(1).optional()
});
export type StepPatternAssetEnvelope = z.infer<typeof stepPatternAssetEnvelope>;

export const stepPatternMoveSummary = z.object({
  id: z.string(),
  name: z.string(),
  folder: z.string()
});
export type StepPatternMoveSummary = z.infer<typeof stepPatternMoveSummary>;

export const renameStepPatternFolderInput = z.object({
  folder: z.string().min(1),
  newName: z.string().min(1),
  kind: z.enum(["pattern", "template"]).optional()
});
export type RenameStepPatternFolderInput = z.infer<
  typeof renameStepPatternFolderInput
>;

export const renameStepPatternFolderOutput = z.object({
  id: z.string().optional(),
  name: z.string(),
  kind: z.enum(["pattern", "template"]),
  previousFolder: z.string(),
  folder: z.string(),
  parentFolder: z.string(),
  movedPatternCount: z.number().int().nonnegative(),
  movedPatterns: z.array(stepPatternMoveSummary)
});
export type RenameStepPatternFolderOutput = z.infer<
  typeof renameStepPatternFolderOutput
>;

export const deleteStepPatternFolderInput = z.object({
  folder: z.string().min(1),
  kind: z.enum(["pattern", "template"]).optional()
});
export type DeleteStepPatternFolderInput = z.infer<
  typeof deleteStepPatternFolderInput
>;

export const deleteStepPatternFolderOutput = z.object({
  kind: z.enum(["pattern", "template"]),
  deletedFolder: z.string(),
  parentFolder: z.string(),
  movedPatternCount: z.number().int().nonnegative(),
  movedPatterns: z.array(stepPatternMoveSummary)
});
export type DeleteStepPatternFolderOutput = z.infer<
  typeof deleteStepPatternFolderOutput
>;

/** How many lanes one track may hold, and points one lane. */
export const MAX_AUTOMATION_LANES_PER_TRACK = 256;
export const MAX_AUTOMATION_POINTS_PER_LANE = 10000;

/** `AutomationTarget` in `@nodetool-ai/timeline`: the control a lane drives. */
export const automationTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("mixer"), param: z.enum(["volumeDb", "pan"]) }),
  z.object({ kind: z.literal("device"), deviceId: z.string().min(1), param: z.string().min(1) }),
  z.object({ kind: z.literal("clip"), property: z.string().min(1) })
]);
export type AutomationTarget = z.infer<typeof automationTarget>;

/** `AutomationLane` in `@nodetool-ai/timeline`: one parameter's curve over document time. */
export const automationLane = z.object({
  id: z.string(),
  target: automationTarget,
  points: z
    .array(
      z.object({
        timeMs: z.number().finite().min(0),
        value: z.number().finite(),
        easing: z.string().optional()
      })
    )
    .max(MAX_AUTOMATION_POINTS_PER_LANE),
  enabled: z.boolean().optional()
});
export type AutomationLane = z.infer<typeof automationLane>;

export const timelineTrack = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["video", "audio", "overlay", "subtitle", "midi", "chord"]),
  index: z.number().int(),
  folderId: z.string().optional(),
  visible: z.boolean(),
  locked: z.boolean(),
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
  heightPx: z.number().optional(),
  effects: z.array(trackEffect).optional(),
  /** The voice a `midi` track plays; the track owns the instrument, not the
   * clip. Without this field Zod strips it on every PATCH, so a track reverts
   * to the default synth on the first autosave. */
  instrument: midiInstrument.optional(),
  volumeDb: z.number().min(-120).max(24).optional(),
  pan: z.number().min(-1).max(1).optional(),
  /** Chord regions of a `chord` track. Without this field Zod strips them on
   * every PATCH, so the progression disappears after one save. */
  chords: z.array(timelineChord).max(MAX_CHORDS_PER_TRACK).optional(),
  /** Automation lanes. Without this field Zod strips them on every PATCH. */
  automation: z.array(automationLane).max(MAX_AUTOMATION_LANES_PER_TRACK).optional(),
  /** Automation mode. Without this field Zod strips it on every PATCH. */
  automationMode: z.enum(["off", "read", "touch", "latch", "write"]).optional(),
  /** The stem this track holds in a music project. */
  musicRole: musicRole.optional(),
  /** Default Step Sequencer template for new pattern regions on this track (SQ45). */
  stepTemplate: stepPattern.optional()
});
export type TimelineTrack = z.infer<typeof timelineTrack>;

/** `TimelineMasterChannel` in `@nodetool-ai/timeline`. */
export const timelineMasterChannel = z.object({
  volumeDb: z.number().min(-120).max(24),
  pan: z.number().min(-1).max(1).optional(),
  effects: z.array(trackEffect).optional(),
  limiter: z.boolean().optional()
});
export type TimelineMasterChannel = z.infer<typeof timelineMasterChannel>;

export const timelineTrackFolder = z.object({
  id: z.string(),
  name: z.string().min(1)
});
export type TimelineTrackFolder = z.infer<typeof timelineTrackFolder>;

// ── Per-clip placement, transitions, and GPU effects ─────────────────────────

export const clipTransform = z.object({
  position: z.object({ x: z.number(), y: z.number() }),
  scale: z.object({ x: z.number(), y: z.number() }),
  rotation: z.number(),
  rotationX: z.number().optional(),
  rotationY: z.number().optional(),
  perspective: z.number().positive().optional(),
  depthPx: z.number().optional(),
  anchor: z.object({ x: z.number(), y: z.number() })
});
export type ClipTransform = z.infer<typeof clipTransform>;

export const timelineCamera2d = z.object({
  position: z.object({ x: z.number(), y: z.number() }),
  depthPx: z.number(),
  focalLengthPx: z.number().positive(),
  focusDepthPx: z.number().optional(),
  aperturePx: z.number().nonnegative().optional(),
  keyframes: z.array(z.object({
    timeMs: z.number(),
    position: z.object({ x: z.number(), y: z.number() }),
    depthPx: z.number(),
    focusDepthPx: z.number().optional(),
    aperturePx: z.number().nonnegative().optional()
  })).optional()
});

const flexJustifyEnum = z.enum([
  "flex-start",
  "flex-end",
  "center",
  "space-between",
  "space-around",
  "space-evenly"
]);
const flexAlignEnum = z.enum(["flex-start", "flex-end", "center", "stretch", "baseline"]);
const clipLayoutEdges = z.object({
  top: z.number().optional(),
  right: z.number().optional(),
  bottom: z.number().optional(),
  left: z.number().optional()
});
/** A px number or a percentage string, as `types.ts`'s `ClipLayoutDimension` names it. */
const clipLayoutDimension = z.union([z.number(), z.string()]);

/** A flex container (Yoga). See `types.ts`'s `ClipLayout` for the field-by-field contract. */
export const clipLayout = z.object({
  display: z.literal("flex"),
  flexDirection: z.enum(["row", "column"]).optional(),
  justifyContent: flexJustifyEnum.optional(),
  alignItems: flexAlignEnum.optional(),
  alignContent: flexJustifyEnum.optional(),
  flexWrap: z.enum(["nowrap", "wrap", "wrap-reverse"]).optional(),
  gap: z.number().optional(),
  rowGap: z.number().optional(),
  columnGap: z.number().optional(),
  padding: z.union([z.number(), clipLayoutEdges]).optional(),
  width: clipLayoutDimension.optional(),
  height: clipLayoutDimension.optional(),
  minWidth: clipLayoutDimension.optional(),
  maxWidth: clipLayoutDimension.optional(),
  minHeight: clipLayoutDimension.optional(),
  maxHeight: clipLayoutDimension.optional()
});

/** A flex child's own sizing/placement. See `types.ts`'s `ClipFlexItem`. */
export const clipFlexItem = z.object({
  grow: z.number().optional(),
  shrink: z.number().optional(),
  basis: clipLayoutDimension.optional(),
  alignSelf: flexAlignEnum.optional(),
  width: clipLayoutDimension.optional(),
  height: clipLayoutDimension.optional(),
  margin: z.union([z.number(), clipLayoutEdges]).optional(),
  position: z.enum(["relative", "absolute"]).optional(),
  inset: z.union([z.number(), clipLayoutEdges]).optional()
});

export const clipRepeater = z.object({
  count: z.number().int().min(1).max(128),
  positionStep: z.object({ x: z.number(), y: z.number() }),
  columns: z.number().int().min(1).max(128).optional(),
  rowStep: z.object({ x: z.number(), y: z.number() }).optional(),
  timeStepMs: z.number(),
  colorStep: z.object({ hueDegrees: z.number(), brightness: z.number().optional() }).optional()
});

/**
 * Per-clip incoming transition. `easing` and `direction` are plain strings on
 * the wire for the same forward compat `preset` has: a value this build cannot
 * parse falls back rather than failing the document. Without the new members
 * Zod strips the whole `transitionIn` of any non-crossfade transition on every
 * PATCH, so the cut silently reverts to a hard one.
 */
const knownClipTransition = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("crossfade"),
    durationMs: z.number(),
    easing: z.string().optional()
  }),
  z.object({
    type: z.literal("dipToColor"),
    durationMs: z.number(),
    color: z.string(),
    easing: z.string().optional()
  }),
  z.object({
    type: z.literal("wipe"),
    durationMs: z.number(),
    direction: z.string(),
    softness: z.number().optional(),
    easing: z.string().optional()
  }),
  z.object({
    type: z.literal("push"),
    durationMs: z.number(),
    direction: z.string(),
    easing: z.string().optional()
  }),
  z.object({
    type: z.literal("slide"),
    durationMs: z.number(),
    direction: z.string(),
    easing: z.string().optional()
  }),
  z.object({
    type: z.literal("zoom"),
    durationMs: z.number(),
    easing: z.string().optional()
  }),
  z.object({
    type: z.literal("whip"), durationMs: z.number(), direction: z.string(), blur: z.number().optional(), easing: z.string().optional()
  }),
  z.object({
    type: z.literal("zoomBlur"), durationMs: z.number(), blur: z.number().optional(), easing: z.string().optional()
  }),
  z.object({
    type: z.literal("glitch"), durationMs: z.number(), amount: z.number().optional(), easing: z.string().optional()
  }),
  z.object({
    type: z.literal("gradientWipe"), durationMs: z.number(), direction: z.string(), softness: z.number().optional(), map: z.enum(["linear", "radial", "noise"]).optional(), scale: z.number().optional(), seed: z.number().optional(), easing: z.string().optional()
  }),
  z.object({
    type: z.literal("iris"), durationMs: z.number(), softness: z.number().optional(), easing: z.string().optional()
  }),
  z.object({
    type: z.literal("lightLeak"), durationMs: z.number(), color: z.string().optional(), scale: z.number().optional(), seed: z.number().optional(), easing: z.string().optional()
  })
]);

/**
 * Every transition `type` the members above spell out field by field. Exported
 * as a list so the agent tool schemas in `timeline-tool-params.ts` enumerate
 * the same cuts this schema stores — an enum written out twice drifts.
 */
export const KNOWN_TRANSITION_TYPE_LIST = [
  "crossfade",
  "dipToColor",
  "wipe",
  "push",
  "slide",
  "zoom",
  "whip",
  "zoomBlur",
  "glitch",
  "gradientWipe",
  "iris",
  "lightLeak"
] as const;
const KNOWN_TRANSITION_TYPES: ReadonlySet<string> = new Set(
  KNOWN_TRANSITION_TYPE_LIST
);

/**
 * A cut authored by a newer build (I2). The `refine` is what keeps the two
 * halves disjoint: a type one of the members above claims can never reach this
 * one, so `crossfade` with a string `durationMs` still fails rather than
 * sliding into the permissive branch. Everything past the shared shape rides
 * through untyped — dropping it here would lose the newer build's parameters
 * on the first save, which is the data loss `field_stripped` reports.
 */
const forwardClipTransition = z.looseObject({
  // `abort` is what keeps the failure legible: without it a bad field on a
  // known type leaves this the only branch Zod reports, so the error reads
  // "unknown type" about a type we ship.
  type: z.string().refine((type) => !KNOWN_TRANSITION_TYPES.has(type), {
    abort: true,
    error: (issue) =>
      `"${String(issue.input)}" is a transition type this build declares; it must match that type's own fields.`
  }),
  durationMs: z.number(),
  easing: z.string().optional()
});

export const clipTransition = z.union([
  knownClipTransition,
  forwardClipTransition
]);
export type ClipTransition = z.infer<typeof clipTransition>;
/** The cuts this build spells out field by field. */
export type KnownClipTransition = z.infer<typeof knownClipTransition>;
/** The catch-all a cut from a newer build lands in. */
export type UnknownClipTransition = z.infer<typeof forwardClipTransition>;

/** One vertex of an effect mask path, clip-normalized, with relative Bézier tangents. */
export const effectMaskVertex = z.object({
  x: z.number(), y: z.number(),
  inX: z.number().optional(), inY: z.number().optional(),
  outX: z.number().optional(), outY: z.number().optional()
});

/** A mask that limits where one grade effect lands. See `EffectMask` in `@nodetool-ai/timeline`. */
export const effectMask = z.object({
  id: z.string(),
  shape: z.string(),
  vertices: z.array(effectMaskVertex),
  feather: z.number().min(0).max(1).optional(),
  opacity: z.number().min(0).max(1).optional(),
  expansion: z.number().min(-1).max(1).optional(),
  inverted: z.boolean().optional(),
  mode: z.enum(["add", "subtract", "intersect"]).optional(),
  enabled: z.boolean().optional(),
  name: z.string().optional()
});
export type EffectMaskSchema = z.infer<typeof effectMask>;

export const clipColorEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(),
  type: z.literal("color"),
  enabled: z.boolean(),
  brightness: z.number().optional(),
  contrast: z.number().optional(),
  saturation: z.number().optional(),
  hue: z.number().optional(),
  temperature: z.number().optional(),
  tint: z.number().optional(),
  shadows: z.number().optional(),
  highlights: z.number().optional()
});

export const clipBlurEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(),
  type: z.literal("blur"),
  enabled: z.boolean(),
  radius: z.number(),
  sigma: z.number().optional()
});

export const clipPixelateEffect = z.object({
  id: z.string(),
  type: z.literal("pixelate"),
  enabled: z.boolean(),
  cellSize: z.number().min(1).max(128)
});

export const clipPosterizeEffect = z.object({
  id: z.string(),
  type: z.literal("posterize"),
  enabled: z.boolean(),
  levels: z.number().min(2).max(256)
});

export const clipDirectionalBlurEffect = z.object({
  id: z.string(),
  type: z.literal("directionalBlur"),
  enabled: z.boolean(),
  radius: z.number().min(0).max(256),
  angle: z.number()
});

export const clipLensDistortionEffect = z.object({
  id: z.string(),
  type: z.literal("lensDistortion"),
  enabled: z.boolean(),
  amount: z.number().min(-1).max(1)
});

export const clipStylizeEffect = z.object({
  id: z.string(),
  type: z.literal("stylize"),
  enabled: z.boolean(),
  mode: z.enum(["rgbSplit", "radialBlur", "zoomBlur", "turbulence", "glitch", "halftone", "dither", "lightRays", "lensFlare", "innerShadow", "innerGlow", "edgeHighlight", "displacement", "gradientWipe", "lightLeakOverlay"]),
  amount: z.number(),
  scale: z.number().optional(),
  angle: z.number().optional(),
  time: z.number().optional(),
  animate: z.boolean().optional(),
  seed: z.number().optional(),
  color: z.string().optional(),
  softness: z.number().optional()
});

export const clipGeneratorEffect = z.object({
  id: z.string(),
  type: z.literal("generator"),
  enabled: z.boolean(),
  mode: z.enum(["noise", "fractal", "conicGradient", "meshGradient", "gradientField", "particles", "lightLeak", "gridPattern"]),
  amount: z.number().optional(),
  scale: z.number().optional(),
  angle: z.number().optional(),
  time: z.number().optional(),
  animate: z.boolean().optional(),
  seed: z.number().optional(),
  colorA: z.string().optional(),
  colorB: z.string().optional()
});

export const clipLutEffect = z.object({
  id: z.string(),
  type: z.literal("lut"),
  enabled: z.boolean(),
  cube: z.string().min(1),
  intensity: z.number().min(0).max(1).optional()
});

/** One control point of a tone curve. Both axes are normalized 0..1. */
export const curvePoint = z.object({ x: z.number(), y: z.number() });
export type CurvePoint = z.infer<typeof curvePoint>;

export const clipGlowEffect = z.object({
  id: z.string(),
  type: z.literal("glow"),
  enabled: z.boolean(),
  radius: z.number(),
  intensity: z.number(),
  color: z.string().optional()
});

export const clipDropShadowEffect = z.object({
  id: z.string(),
  type: z.literal("dropShadow"),
  enabled: z.boolean(),
  offsetX: z.number(),
  offsetY: z.number(),
  blur: z.number(),
  color: z.string(),
  opacity: z.number().optional()
});

export const clipVignetteEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(),
  type: z.literal("vignette"),
  enabled: z.boolean(),
  amount: z.number(),
  softness: z.number(),
  /** Absent means the shader's own default. Mirrors ClipVignetteEffect.radius. */
  radius: z.number().optional(),
  centerX: z.number().min(0).max(1).optional(),
  centerY: z.number().min(0).max(1).optional(),
  roundness: z.number().min(-1).max(1).optional()
});

export const clipSharpenEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(),
  type: z.literal("sharpen"),
  enabled: z.boolean(),
  amount: z.number(),
  radius: z.number().optional(),
  /** Absent means the shader's own default. Mirrors ClipSharpenEffect.threshold. */
  threshold: z.number().optional()
});

export const clipChromaKeyEffect = z.object({
  id: z.string(),
  type: z.literal("chromaKey"),
  enabled: z.boolean(),
  color: z.string(),
  tolerance: z.number(),
  softness: z.number(),
  spill: z.number().optional()
});

export const clipCurvesEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(),
  type: z.literal("curves"),
  enabled: z.boolean(),
  master: z.array(curvePoint),
  r: z.array(curvePoint).optional(),
  g: z.array(curvePoint).optional(),
  b: z.array(curvePoint).optional()
});

export const clipLevelsEffect = z.object({
  id: z.string(),
  type: z.literal("levels"),
  enabled: z.boolean(),
  inBlack: z.number(),
  inWhite: z.number(),
  gamma: z.number(),
  outBlack: z.number(),
  outWhite: z.number()
});

const rgbTriple = z.tuple([z.number(), z.number(), z.number()]);

export const clipLiftGammaGainEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(),
  type: z.literal("liftGammaGain"),
  enabled: z.boolean(),
  lift: rgbTriple,
  gamma: rgbTriple,
  gain: rgbTriple
});

/** Mirrors ClipGrainEffect. Absent knobs mean `filters.grain@2`'s own defaults. */
export const clipGrainEffect = z.object({
  id: z.string(),
  type: z.literal("grain"),
  enabled: z.boolean(),
  amount: z.number(),
  size: z.number().optional(),
  colorAmount: z.number().optional(),
  roughness: z.number().min(0).max(1).optional(),
  softness: z.number().min(0).max(1).optional(),
  animate: z.boolean().optional(),
  seed: z.number().optional()
});

/**
 * The clip effect chain. Without the members below Zod drops any effect whose
 * type it does not carry on every PATCH, so a graded clip loses that step of
 * its chain on the next save.
 */
export const secondaryCurvePoints = z.array(z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1)})).max(256);
export const clipDenoiseEffect = z.object({
  id: z.string(), type: z.literal("denoise"), enabled: z.boolean(),
  lumaStrength: z.number().min(0).max(1).optional(), chromaStrength: z.number().min(0).max(1).optional(),
  temporalStrength: z.number().min(0).max(1).optional(), radius: z.number().int().min(1).max(4).optional()
});
export const clipStabilizeAnalysis = z.object({
  version: z.literal(1), kind: z.literal("stabilize"),
  source: z.object({assetId: z.string(), mediaPath: z.string()}),
  rangeStartMs: z.number().min(0), rangeEndMs: z.number().min(0),
  windowMs: z.number().min(0).max(2000), frameRate: z.number().positive().max(240),
  width: z.number().int().positive().max(32768), height: z.number().int().positive().max(32768),
  requiredZoom: z.number().min(1).max(10), trackedFrames: z.number().int().min(0).max(18000),
  samples: z.array(z.object({timeMs: z.number().min(0), x: z.number().min(-2000).max(2000),
    y: z.number().min(-2000).max(2000), angle: z.number().min(-600).max(600), scale: z.number().min(0.000001).max(1000000)})).min(1).max(18000)
}).refine(data => data.rangeEndMs >= data.rangeStartMs && data.trackedFrames < data.samples.length && data.samples.every((sample, index) =>
  index === 0 ? sample.timeMs <= data.rangeStartMs + 1e-6 : sample.timeMs > data.samples[index - 1]!.timeMs),
"Motion samples must have ascending source times, cover the range start and bound the tracked frame count.");
export const clipStabilizeEffect = z.object({
  id: z.string(), type: z.literal("stabilize"), enabled: z.boolean(),
  strength: z.number().min(0).max(1).optional(), windowMs: z.number().min(0).max(2000).optional(),
  maxZoom: z.number().min(1).max(1.5).optional(), analysis: clipStabilizeAnalysis.optional()
});
export const clipDeflickerAnalysis = z.object({
  version: z.literal(1),
  source: z.object({assetId: z.string(), mediaPath: z.string()}),
  rangeStartMs: z.number().min(0), rangeEndMs: z.number().min(0),
  windowMs: z.number().min(0).max(2000), maxCorrection: z.number().min(0).max(3),
  frameRate: z.number().positive().max(240),
  samples: z.array(z.object({timeMs: z.number().min(0), stops: z.number().min(-3).max(3)})).min(1).max(18000)
}).refine(data => data.rangeEndMs >= data.rangeStartMs && data.samples.every((sample, index) =>
  Math.abs(sample.stops) <= data.maxCorrection + 1e-6 && (index === 0
    ? sample.timeMs <= data.rangeStartMs + 1e-6 : sample.timeMs > data.samples[index - 1]!.timeMs)),
"Analysis samples must have ascending source times, cover the range start and respect the correction limit.");
export const clipDeflickerEffect = z.object({
  id: z.string(), type: z.literal("deflicker"), enabled: z.boolean(),
  strength: z.number().min(0).max(1).optional(), windowMs: z.number().min(0).max(2000).optional(),
  maxCorrection: z.number().min(0).max(3).optional(), analysis: clipDeflickerAnalysis.optional()
});
export const clipDebandEffect = z.object({
  id: z.string(), type: z.literal("deband"), enabled: z.boolean(),
  strength: z.number().min(0).max(1).optional(), range: z.number().int().min(1).max(64).optional(),
  threshold: z.number().min(0).max(0.1).optional(), dither: z.number().min(0).max(1).optional()
});
export const clipSecondaryColorEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(), type: z.literal("secondaryColor"), enabled: z.boolean(),
  hueCenter: z.number().min(0).max(360).optional(),
  hueWidth: z.number().min(0).max(180).optional(),
  hueSoftness: z.number().min(0).max(180).optional(),
  rangeSoftness: z.number().min(0).max(1).optional(),
  saturationMin: z.number().min(0).max(1).optional(),
  saturationMax: z.number().min(0).max(1).optional(),
  lightnessMin: z.number().min(0).max(1).optional(),
  lightnessMax: z.number().min(0).max(1).optional(),
  hueShift: z.number().min(-180).max(180).optional(),
  saturation: z.number().min(0).max(4).optional(),
  lightness: z.number().min(-1).max(1).optional(),
  hueCurve: secondaryCurvePoints.optional(),
  saturationCurve: secondaryCurvePoints.optional(),
});

export const clipExposureEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(), type: z.literal("exposure"), enabled: z.boolean(),
  exposure: z.number().min(-5).max(5).optional(),
  rolloff: z.number().min(0).max(1).optional(),
  whites: z.number().min(-2).max(2).optional(),
  blacks: z.number().min(-1).max(1).optional()
});

export const clipHueSatCurvesEffect = z.object({
  masks: z.array(effectMask).optional(),
  id: z.string(), type: z.literal("hueSatCurves"), enabled: z.boolean(),
  hueVsSat: secondaryCurvePoints.optional(),
  hueVsHue: secondaryCurvePoints.optional(),
  hueVsLuma: secondaryCurvePoints.optional(),
  lumaVsSat: secondaryCurvePoints.optional(),
  satVsSat: secondaryCurvePoints.optional()
});

const knownClipEffect = z.discriminatedUnion("type", [
  clipDenoiseEffect,
  clipStabilizeEffect,
  clipDeflickerEffect,
  clipDebandEffect,
  clipSecondaryColorEffect,
  clipExposureEffect,
  clipHueSatCurvesEffect,
  clipColorEffect,
  clipBlurEffect,
  clipPixelateEffect,
  clipPosterizeEffect,
  clipDirectionalBlurEffect,
  clipLensDistortionEffect,
  clipStylizeEffect,
  clipGeneratorEffect,
  clipLutEffect,
  clipGlowEffect,
  clipDropShadowEffect,
  clipVignetteEffect,
  clipSharpenEffect,
  clipChromaKeyEffect,
  clipCurvesEffect,
  clipLevelsEffect,
  clipLiftGammaGainEffect,
  clipGrainEffect
]);

/**
 * Every effect `type` the members above spell out field by field. Exported as
 * a list for the same reason {@link KNOWN_TRANSITION_TYPE_LIST} is.
 */
export const KNOWN_CLIP_EFFECT_TYPE_LIST = [
  "denoise",
  "stabilize",
  "deflicker",
  "deband",
  "secondaryColor",
  "exposure",
  "hueSatCurves",
  "color",
  "blur",
  "pixelate",
  "posterize",
  "directionalBlur",
  "lensDistortion",
  "stylize",
  "generator",
  "lut",
  "glow",
  "dropShadow",
  "vignette",
  "sharpen",
  "chromaKey",
  "curves",
  "levels",
  "liftGammaGain",
  "grain"
] as const;
const KNOWN_CLIP_EFFECT_TYPES: ReadonlySet<string> = new Set(
  KNOWN_CLIP_EFFECT_TYPE_LIST
);

/**
 * An effect authored by a newer build (I2), same construction as
 * `forwardClipTransition`: the `refine` keeps this branch unreachable for a
 * type the members above claim, so their field validation is untouched, and
 * the parameters the newer build wrote ride through instead of being dropped
 * on the next save. `id` and `enabled` are required because the whole chain is
 * addressed and filtered by them.
 */
const forwardClipEffect = z.looseObject({
  id: z.string(),
  type: z.string().refine((type) => !KNOWN_CLIP_EFFECT_TYPES.has(type), {
    abort: true,
    error: (issue) =>
      `"${String(issue.input)}" is an effect type this build declares; it must match that type's own fields.`
  }),
  enabled: z.boolean()
});

export const clipEffect = z.union([knownClipEffect, forwardClipEffect]);
export type ClipEffect = z.infer<typeof clipEffect>;
/** The effects this build spells out field by field. */
export type KnownClipEffect = z.infer<typeof knownClipEffect>;
/** The catch-all an effect from a newer build lands in. */
export type UnknownClipEffect = z.infer<typeof forwardClipEffect>;

export const clipBindingKind = z.enum([
  "workflow",
  "text-to-image",
  "image-to-image",
  "text-to-video",
  "image-to-video",
  "text-to-music",
  "text-to-audio"
]);
export type ClipBindingKind = z.infer<typeof clipBindingKind>;

// ── Motion-design animations ─────────────────────────────────────────────────

/**
 * One keyframe of a baked custom-animation curve. `t` is normalized 0..1
 * within the animation window; `easing` names the segment ENDING at this
 * keyframe and is a plain string for the same forward compat as `preset`.
 *
 * On a `timeBase: "source"` curve the keyframe is placed by `sourceMs` — an
 * absolute time in the media — and `t` is derived from it, which is why `t`
 * defaults rather than being required there.
 */
export const animationKeyframe = z.object({
  t: z.number().default(0),
  value: z.number(),
  easing: z.string().optional(),
  /**
   * Absolute source-media time in ms. Required on every keyframe of a
   * source-anchored curve (non-negative and non-decreasing along the curve,
   * enforced by `normalizeCustomCurves`); ignored on a clip-based one.
   */
  sourceMs: z.number().optional()
});
export type AnimationKeyframe = z.infer<typeof animationKeyframe>;

/**
 * One baked property curve. `property` is a plain string on the wire, so any
 * name parses. On a custom animation the compiler's gate
 * (`normalizeCustomCurves`) then refuses the whole list for a name outside
 * `ANIMATED_PROPERTIES`, and skips that animation. In `timelineClip.paramCurves`
 * any name is kept and the compiler never reads it.
 */
export const animationPropertyCurve = z.object({
  property: z.string(),
  /**
   * Bounded to `MAX_CUSTOM_KEYFRAMES` in
   * `packages/timeline/src/animation/custom.ts` — a curve the bake would refuse
   * must not be storable through the wire either. `packages/timeline` depends
   * on this package, so the two are pinned equal by
   * `packages/execution/tests/timeline-schema-bounds.test.ts` rather than by an
   * import.
   */
  keyframes: z.array(animationKeyframe).max(4096)
});
export type AnimationPropertyCurve = z.infer<typeof animationPropertyCurve>;

/**
 * A custom animation: curves produced by a JS body rather than by a shipped
 * preset. The body runs ONCE, host-side in the QuickJS sandbox, and its
 * keyframes are baked in here — so playback, export, and the headless
 * compositor sample identical curves and no renderer needs a JS engine.
 *
 * `scriptId`/`code` are provenance: they say what produced `curves` so the
 * editor can re-bake, and are never executed at render time.
 */
export const customClipAnimation = z.object({
  /** JS script document (`js_scripts` row) the curves were baked from. */
  scriptId: z.string().optional(),
  /** Inline body the curves were baked from. */
  code: z.string().optional(),
  /** ISO timestamp of the bake that produced `curves`. */
  bakedAt: z.string().optional(),
  /**
   * Clock the keyframes are placed on: `"clip"` (default) normalizes `t` over
   * the animation window, `"source"` places every keyframe at an absolute
   * `sourceMs` in the media so the motion tracks the footage through speed,
   * in-point and time remap — and a trim or split re-slices the curve instead
   * of stretching it.
   */
  timeBase: z.enum(["clip", "source"]).optional(),
  /** Bounded to `MAX_CUSTOM_CURVES`; see `animationPropertyCurve.keyframes`. */
  curves: z.array(animationPropertyCurve).max(16),
  /**
   * Required when a curve drives `wipeProgress`: direction and softness never
   * animate, so they ride here rather than on a curve.
   */
  mask: z.object({ direction: z.string(), softness: z.number() }).optional(),
  /**
   * What produced these curves when a hand edit did not — an audio bake, a
   * tracker. Provenance to re-bake from, never something to execute, so `kind`
   * is a plain string the way `preset` is.
   */
  bakedFrom: z
    .object({
      kind: z.string(),
      clipId: z.string().optional(),
      assetId: z.string().optional(),
      settings: z
        .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
        .optional()
    })
    .optional()
});
export type CustomClipAnimation = z.infer<typeof customClipAnimation>;

/**
 * What a fixed effect held when the native Effect Controls panel switched it
 * off. The clip's own fields stay at their identity meanwhile, so every renderer
 * draws the bypass without knowing about this field. Switching the effect on
 * writes these values back.
 */
export const clipBypassedFixedEffects = z.object({
  motion: z
    .object({
      transform: clipTransform.optional(),
      curves: z.array(animationPropertyCurve).max(16).optional()
    })
    .optional(),
  opacity: z
    .object({
      opacity: z.number().optional(),
      curves: z.array(animationPropertyCurve).max(16).optional()
    })
    .optional(),
  volume: z
    .object({
      volumeDb: z.number().optional(),
      curves: z.array(animationPropertyCurve).max(16).optional()
    })
    .optional()
});
export type ClipBypassedFixedEffects = z.infer<typeof clipBypassedFixedEffects>;

/**
 * `POST /api/timelines/animations/bake` — run a custom animation's JS body once
 * and get back the keyframes to store on the clip. Exactly one of `code` and
 * `script_id` names the body; the rest is the context the body reads off
 * `inputs` (see `buildCustomAnimationInputs` in `@nodetool-ai/timeline`).
 */
export const bakeCustomAnimationRequest = z
  .object({
    code: z.string().min(1).optional(),
    script_id: z.string().min(1).optional(),
    role: z.enum(["in", "out", "emphasis", "loop"]),
    duration_ms: z.number().positive(),
    clip_duration_ms: z.number().positive(),
    canvas: z.object({
      width: z.number().positive(),
      height: z.number().positive()
    }),
    params: z
      .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
      .optional(),
    stagger_count: z.number().int().nonnegative().optional(),
    sample_count: z.number().int().positive().optional()
  })
  .refine(
    (body) => (body.code === undefined) !== (body.script_id === undefined),
    { message: "Pass exactly one of `code` or `script_id`" }
  );
export type BakeCustomAnimationRequest = z.infer<
  typeof bakeCustomAnimationRequest
>;

export const bakeCustomAnimationResponse = z.object({
  ok: z.boolean(),
  /** Present only when `ok`. Store these under the animation's `custom`. */
  curves: z.array(animationPropertyCurve).optional(),
  mask: z.object({ direction: z.string(), softness: z.number() }).optional(),
  logs: z.array(z.string()),
  error: z.string().optional(),
  duration_ms: z.number()
});
export type BakeCustomAnimationResponse = z.infer<
  typeof bakeCustomAnimationResponse
>;

/**
 * One motion-design animation attached to a clip. `preset` and `easing` are
 * plain strings on the wire by design (forward compat): a document saved by a
 * newer client may carry ids this build doesn't know — they parse fine and are
 * skipped at compile time. Validation of preset/role is the engine's job, not
 * the schema's. Without this field on the clip schema Zod would strip
 * `animations` on every PATCH, silently losing motion on save.
 */
export const clipAnimation = z.object({
  id: z.string(),
  role: z.enum(["in", "out", "emphasis", "loop"]),
  preset: z.string(),
  /** A zero or negative window has no frames to fill. (`z.number()` already
   * refuses NaN and Infinity, so `delayMs` needs no bound of its own —
   * `packages/execution/tests/timeline-schema-bounds.test.ts` pins that.) */
  durationMs: z.number().positive(),
  delayMs: z.number().optional(),
  beat: z.object({
    index: z.number().int().min(1),
    scope: z.enum(["clip", "sequence"]),
    offsetMs: z.number().optional()
  }).optional(),
  easing: z.string().optional(),
  enabled: z.boolean().optional(),
  params: z
    .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
    .optional(),
  /** Baked curves for a `"custom"` preset animation. Without this field Zod
   * strips it on every PATCH, silently reverting custom motion to nothing on
   * save. */
  custom: customClipAnimation.optional(),
  styleTracks: z.array(z.object({
    target: z.string().min(1),
    keyframes: z.array(z.object({
      t: z.number().min(0).max(1),
      value: z.union([z.number(), z.string()]),
      easing: z.string().optional()
    })).min(2).max(4096)
  })).max(32).optional(),
  textAnimator: z.union([
    z.object({
      kind: z.literal("ticker"),
      from: z.number(),
      to: z.number(),
      decimals: z.number().int().min(0).max(6).optional(),
      padTo: z.number().int().min(0).max(32).optional(),
      groupSeparator: z.string().min(1).max(4).optional(),
      prefix: z.string().optional(),
      suffix: z.string().optional()
    }),
    z.object({
      kind: z.literal("scramble"),
      charset: z.string().min(1).max(128).optional(),
      seed: z.number().optional()
    })
  ]).optional(),
  /** Per-unit stagger on a text clip's animation. `unit` is a plain string on
   * the wire (word, character and line are implemented; unknown units compile un-staggered)
   * for the same forward compat as `preset`. Without this field Zod strips it
   * on every PATCH, silently flattening staggered titles into block motion. */
  stagger: z
    .object({
      unit: z.string(),
      offsetMs: z.number(),
      from: z.enum(["start", "end", "center"]).optional()
    })
    .optional(),
  caret: z.object({
    color: z.string(),
    widthPx: z.number().positive(),
    blinkPeriodMs: z.number().positive()
  }).optional()
});
export type ClipAnimation = z.infer<typeof clipAnimation>;

/**
 * How a shape or a text run is filled. Stop offsets are normalized 0..1, so a
 * fill is independent of the shape's size.
 */
export const shapeFill = z.discriminatedUnion("type", [
  z.object({ type: z.literal("solid"), color: z.string() }),
  z.object({
    type: z.literal("linear"),
    angle: z.number(),
    stops: z.array(z.object({ offset: z.number(), color: z.string() }))
  }),
  z.object({
    type: z.literal("radial"),
    stops: z.array(z.object({ offset: z.number(), color: z.string() }))
  })
]);
export type ShapeFill = z.infer<typeof shapeFill>;

export const clipTextStyle = z.object({
  text: z.string(),
  path: z.string().optional(),
  fontFamily: z.string().optional(),
  fontSizePx: z.number(),
  fontWeight: z.number().optional(),
  color: z.string(),
  align: z.enum(["left", "center", "right"]).optional(),
  maxWidthFrac: z.number().optional(),
  /** Every field below is styling the rasterizer reads. Without them Zod
   * strips the styling on every PATCH, so a stroked, shadowed or backed title
   * reverts to plain fill on the next save. */
  fontStyle: z.string().optional(),
  letterSpacingPx: z.number().optional(),
  lineHeight: z.number().optional(),
  verticalAlign: z.string().optional(),
  strikethrough: z.boolean().optional(),
  stroke: z.object({ color: z.string(), widthPx: z.number() }).optional(),
  shadow: z
    .object({
      color: z.string(),
      blurPx: z.number(),
      offsetX: z.number(),
      offsetY: z.number()
    })
    .optional(),
  background: z
    .object({
      color: z.string(),
      paddingPx: z.number(),
      radiusPx: z.number().optional()
    })
    .optional(),
  fill: shapeFill.optional()
});
export type ClipTextStyle = z.infer<typeof clipTextStyle>;

export const clipShapeStyle = z.object({
  /** A plain string for forward compat (I2): a kind a newer build authored
   * parses and is skipped at render time — the geometry builder returns no
   * outline and the validator reports `unknown_shape_kind` — rather than
   * failing the whole document. */
  kind: z.string(),
  fill: z.union([z.string(), shapeFill]).optional(),
  stroke: z.string().optional(),
  strokeWidthPx: z.number().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  x2: z.number().optional(),
  y2: z.number().optional(),
  /** Every field below is authored geometry. Without them Zod strips the
   * geometry on every PATCH, so a path, gradient, dash or trim reverts to a
   * plain filled box on the next save. */
  d: z.string().optional(),
  sides: z.number().optional(),
  innerRadius: z.number().optional(),
  cornerRadius: z.number().optional(),
  fillStyle: shapeFill.optional(),
  dash: z.array(z.number()).optional(),
  lineCap: z.string().optional(),
  lineJoin: z.string().optional(),
  trimStart: z.number().optional(),
  trimEnd: z.number().optional()
});
export type ClipShapeStyle = z.infer<typeof clipShapeStyle>;

/**
 * How a `model3d` clip frames its glTF. `orbit` frames the model's bounding
 * sphere in the vocabulary `nodetool.model3d.RenderToImage`, the Blender bake
 * and the model editor's pose already share; `scene` uses a camera the glTF
 * itself declares and ignores the orbit terms. `free` places the camera in
 * world space by `position`, `target`, `rollDeg` and `fovDeg`, with no fit.
 */
export const clipModel3DCamera = z.object({
  mode: z.enum(["orbit", "scene", "free"]),
  azimuthDeg: z.number(),
  elevationDeg: z.number(),
  fovDeg: z.number(),
  /** Distance multiplier on the auto-framed fit: above 1 moves closer. */
  zoom: z.number(),
  /** Look-at offset from the bounding-sphere center, in world units. */
  targetOffset: z.tuple([z.number(), z.number(), z.number()]).optional(),
  /** `scene` mode: the glTF camera's name; the first camera when absent. */
  sceneCameraName: z.string().optional(),
  /** `free` mode: the camera eye in glTF world units. */
  position: z.tuple([z.number(), z.number(), z.number()]).optional(),
  /** `free` mode: the look-at point in glTF world units. */
  target: z.tuple([z.number(), z.number(), z.number()]).optional(),
  /**
   * `free` mode: roll around the view axis in degrees. Positive turns the
   * horizon clockwise in the picture.
   */
  rollDeg: z.number().optional()
});
export type ClipModel3DCamera = z.infer<typeof clipModel3DCamera>;

/** Which glTF animation a `model3d` clip plays, and how. */
export const clipModel3DAnimation = z.object({
  /** glTF animation name; every animation plays when absent. */
  clipName: z.string().optional(),
  loop: z.boolean(),
  /** Playback multiplier on top of the clip's own speed and time remap. */
  speed: z.number()
});
export type ClipModel3DAnimation = z.infer<typeof clipModel3DAnimation>;

/**
 * Everything a `model3d` clip adds on top of its glTF asset, which lives in
 * `currentAssetId` exactly the way an image clip keeps its image. Every field
 * below has to be listed here or Zod strips it on every PATCH, so a camera
 * pose, an animation choice or a finished bake would be lost on the next save.
 */
export const clipModel3DStyle = z.object({
  camera: clipModel3DCamera,
  animation: clipModel3DAnimation,
  lighting: z.enum(["studio", "soft", "flat"]),
  lightIntensity: z.number(),
  background: z.discriminatedUnion("transparent", [
    z.object({ transparent: z.literal(true) }),
    z.object({ transparent: z.literal(false), color: z.string() })
  ]),
  /**
   * A Blender render of this clip at a given style. The scene model plays it
   * as video while `dependencyHash` matches the live style; a style edit makes
   * it stale and the live 3D layer draws again.
   */
  bake: z.object({ assetId: z.string(), dependencyHash: z.string() }).optional(),
  /**
   * A grey render of the clip's span, the reference video a video model
   * follows when a linked storyboard shot is generated. Without this field
   * Zod strips it on every PATCH and the reference is rendered again.
   */
  reference: z
    .object({
      assetId: z.string(),
      dependencyHash: z.string(),
      pass: z.enum(["clay", "depth", "normal"]),
      assetRevision: z.string().optional()
    })
    .optional()
});
export type ClipModel3DStyle = z.infer<typeof clipModel3DStyle>;

/**
 * The part of the source a clip keeps, as the fraction of each edge dropped.
 * Mirrors ClipCrop: a crop reframes (the kept rectangle becomes the picture and
 * is re-fit to the canvas), where `clipMask` with `kind: "rect"` hides part of
 * a layer that stays put.
 */
export const clipCrop = z.object({
  left: z.number(),
  right: z.number(),
  top: z.number(),
  bottom: z.number()
});
export type ClipCrop = z.infer<typeof clipCrop>;

/**
 * Shape mask on one clip, in the layer's own normalized 0..1 space. `kind` is
 * a plain string for forward compat: an unknown kind parses and is skipped at
 * render time rather than failing the document.
 */
export const clipMask = z.object({
  kind: z.string(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  radiusPx: z.number().nonnegative().optional(),
  d: z.string().optional(),
  featherPx: z.number().optional(),
  invert: z.boolean().optional()
});
export type ClipMask = z.infer<typeof clipMask>;

/** Track matte: another clip's alpha or luma drives this layer's alpha. */
export const clipMatte = z.object({
  sourceClipId: z.string(),
  mode: z.string(),
  invert: z.boolean().optional()
});
export type ClipMatte = z.infer<typeof clipMatte>;

const generatedMatteSettings = z.record(
  z.string(),
  z.union([z.number(), z.string(), z.boolean()])
);

/**
 * A matte generated from the clip's own source and carried on that clip (D2),
 * so a trim, a split or a move keeps it aligned with no second clip to sync.
 * The asset is a luma mask video cut from `sourceAssetId` frame for frame.
 */
export const clipGeneratedMatte = z.object({
  assetId: z.string(),
  sourceAssetId: z.string(),
  sourceRange: z.object({ fromMs: z.number(), toMs: z.number() }),
  settings: generatedMatteSettings,
  invert: z.boolean().optional(),
  strength: z.number().optional(),
  featherPx: z.number().optional(),
  versions: z
    .array(
      z.object({
        assetId: z.string(),
        sourceAssetId: z.string(),
        createdAt: z.string(),
        jobId: z.string().optional(),
        settings: generatedMatteSettings
      })
    )
    .optional(),
  status: z.enum(["ready", "generating", "failed"]).optional(),
  error: z.string().optional()
});
export type ClipGeneratedMatte = z.infer<typeof clipGeneratedMatte>;

/**
 * One sample of a subject/object track (P0 AI Video, Phase 2), anchored to
 * the tracked clip's own source clock. Mirrors `MediaTrackSample` in
 * `@nodetool-ai/timeline`.
 */
export const mediaTrackSample = z.object({
  sourceMs: z.number(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  rotation: z.number().optional(),
  quad: z
    .tuple([
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number()
    ])
    .optional(),
  maskAssetId: z.string().optional(),
  confidence: z.number().optional()
});
export type MediaTrackSample = z.infer<typeof mediaTrackSample>;

/**
 * A subject/object track: document-level, `clipId`-owned samples of one
 * subject moving through one clip's source (P0 AI Video, Phase 2). Mirrors
 * `MediaTrack` in `@nodetool-ai/timeline`.
 */
export const mediaTrack = z.object({
  id: z.string(),
  clipId: z.string(),
  sourceAssetId: z.string(),
  name: z.string(),
  kind: z.enum(["point", "box", "quad", "mask"]),
  sourceStartMs: z.number(),
  sourceEndMs: z.number(),
  samples: z.array(mediaTrackSample),
  confidence: z.number().optional(),
  status: z.enum(["ready", "generating", "stale", "failed"]),
  provenance: z
    .object({
      provider: z.string().optional(),
      model: z.string().optional(),
      settings: z.record(z.string(), z.unknown()).optional()
    })
    .optional()
});
export type MediaTrack = z.infer<typeof mediaTrack>;

/**
 * A clip following a `MediaTrack` (P0 AI Video, Phase 2). Only
 * `"position"`/`"position_scale"` are live in the scene model today. Smart
 * Reframe uses `clipReframe` rather than this binding so manual source-time
 * corrections remain first-class; the other modes stay reserved.
 */
export const trackBinding = z.object({
  trackId: z.string(),
  mode: z.enum([
    "position",
    "position_scale",
    "transform",
    "mask",
    "effect_region",
    "reframe"
  ]),
  offset: z.object({ x: z.number(), y: z.number() }).optional(),
  scale: z.number().optional(),
  rotationOffset: z.number().optional(),
  smoothing: z.number().optional()
});
export type TrackBinding = z.infer<typeof trackBinding>;

export const reframeSample = z.object({
  sourceMs: z.number(),
  x: z.number(),
  y: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  confidence: z.number().optional()
});
export type ReframeSample = z.infer<typeof reframeSample>;

export const reframeKeyframe = z.object({
  sourceMs: z.number(),
  x: z.number(),
  y: z.number(),
  zoom: z.number().optional()
});
export type ReframeKeyframe = z.infer<typeof reframeKeyframe>;

export const clipReframe = z.object({
  mode: z.enum(["center", "auto", "track"]),
  trackId: z.string().optional(),
  safeMargin: z.number().optional(),
  smoothing: z.number().optional(),
  samples: z.array(reframeSample).optional(),
  keyframes: z.array(reframeKeyframe).optional(),
  sourceAssetId: z.string().optional(),
  sourceWidth: z.number().positive().optional(),
  sourceHeight: z.number().positive().optional()
});
export type ClipReframe = z.infer<typeof clipReframe>;

/**
 * Retimes a clip's source. `t` is normalized 0..1 over the clip's window and
 * must ascend; `sourceMs` may descend, which is reverse playback.
 */
export const clipTimeRemap = z.object({
  keyframes: z.array(
    z.object({
      t: z.number(),
      sourceMs: z.number(),
      easing: z.string().optional()
    })
  )
});
export type ClipTimeRemap = z.infer<typeof clipTimeRemap>;

/**
 * What a clip's sound is, so loudness targets and ducking can treat it by kind.
 * It does not change playback by itself.
 */
export const clipAudioRole = z.enum(["dialogue", "music", "sfx", "ambience"]);
export type ClipAudioRole = z.infer<typeof clipAudioRole>;

export const timelineClip = z.object({
  id: z.string(),
  trackId: z.string(),
  name: z.string(),
  startMs: z.number(),
  durationMs: z.number(),
  inPointMs: z.number().optional(),
  outPointMs: z.number().optional(),
  /** Region loop: the window `[inPointMs, inPointMs + loopLengthMs)` repeats until `durationMs`. */
  loopLengthMs: z.number().positive().optional(),
  /** Non-destructive midi region parameters (CE6). */
  transpose: z.number().int().min(-48).max(48).optional(),
  velocityOffset: z.number().int().min(-127).max(127).optional(),
  quantize: z
    .object({
      grid: z.enum(["1/4", "1/8", "1/16", "1/32", "1/8T", "1/16T"]),
      strength: z.number().min(0).max(100)
    })
    .optional(),
  /** `"group"` carries no media: it is a transform parent children name with
   * `parentId`. `"adjustment"` carries none either: its effects treat the
   * composite of the layers drawn beneath it. Without them here Zod fails a
   * document containing either. */
  mediaType: z.enum([
    "image",
    "video",
    "audio",
    "overlay",
    "text",
    "shape",
    "model3d",
    "group",
    "adjustment",
    "midi"
  ]),
  sourceType: z.enum(["imported", "generated"]),
  bindingKind: clipBindingKind.optional(),
  workflowId: z.string().optional(),
  selectedOutputNodeId: z.string().optional(),
  paramOverrides: z.record(z.string(), z.unknown()).optional(),
  prompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  /** TTS voice id for `text-to-audio` direct-gen clips. */
  voice: z.string().optional(),
  sourceClipId: z.string().nullable().optional(),
  /** Shared id linking a video clip to its auto-extracted audio clip so they
   * move/trim together. Without this field Zod strips it on every PATCH, so
   * autosave/reload silently breaks the link. */
  linkId: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  /** Direct-gen target aspect ratio ("16:9") and resolution tier ("720p"),
   * both written by the direct-gen clip panel. Without these fields Zod strips
   * them on every PATCH, so a clip re-generates at the provider default rather
   * than at the size the user picked. */
  aspectRatio: z.string().optional(),
  resolution: z.string().optional(),
  /** Direct-gen video references: image assets, then entities. */
  referenceImageIds: z.array(z.string()).optional(),
  referenceEntityIds: z.array(z.string()).optional(),
  strength: z.number().optional(),
  numInferenceSteps: z.number().optional(),
  seed: z.number().optional(),
  dependencyHash: z.string().optional(),
  lastGeneratedHash: z.string().optional(),
  currentAssetId: z.string().optional(),
  /** Read-only convenience alias for the active take's id (P0 AI Video, PRD
   * § 8.10). Without this field Zod strips it on every PATCH. */
  activeTakeId: z.string().optional(),
  thumbnailAssetId: z.string().optional(),
  waveformAssetId: z.string().optional(),
  /** Storyboard provenance (assemble bridge). Without these fields Zod
   * strips them on every PATCH, breaking shot→clip revision round-trips. */
  storyboardBoardId: z.string().optional(),
  storyboardShotId: z.string().optional(),
  storyboardElementId: z.string().optional(),
  storyboardElementRole: z.string().optional(),
  storyboardMaterializationBaseline: z.string().optional(),
  /** Script provenance (script→timeline assemble bridge). Without these
   * fields Zod strips them on every PATCH, breaking line→clip re-voice
   * round-trips. */
  scriptId: z.string().optional(),
  scriptLineId: z.string().optional(),
  /** The `setup.beats` entry this clip was generated from (PRD § 8.5). Without
   * it the plan behind a finished timeline is unreadable after one save. */
  beatId: z.string().optional(),
  status: z.enum([
    "draft",
    "queued",
    "generating",
    "generated",
    "stale",
    "failed",
    "locked",
    "missing"
  ]),
  locked: z.boolean(),
  muted: z.boolean().optional(),
  hidden: z.boolean().optional(),
  versions: z.array(clipVersion),
  opacity: z.number().optional(),
  blendMode: blendModeEnum.optional(),
  speedMultiplier: z.number().optional(),
  speedBaked: z.boolean().optional(),
  volumeDb: z.number().optional(),
  fadeInMs: z.number().optional(),
  fadeOutMs: z.number().optional(),
  fadeInShape: clipFadeShapeEnum.optional(),
  fadeOutShape: clipFadeShapeEnum.optional(),
  /** Without this field Zod strips a clip's audio effects on every PATCH. */
  audioEffects: z.array(clipAudioEffect).optional(),
  audioRole: clipAudioRole.optional(),
  /** Without this field Zod strips it on every PATCH and a switched-off effect
   * loses the values it would come back with. */
  bypassedFixedEffects: clipBypassedFixedEffects.optional(),
  transform: clipTransform.optional(),
  layout: clipLayout.optional(),
  flexItem: clipFlexItem.optional(),
  repeater: clipRepeater.optional(),
  motionBlur: z.object({ samplesPerFrame: z.number().int().min(1).max(32), shutterAngle: z.number().min(0).max(360) }).optional(),
  steppedTime: z.object({ fps: z.number().positive() }).optional(),
  temporalEcho: z.object({ copies: z.number().int().min(1).max(32), intervalMs: z.number().positive(), opacityDecay: z.number().min(0).max(1) }).optional(),
  borderRadius: z.number().optional(),
  /** Without this field Zod strips it on every PATCH and a cropped clip
   * reverts to its full frame on the next save. */
  crop: clipCrop.optional(),
  effects: z.array(clipEffect).optional(),
  transitionIn: clipTransition.optional(),
  textStyle: clipTextStyle.optional(),
  shapeStyle: clipShapeStyle.optional(),
  /** Camera, animation and look for a `model3d` clip; the glTF itself is the
   * clip's asset. Without this field Zod strips it on every PATCH, so a posed,
   * lit and baked 3D clip reverts to nothing on the next save. */
  model3dStyle: clipModel3DStyle.optional(),
  /** Word-level caption data; present only on caption clips. Without this
   * field Zod strips it on every PATCH, so autosave erases captions. */
  caption: clipCaption.optional(),
  /** Speaker label for transcript clips. Without this field Zod strips it on
   * every PATCH, so autosave erases the speaker. */
  speaker: z.string().optional(),
  /** Paragraph grouping id for transcript clips. Without this field Zod strips
   * it on every PATCH, so autosave silently breaks paragraph grouping. */
  paragraphId: z.string().optional(),
  /** CSS colour of the clip's label, set in the native timeline. Without this
   * field Zod strips it on every PATCH, so autosave erases the label. */
  labelColor: z.string().optional(),
  /** Motion-design animations. Without this field Zod strips it on every
   * PATCH, so autosave erases animations. */
  animations: z.array(clipAnimation).optional(),
  /**
   * Keys for parameters with no animated channel: `volumeDb`, the crop edges,
   * `borderRadius`, `perspective`, `depthPx` and `effect:<effectId>:<param>`.
   * One curve per name, with `t` normalized over the clip like a hand-set
   * keyframe. The native editor reads them. Other readers keep the field and
   * draw the static values, and a name no reader knows is kept and ignored.
   * Bounded to `MAX_PARAM_CURVES`; see `animationPropertyCurve.keyframes`.
   */
  paramCurves: z.array(animationPropertyCurve).max(256).optional(),
  animationLinks: z.array(z.union([
    z.object({
      target: z.enum(["positionX", "positionY", "scale", "rotation", "opacity"]),
      sourceClipId: z.string(),
      source: z.enum(["positionX", "positionY", "scale", "rotation", "opacity"]),
      timeOffsetMs: z.number().optional(),
      loop: z.boolean().optional(),
      scale: z.number().optional(),
      offset: z.number().optional()
    }),
    z.object({
      target: z.enum(["positionX", "positionY", "scale", "rotation", "opacity"]),
      kind: z.literal("wiggle"),
      amplitude: z.number(),
      amplitudeKeyframes: z.array(z.object({ timeMs: z.number().nonnegative(), value: z.number() })).optional(),
      frequencyHz: z.number().nonnegative(),
      seed: z.number().optional()
    })
  ])).max(32).optional(),
  /** Group this clip is parented to. Without this field Zod strips it on every
   * PATCH, so autosave unparents every child of a group. */
  parentId: z.string().optional(),
  /** The scene name this group is the root of, on a scene group `v.scene()`
   * built. Without this field Zod strips it on every PATCH, so a code-backed
   * timeline's next rebake could no longer tell this scene apart from a hand
   * edit. */
  sourceScene: z.string().optional(),
  /** Shape mask. Without this field Zod strips it on every PATCH, so a masked
   * layer reverts to its full rectangle on the next save. */
  mask: clipMask.optional(),
  /** Track matte. Without this field Zod strips it on every PATCH, so the
   * matted layer reverts to opaque on the next save. */
  matte: clipMatte.optional(),
  /** Matte generated from the clip's own source. Without this field Zod strips
   * it on every PATCH, so a cut-out subject reverts to its full frame on the
   * next save and the generation has to be paid for again. */
  generatedMatte: clipGeneratedMatte.optional(),
  /** Follows a subject/object track (P0 AI Video, Phase 2). Without this
   * field Zod strips it on every PATCH, so a text/shape clip following a
   * tracked subject reverts to static on the next save. */
  trackBinding: trackBinding.optional(),
  /** Source-time Smart Reframe state. Without this field Zod strips the
   * framing path and manual corrections on every PATCH. */
  reframe: clipReframe.optional(),
  /** Time remap. Without this field Zod strips it on every PATCH, so a
   * retimed or reversed clip plays back at its plain rate after one save. */
  timeRemap: clipTimeRemap.optional(),
  /** Composition provenance stamped by `insert_composition`. Without these
   * fields Zod strips them on every PATCH, so an instantiated composition
   * loses the link to its template and its parameter values. */
  compositionId: z.string().optional(),
  compositionParams: z
    .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
    .optional(),
  /** Notes carried inline by a `midi` clip, in content ticks. Without this
   * field Zod strips it on every PATCH, so autosave erases the performance. */
  notes: z.array(midiNote).max(MIDI_MAX_NOTES_PER_CLIP).optional(),
  /** Controller lanes of a `midi` clip. Stripped on PATCH without this field. */
  controllers: midiControllerLanes.optional(),
  /** Arp, chord comping or scale snapping of a `midi` clip. Without this
   * field Zod strips it on every PATCH. */
  harmony: clipHarmony.optional(),
  /** Step Sequencer pattern (SQ1, D71). Mutually exclusive with stored `notes`. */
  pattern: stepPattern.optional(),
  /** Phase offset in content ticks for split/left-trimmed pattern regions (D87). */
  patternPhaseTicks: z.number().int().min(0).optional(),
  /** Per-row cycle state preserved across unrolled loop repeats (SQ13, SQ25). */
  patternRowCycles: z
    .record(
      z.string(),
      z.object({
        cycleOffset: z.number().int().min(0),
        lastCycle: z.number().int().min(0).optional(),
        wanderPos: z.number().int().min(0).optional()
      })
    )
    .optional()
}).superRefine((clip, ctx) => {
  if (clip.pattern !== undefined && clip.notes !== undefined) {
    const label = clip.name || clip.id;
    ctx.addIssue({
      code: "custom",
      path: ["notes"],
      message: `Clip "${label}" (${clip.id}) cannot hold both \`pattern\` and stored \`notes\`.`
    });
  }
});
export type TimelineClip = z.infer<typeof timelineClip>;

// ── Guided setup (PRD § 8.5) ─────────────────────────────────────────────────

/**
 * Where a sequence sits in the guided video flow. A sequence built before the
 * flow existed carries no `setup` at all and opens straight in the editor, so
 * there is no `"done"` default to write anywhere — absence is the signal.
 */
export const timelineSetupStage = z.enum([
  "idea",
  "format",
  "review",
  "look",
  "done"
]);
export type TimelineSetupStage = z.infer<typeof timelineSetupStage>;

/**
 * One beat of the plan: the cheap, editable text the creator reviews before
 * anything is spent (D4). `clip_id` is written at generate time, which is what
 * lets the finished timeline be read back as the plan that produced it.
 */
export const timelineBeat = z
  .object({
    id: z.string(),
    prompt: z.string(),
    duration_ms: z.number(),
    /** How this beat opens against the one before it, e.g. "crossfade". */
    transition: z.string().optional(),
    /** The line spoken over this beat. Absent or empty means no voiceover. */
    voiceover: z.string().optional(),
    music: z.boolean().optional(),
    clip_id: z.string().optional(),
    /** Imported source footage this beat edits instead of replacing. */
    source_clip_id: z.string().optional(),
    /** Optional production requirements reviewed before generation. */
    production: productionRequirement.optional()
  })
  .passthrough();
export type TimelineBeat = z.infer<typeof timelineBeat>;

/**
 * The flow's state, on the document the flow produces (D19). Loose, like the
 * beat: the field travels through the editor, autosave and version history
 * untouched, so a client that knows more about it than this schema does keeps
 * what it wrote.
 */
export const timelineSetup = z
  .object({
    stage: timelineSetupStage,
    brief: z.string(),
    /** The format card's id, e.g. "social-9x16". */
    format: z.string().optional(),
    /**
     * Whether the cut gets a voiceover. Absent means the creator has not said,
     * so the beats' own lines decide. `false` is a deliberate "no voiceover",
     * which the lines cannot express: reading it off them would make silence
     * indistinguishable from an unwritten line, and writing it by clearing
     * them would throw the creator's words away (PRD § 8.3).
     */
    voiceover: z.boolean().optional(),
    /** Optional shared product, audience, and reference context. */
    creative_context: creativeContext.optional(),
    /** Fingerprint of the reviewed production requirements. */
    production_review_fingerprint: z.string().optional(),
    /** Model and voice intent owned by this draft, seeded from preferences once. */
    generation_settings: z
      .object({
        video: z.object({ provider: z.string(), model: z.string() }).optional(),
        voice: z
          .object({
            provider: z.string(),
            model: z.string(),
            voice: z.string()
          })
          .optional()
      })
      .optional(),
    /** Durable destinations and request identities saved before paid dispatch. */
    prepared_generation: z
      .object({
        batch_id: z.string(),
        /** Immutable generation inputs this batch was prepared from. */
        fingerprint: z.string(),
        status: z.enum(["unsubmitted", "prepared", "submitted"]),
        requests: z.array(
          z.object({
            clip_id: z.string(),
            request_id: z.string(),
            kind: z.enum(["video", "voiceover", "music"]),
            beat_id: z.string().optional(),
            variation_index: z.number().int().positive().optional()
          })
        )
      })
      .optional(),
    beats: z.array(timelineBeat).optional(),
    /**
     * The language model that drafts the beats. Absent means the flow picks
     * one: the curated NodeTool director when this server can serve it, and
     * otherwise the first model a configured provider reports. Stored so the
     * creator's pick survives a reload and so a re-plan runs on the same
     * model the estimate was shown for.
     */
    directorModel: z
      .object({
        id: z.string(),
        provider: z.string(),
        name: z.string().optional()
      })
      .optional()
  })
  .passthrough();
export type TimelineSetup = z.infer<typeof timelineSetup>;

/**
 * A timeline's authoring code and the scene hashes its last bake recorded.
 * See `TimelineSource` in `@nodetool-ai/timeline`.
 */
export const timelineSource = z.object({
  lang: z.literal("js"),
  code: z.string(),
  bakedAt: z.string(),
  scenes: z.record(
    z.string(),
    z.object({ groupId: z.string(), hash: z.string() })
  )
});
export type TimelineSource = z.infer<typeof timelineSource>;

export const timelineDocument = z.object({
  workingColorSpaceVersion: z.number().int().positive().optional(),
  /** Show timecode as drop-frame at 29.97, 59.94 and 119.88 fps. Display only. */
  dropFrame: z.boolean().optional(),
  tracks: z.array(timelineTrack),
  trackFolders: z.array(timelineTrackFolder).optional(),
  clips: z.array(timelineClip),
  markers: z.array(timelineMarker),
  storyboardMaterializations: z.array(z.object({ boardId: z.string(), elementKeys: z.array(z.string()), stage: z.enum(["layout", "finished"]).optional() })).optional(),
  transcript: z.array(transcriptLine).optional(),
  scriptEnabled: z.boolean().optional(),
  /** Constant tempo the midi clips are read against. Without this field Zod
   * strips it on every PATCH, so the document falls back to 120 BPM and every
   * midi clip plays at the wrong speed after one save. */
  tempo: timelineTempo.optional(),
  /** The mix bus. Without this field Zod strips it on every PATCH, so the
   * master fader and its effects reset on the first save. */
  master: timelineMasterChannel.optional(),
  /** Marks a music project. Without this field Zod strips it on every PATCH,
   * so the sequence reopens without its music layout and prompt history. */
  music: timelineMusic.optional(),
  /** Guided-setup state. Absent on every sequence not built through the flow. */
  setup: timelineSetup.optional(),
  /** Sequence this one was retargeted from. Without this field Zod strips it
   * on every PATCH and the lineage is lost on the first save. */
  templateId: z.string().nullable().optional(),
  /** The authoring code this timeline was baked from, and the scene hashes
   * the last bake recorded. Without this field Zod strips it on every PATCH,
   * so an editor save between bakes would silently detach the code. */
  source: timelineSource.nullable().optional(),
  /** Subject/object tracks (P0 AI Video, Phase 2). Without this field Zod
   * strips it on every PATCH, so a track and every clip following it are
   * lost on the next save. */
  mediaTracks: z.array(mediaTrack).optional(),
  camera2d: timelineCamera2d.nullable().optional()
});
export type TimelineDocument = z.infer<typeof timelineDocument>;

/** Read-only bundle shipped in the example timeline catalog. */
export const exampleTimelineBundle = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  fps: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationMs: z.number().int().positive(),
  videoUri: z.string(),
  posterUri: z.string(),
  document: timelineDocument
});
export type ExampleTimelineBundle = z.infer<typeof exampleTimelineBundle>;


export const exampleTimelineSummary = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  durationMs: z.number().int().positive(),
  fps: z.number().int().positive(),
  clipCount: z.number().int().nonnegative(),
  videoUri: z.string(),
  posterUri: z.string()
});
export type ExampleTimelineSummary = z.infer<typeof exampleTimelineSummary>;

export const installExampleTimelineInput = z.object({
  slug: z.string(),
  projectId: z.string().min(1).optional(),
  name: z.string().min(1).optional()
});

// ── Sequence response ────────────────────────────────────────────────────────

export const timelineSequenceResponse = z.object({
  workingColorSpaceVersion: z.number().int().positive().optional(),
  dropFrame: z.boolean().optional(),
  id: z.string(),
  projectId: z.string(),
  workflowId: z.string().optional(),
  name: z.string(),
  fps: z.number(),
  width: z.number(),
  height: z.number(),
  durationMs: z.number(),
  tracks: z.array(timelineTrack),
  trackFolders: z.array(timelineTrackFolder).optional(),
  clips: z.array(timelineClip),
  markers: z.array(timelineMarker),
  storyboardMaterializations: z.array(z.object({ boardId: z.string(), elementKeys: z.array(z.string()), stage: z.enum(["layout", "finished"]).optional() })).optional(),
  transcript: z.array(transcriptLine).optional(),
  scriptEnabled: z.boolean().optional(),
  /** Constant tempo, mirroring the document's. Without this field Zod strips
   * it from every read, so the editor loads a tempo-less sequence. */
  tempo: timelineTempo.optional(),
  /** The master channel, mirroring the document's. */
  master: timelineMasterChannel.optional(),
  /** Music project marker, mirroring the document's. */
  music: timelineMusic.optional(),
  setup: timelineSetup.optional(),
  /** Sequence this one was retargeted from, mirroring the document's. */
  templateId: z.string().nullable().optional(),
  /** The authoring code this timeline was baked from, mirroring the document's. */
  source: timelineSource.nullable().optional(),
  /** Subject/object tracks, mirroring the document's. */
  mediaTracks: z.array(mediaTrack).optional(),
  camera2d: timelineCamera2d.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** The schema version the stored revision was written in. See sync.ts. */
  schemaVersion: z.number().int().optional()
});
export type TimelineSequenceResponse = z.infer<typeof timelineSequenceResponse>;

// Minimal list item (id, name, updatedAt only)
export const timelineSequenceListItem = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  updatedAt: z.string()
});
export type TimelineSequenceListItem = z.infer<typeof timelineSequenceListItem>;

// ── create (POST /api/timeline) ──────────────────────────────────────────────

export const createTimelineInput = z.object({
  /**
   * Client-supplied id. The caller mints it so the sequence is addressable
   * (agent tools, tab refs) before the create round-trip returns, and so a
   * retried create is idempotent rather than duplicating the sequence.
   */
  id: z.string().optional(),
  name: z.string().min(1),
  projectId: z.string().min(1),
  fps: z.number().int().min(1).optional().default(30),
  width: z.number().int().min(1).optional().default(1920),
  height: z.number().int().min(1).optional().default(1080),
  /**
   * The caller's sequence this one is derived from (a format adaptation).
   * Recorded at creation because a later save keeps the stored lineage.
   */
  templateId: z.string().min(1).optional()
});
export type CreateTimelineInput = z.infer<typeof createTimelineInput>;

// ── patch (PATCH /api/timeline/:id) ─────────────────────────────────────────

export const patchTimelineInput = z
  .object({
    name: z.string().min(1).optional(),
    fps: z.number().int().min(1).optional(),
    width: z.number().int().min(1).optional(),
    height: z.number().int().min(1).optional(),
    durationMs: z.number().int().nonnegative().optional(),
    document: timelineDocument.optional()
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "at least one field is required"
  });
export type PatchTimelineInput = z.infer<typeof patchTimelineInput>;

// ── append clip version (POST /api/timeline/:id/clips/:clipId/versions) ──────

export const appendClipVersionInput = z.object({
  ...productionTakeMetadata.shape,
  jobId: z.string(),
  assetId: z.string(),
  dependencyHash: z.string(),
  workflowUpdatedAt: z.string(),
  paramOverridesSnapshot: z.record(z.string(), z.unknown()).optional(),
  costCredits: z.number().optional(),
  durationMs: z.number().optional(),
  status: z
    .enum(["success", "failed", "cancelled"])
    .optional()
    .default("success")
});
export type AppendClipVersionInput = z.infer<typeof appendClipVersionInput>;

// ── create clip (POST /api/timeline/:id/clips) ────────────────────────────────

export const createClipInput = z.object({
  /** Timeline sequence that will own the clip. */
  id: z.string(),
  trackId: z.string(),
  startMs: z.number().int().min(0),
  /** The source workflow the clip will run. The clip references it directly; no clone is created. */
  sourceWorkflowId: z.string(),
  /**
   * Override which terminal node's output becomes the clip's media.
   * Required when the source workflow has multiple terminal output nodes;
   * optional (server auto-picks) when there is exactly one.
   */
  selectedOutputNodeId: z.string().optional(),
  /** If placed on an overlay track, pass `"overlay"` to override mediaType. */
  mediaTypeOverride: z.enum(["overlay"]).optional()
});
export type CreateClipInput = z.infer<typeof createClipInput>;

/** Response shape returned by `timeline.clips.create`. */
export const timelineClipResponse = timelineClip;
export type TimelineClipResponse = z.infer<typeof timelineClipResponse>;

// ── sequence version history (/api/timeline/:id/versions) ────────────────────

/**
 * How a snapshot came to exist. `restore` marks the snapshot taken of the
 * *pre-restore* state, so restoring is itself undoable.
 */
export const timelineVersionSaveType = z.enum([
  "manual",
  "autosave",
  "restore"
]);
export type TimelineVersionSaveType = z.infer<typeof timelineVersionSaveType>;

/**
 * Metadata for one snapshot. Deliberately carries no `document`: a timeline
 * document is large, and the history list renders from metadata alone.
 */
export const timelineVersionListItem = z.object({
  id: z.string(),
  timelineId: z.string(),
  version: z.number().int(),
  name: z.string().nullable().optional(),
  saveType: timelineVersionSaveType,
  fps: z.number(),
  width: z.number(),
  height: z.number(),
  durationMs: z.number(),
  createdAt: z.string()
});
export type TimelineVersionListItem = z.infer<typeof timelineVersionListItem>;

/** One snapshot including the document it captured. */
export const timelineVersionResponse = timelineVersionListItem.extend({
  document: timelineDocument
});
export type TimelineVersionResponse = z.infer<typeof timelineVersionResponse>;

export const listTimelineVersionsInput = z.object({
  /** Timeline sequence whose history is read. */
  id: z.string(),
  limit: z.number().int().positive().max(500).optional(),
  saveType: timelineVersionSaveType.optional()
});
export type ListTimelineVersionsInput = z.infer<
  typeof listTimelineVersionsInput
>;

export const getTimelineVersionInput = z.object({
  id: z.string(),
  version: z.number().int()
});
export type GetTimelineVersionInput = z.infer<typeof getTimelineVersionInput>;

export const createTimelineVersionInput = z.object({
  id: z.string(),
  name: z.string().max(200).optional()
});
export type CreateTimelineVersionInput = z.infer<
  typeof createTimelineVersionInput
>;

export const restoreTimelineVersionInput = z.object({
  id: z.string(),
  version: z.number().int(),
  /** The restoring editing instance. See `editingInstanceId` in sync.ts. */
  editingInstance: editingInstanceId.optional()
});
export type RestoreTimelineVersionInput = z.infer<
  typeof restoreTimelineVersionInput
>;

export const deleteTimelineVersionInput = z.object({
  id: z.string(),
  version: z.number().int()
});
export type DeleteTimelineVersionInput = z.infer<
  typeof deleteTimelineVersionInput
>;
