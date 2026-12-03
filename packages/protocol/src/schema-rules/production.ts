/**
 * Refinements of the production authoring records. `production-authoring.ts`
 * attaches them to its schemas, and the compiled checks call the same
 * functions.
 */

import type { RuleContext } from "./registry.js";

export const nonBlankValue = () => (value: string): boolean => value.trim().length > 0;

/** An asset-backed protected input names its asset. Any other names its exact value. */
export const protectedInputSource =
  () =>
  (input: { kind: string; asset_id?: string | undefined; value?: string | undefined }, context: RuleContext): void => {
    const assetKind =
      input.kind === "product" ||
      input.kind === "logo" ||
      input.kind === "source_asset";
    if (assetKind && input.asset_id === undefined) {
      context.addIssue({
        code: "custom",
        path: ["asset_id"],
        message: `${input.kind} protected inputs need asset_id.`
      });
    }
    if (!assetKind && input.value === undefined) {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: `${input.kind} protected inputs need an exact value.`
      });
    }
  };

/** Linked speech text belongs to the Script line, and a binding names one source. */
export const speechBindingSource =
  () =>
  (
    binding: { script_line_id?: string | undefined; text?: string | undefined; audio_asset_id?: string | undefined },
    context: RuleContext
  ): void => {
    if (binding.script_line_id !== undefined && binding.text !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["text"],
        message: "Linked speech text is owned by the Script line."
      });
    }
    if (
      binding.script_line_id === undefined &&
      binding.text === undefined &&
      binding.audio_asset_id === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Speech binding needs script_line_id, text, or audio_asset_id."
      });
    }
  };

/** Protected input ids are unique, and a speech binding goes with a speech mode. */
export const productionRequirementShape =
  () =>
  (
    requirement: {
      protected_inputs?: readonly { id: string }[] | undefined;
      speech_mode: string;
      speech_binding?: unknown;
    },
    context: RuleContext
  ): void => {
    const ids = requirement.protected_inputs?.map((input) => input.id) ?? [];
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", path: ["protected_inputs"], message: "Protected input ids must be unique." });
    }
    if (
      requirement.speech_mode === "none" &&
      requirement.speech_binding !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["speech_binding"],
        message: "speech_binding is only valid when speech_mode is enabled."
      });
    }
    if (
      requirement.speech_mode !== "none" &&
      requirement.speech_binding === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["speech_binding"],
        message: "Speech modes other than none need speech_binding."
      });
    }
  };

export const positiveWindow = () => (window: { startMs: number; endMs: number }): boolean =>
  window.endMs > window.startMs;

export const positiveSourceWindow = () => (source: { sourceStartMs: number; sourceEndMs: number }): boolean =>
  source.sourceEndMs > source.sourceStartMs;

/** The playable window fits the source, and the speech and its words fit the window. */
export const candidateResultFits =
  () =>
  (
    result: {
      sourceDurationMs: number;
      playableWindow: { startMs: number; endMs: number };
      audio?: { durationMs: number; words: readonly { startMs: number; endMs: number }[] } | undefined;
    },
    context: RuleContext
  ): void => {
    if (result.playableWindow.endMs > result.sourceDurationMs) {
      context.addIssue({
        code: "custom",
        path: ["playableWindow"],
        message: "The playable window exceeds the source duration."
      });
    }
    if (result.audio) {
      const duration =
        result.playableWindow.endMs - result.playableWindow.startMs;
      if (result.audio.durationMs > duration) {
        context.addIssue({
          code: "custom",
          path: ["audio", "durationMs"],
          message: "Speech must fit without truncation."
        });
      }
      for (const [index, word] of result.audio.words.entries()) {
        if (
          word.startMs < 0 ||
          word.endMs < word.startMs ||
          word.endMs > result.audio.durationMs
        ) {
          context.addIssue({
            code: "custom",
            path: ["audio", "words", index],
            message: "Word timing must lie within the authoritative audio."
          });
        }
      }
    }
  };

/** The playable window covers the requested duration, and the speech fits it. */
export const snapshotDurations =
  () =>
  (
    snapshot: {
      playableWindow?: { startMs: number; endMs: number } | undefined;
      requestedDurationMs?: number | undefined;
      speech?: { durationMs?: number | undefined } | undefined;
    },
    context: RuleContext
  ): void => {
    if (
      snapshot.playableWindow &&
      snapshot.requestedDurationMs !== undefined &&
      snapshot.playableWindow.endMs - snapshot.playableWindow.startMs !==
        snapshot.requestedDurationMs
    ) {
      context.addIssue({
        code: "custom",
        path: ["playableWindow"],
        message:
          "The playable window must cover the requested duration without stretching."
      });
    }
    if (
      snapshot.speech?.durationMs !== undefined &&
      snapshot.requestedDurationMs !== undefined &&
      snapshot.speech.durationMs > snapshot.requestedDurationMs
    ) {
      context.addIssue({
        code: "custom",
        path: ["speech", "durationMs"],
        message: "Speech must fit before dependent video dispatch."
      });
    }
  };
