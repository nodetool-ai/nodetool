import { z } from "zod";
import { strictSchema } from "./strict-schema.js";
import { documentMutationId, editingInstanceId } from "./sync.js";
import { rule } from "../schema-rules/registry.js";
import { hasAnyField, someFieldSet } from "../schema-rules/common.js";
import { captionWord } from "../caption-word.js";
import {
  creativeContext,
  productionTakeMetadata
} from "../production-authoring.js";

// ── Cast / voices ────────────────────────────────────────────────────────────
// A Script owns its text; audio is derived. The cast binds each speaker to a
// TTS voice so a line inherits its speaker's voice unless it overrides one.

/** A provider/model/voice selection, mirroring how the model pickers emit it. */
export const voiceBinding = z.object({
  provider: z.string(),
  model: z.string(),
  voice: z.string(),
  /** Provider-specific synthesis knobs (stability, similarity, speed, …). */
  settings: z.record(z.string(), z.unknown()).optional()
});
export type VoiceBinding = z.infer<typeof voiceBinding>;

export const speaker = z.object({
  id: z.string(),
  name: z.string(),
  /** Gutter chip color; free-form so the UI can theme it. */
  color: z.string().optional(),
  voice: voiceBinding.nullable().optional(),
  /** Optional link to an ingredient-library entity (asset id). When set the
   *  speaker is that character/location/style/prop; the agent and storyboard
   *  can season prompts with it. */
  entityId: z.string().nullable().optional()
});
export type Speaker = z.infer<typeof speaker>;

// ── Takes ────────────────────────────────────────────────────────────────────
// A take is the `clipVersion` idea relocated onto a line: an audio asset with
// word timings plus the text/voice snapshot it was voiced from, so staleness is
// derivable without storing it.

export const take = z.object({
  ...productionTakeMetadata.shape,
  id: z.string(),
  assetId: z.string(),
  durationMs: z.number(),
  words: z.array(captionWord).default([]),
  /** The line text this take was voiced from (staleness comparison). */
  textSnapshot: z.string(),
  /** The voice this take was voiced with (staleness comparison). */
  voiceSnapshot: voiceBinding.nullable(),
  /** The trimmed delivery note sent with this take, when the voicing path
   * sends one. Absent on takes that predate it (no staleness comparison). */
  directionSnapshot: z.string().optional(),
  /** The speed sent with this take (null for the provider default), when the
   * provider applies pace. Absent when pace did not reach the provider. */
  speedSnapshot: z.number().nullable().optional(),
  createdAt: z.string(),
  favorite: z.boolean().optional(),
  costCredits: z.number().optional()
});
export type Take = z.infer<typeof take>;

// ── Lines / sections ─────────────────────────────────────────────────────────

export const scriptLine = z.object({
  id: z.string(),
  speakerId: z.string().nullable().optional(),
  text: z.string().default(""),
  /** Free-form performance note ("whispering, tired"); passed to providers
   * that accept a direction, no structured tag schema. */
  direction: z.string().optional(),
  /** Authored silence after this line, used when laying out a timeline. */
  pauseAfterMs: z.number().optional(),
  /**
   * How long this line is meant to take, in ms. Written by a subtitle import,
   * where the cue's own timing is the target the take should hit (PRD § 9.1).
   */
  targetDurationMs: z.number().optional(),
  /** Per-line voice override; falls back to the speaker's voice when absent. */
  voiceOverride: voiceBinding.nullable().optional(),
  takes: z.array(take).default([]),
  currentTakeId: z.string().nullable().optional()
});
export type ScriptLine = z.infer<typeof scriptLine>;

export const scriptSection = z.object({
  id: z.string(),
  title: z.string().optional(),
  lines: z.array(scriptLine).default([])
});
export type ScriptSection = z.infer<typeof scriptSection>;

// ── Document ─────────────────────────────────────────────────────────────────

/** Where a script sits in the guided setup. A script written before it reads "done". */
export const scriptSetupStage = z.enum([
  "idea",
  "format",
  "review",
  "voices",
  "done"
]);
export type ScriptSetupStage = z.infer<typeof scriptSetupStage>;

/** How fast the cast reads, which is what turns a word count into seconds. */
export const scriptPace = z.enum(["slow", "normal", "fast"]);
export type ScriptPace = z.infer<typeof scriptPace>;

/**
 * The guided flow's own state (PRD § 9.5). Optional: a script written before
 * the flow existed has no `setup` and opens as the editor, which is why every
 * field but the stage is optional and the object passes unknown keys through —
 * a newer client's field survives a round trip through an older one.
 */
/**
 * The model that writes the script. Kept on the document, not in the flow's
 * own state, so a reload writes with the model the creator picked — and so the
 * headless `write_script` capability reads the same choice.
 */
export const scriptWriterModel = z
  .object({ provider: z.string(), id: z.string() })
  .passthrough();
export type ScriptWriterModel = z.infer<typeof scriptWriterModel>;

export const scriptSetup = z
  .object({
    stage: scriptSetupStage,
    brief: z.string().default(""),
    /** One of the § 9.2 format ids, e.g. "voiceover". Free-form on purpose. */
    format: z.string().optional(),
    length_seconds: z.number().optional(),
    pace: scriptPace.optional(),
    language: z.string().optional(),
    writer_model: scriptWriterModel.optional(),
    creative_context: creativeContext.optional()
  })
  .passthrough();
export type ScriptSetup = z.infer<typeof scriptSetup>;

export const scriptDocument = z.object({
  cast: z.array(speaker).default([]),
  sections: z.array(scriptSection).default([]),
  setup: scriptSetup.optional(),
  /** Script this one was filled from. Absent on a script written directly. */
  templateId: z.string().nullable().optional(),
  /** Optional shared product, audience, and reference context. */
  creative_context: creativeContext.optional()
});
export type ScriptDocumentSchema = z.infer<typeof scriptDocument>;

// ── API shapes ───────────────────────────────────────────────────────────────

export const scriptResponse = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  document: scriptDocument,
  /** Timeline sequence this script was assembled into, if any. */
  timelineId: z.string().optional(),
  /** Storyboard this script is linked to, if any. */
  storyboardId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type ScriptResponse = z.infer<typeof scriptResponse>;

export const scriptListItem = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  lineCount: z.number(),
  updatedAt: z.string()
});
export type ScriptListItem = z.infer<typeof scriptListItem>;

export const createScriptInput = z.object({
  /** Client-supplied id: lets a tab-ref'd local script upsert itself. */
  id: z.string().optional(),
  name: z.string().min(1).default("Untitled script"),
  projectId: z.string().default("default"),
  document: scriptDocument.optional()
});
export type CreateScriptInput = z.infer<typeof createScriptInput>;

export const patchScriptInput = z
  .object({
    name: z.string().min(1).optional(),
    document: strictSchema(scriptDocument).optional(),
    timelineId: z.string().nullable().optional(),
    storyboardId: z.string().nullable().optional()
  })
  .refine(rule(hasAnyField), {
    message: "At least one field must be provided"
  });
export type PatchScriptInput = z.infer<typeof patchScriptInput>;

/** The save input of `scripts.update`. */
export const scriptUpdateInput = z
  .object({
    ...patchScriptInput.shape,
  id: z.string(),
  baseUpdatedAt: z.string().optional(),
  /** See `editingInstanceId` in sync.ts. */
  editingInstance: editingInstanceId.optional(),
  /** See `documentMutationId` in sync.ts. */
  mutationId: documentMutationId.optional()
  })
  // An intersection would hide the unknown keys of the strict document.
  .refine(rule(someFieldSet, Object.keys(patchScriptInput.shape)), {
    message: "At least one field must be provided"
  });
export type ScriptUpdateInput = z.infer<typeof scriptUpdateInput>;

/** The answer of `scripts.update`: the stored row, and whether the save was committed before. */
export const scriptUpdateOutput = scriptResponse.extend({
  replayed: z.literal(true).optional()
});
export type ScriptUpdateOutput = z.infer<typeof scriptUpdateOutput>;

/** The answer of `scripts.list`. */
export const scriptListOutput = z.array(scriptListItem);
export type ScriptListOutput = z.infer<typeof scriptListOutput>;
