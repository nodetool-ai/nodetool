/**
 * Refinements of the timeline document. `api-schemas/timeline.ts` attaches
 * them to its schemas, and the compiled checks call the same functions.
 */

import { isRecord } from "../predicates.js";
import type { RuleContext } from "./registry.js";

interface TickPoint {
  tick: number;
  value: number;
}

/** Each point value of an expression curve lies within min..max. */
export const expressionCurveRange =
  (min: number, max: number) =>
  (points: readonly TickPoint[], ctx: RuleContext): void => {
    points.forEach((point, i) => {
      if (point.value < min || point.value > max) {
        ctx.addIssue({
          code: "custom",
          path: [i, "value"],
          message: `value must be within ${min}..${max}.`
        });
      }
    });
  };

/** Expression ticks stay within the note and do not go back in time. */
export const noteExpressionTicks =
  () =>
  (
    note: { durationTick: number; expression?: Record<string, readonly TickPoint[] | undefined> | undefined },
    ctx: RuleContext
  ): void => {
    if (!note.expression) return;
    for (const [name, points] of Object.entries(note.expression)) {
      if (!points) continue;
      for (let i = 0; i < points.length; i++) {
        const point = points[i];
        const prev = i > 0 ? points[i - 1] : undefined;
        if (!point) continue;
        if (point.tick > note.durationTick) {
          ctx.addIssue({
            code: "custom",
            path: ["expression", name, i, "tick"],
            message: `tick must be <= the note's durationTick (${note.durationTick}).`
          });
        }
        if (prev && point.tick < prev.tick) {
          ctx.addIssue({
            code: "custom",
            path: ["expression", name, i, "tick"],
            message: "points must be sorted by non-decreasing tick."
          });
        }
      }
    }
  };

interface ControllerLane {
  id: string;
  kind: string;
  cc?: number | undefined;
  pitch?: number | undefined;
  channel?: number | undefined;
  points: readonly { id: string; tick: number; value: number }[];
}

/** The fields, value range, order and point ids of one controller lane. */
export const controllerLaneShape =
  () =>
  (lane: ControllerLane, ctx: RuleContext): void => {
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
    const [min, max]: [number, number] = lane.kind === "pitchBend" ? [-8192, 8191] : [0, 127];
    const ids = new Set<string>();
    lane.points.forEach((point, i) => {
      const prev = i > 0 ? lane.points[i - 1] : undefined;
      if (point.value < min || point.value > max) {
        ctx.addIssue({
          code: "custom",
          path: ["points", i, "value"],
          message: `value must be within ${min}..${max}.`
        });
      }
      if (prev && point.tick < prev.tick) {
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
  };

/** Lane ids are unique, and no two lanes share (kind, cc, pitch, channel). */
export const uniqueControllerLanes =
  () =>
  (lanes: readonly ControllerLane[], ctx: RuleContext): void => {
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
  };

interface SamplerZone {
  lowNote: number;
  highNote: number;
  lowVelocity?: number | undefined;
  highVelocity?: number | undefined;
  loopStart?: number | undefined;
  loopEnd?: number | undefined;
  assetId: string;
  mediaPath?: string | undefined;
}

export const zoneKeyOrder = () => (zone: SamplerZone): boolean => zone.lowNote <= zone.highNote;

export const zoneVelocityOrder = () => (zone: SamplerZone): boolean =>
  (zone.lowVelocity ?? 0) <= (zone.highVelocity ?? 127);

export const zoneLoopOrder = () => (zone: SamplerZone): boolean => (zone.loopStart ?? 0) <= (zone.loopEnd ?? 1);

export const zoneHasSource = () => (zone: SamplerZone): boolean =>
  zone.assetId.length > 0 || Boolean(zone.mediaPath);

export const iterationWithinCycles = () => (c: { iteration: number; cycles: number }): boolean =>
  c.iteration <= c.cycles;

/** The steps, loop range and subrows of one step row agree with its length. */
export const stepRowShape =
  () =>
  (
    row: { steps: readonly unknown[]; lengthSteps: number; loopStart: number; loopEnd: number; subrows: readonly string[] },
    ctx: RuleContext
  ): void => {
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
  };

/** True for a string that is none of `values`. */
export const notOneOf = (values: readonly string[]) => {
  const set: ReadonlySet<string> = new Set(values);
  return (value: string): boolean => !set.has(value);
};

/** The message for a declared type that did not match its own fields. */
export const declaredTypeMessage =
  (noun: "a transition" | "an effect") =>
  (issue: { input?: unknown }): string =>
    `"${String(issue.input)}" is ${noun} type this build declares; it must match that type's own fields.`;

interface MotionAnalysis {
  rangeStartMs: number;
  rangeEndMs: number;
  trackedFrames: number;
  samples: readonly { timeMs: number }[];
}

export const stabilizeSamples = () => (data: MotionAnalysis): boolean =>
  data.rangeEndMs >= data.rangeStartMs && data.trackedFrames < data.samples.length && data.samples.every((sample, index) => {
    const prev = index > 0 ? data.samples[index - 1] : undefined;
    return index === 0 ? sample.timeMs <= data.rangeStartMs + 1e-6 : prev !== undefined && sample.timeMs > prev.timeMs;
  });

interface DeflickerAnalysis {
  rangeStartMs: number;
  rangeEndMs: number;
  maxCorrection: number;
  samples: readonly { timeMs: number; stops: number }[];
}

export const deflickerSamples = () => (data: DeflickerAnalysis): boolean =>
  data.rangeEndMs >= data.rangeStartMs && data.samples.every((sample, index) => {
    const prev = index > 0 ? data.samples[index - 1] : undefined;
    return Math.abs(sample.stops) <= data.maxCorrection + 1e-6 && (index === 0
      ? sample.timeMs <= data.rangeStartMs + 1e-6 : prev !== undefined && sample.timeMs > prev.timeMs);
  });

/** A clip holds a step pattern or stored notes, never both. */
export const clipPatternOrNotes =
  () =>
  (clip: { pattern?: unknown; notes?: unknown; name?: string | undefined; id: string }, ctx: RuleContext): void => {
    if (clip.pattern !== undefined && clip.notes !== undefined) {
      const label = clip.name || clip.id;
      ctx.addIssue({
        code: "custom",
        path: ["notes"],
        message: `Clip "${label}" (${clip.id}) cannot hold both \`pattern\` and stored \`notes\`.`
      });
    }
  };

/** Copies `document` to `rawDocument` when the save input has no `rawDocument`. */
export const withRawDocument = () => <T>(raw: T): T | (Record<string, unknown> & { rawDocument: unknown }) =>
  isRecord(raw) && !("rawDocument" in raw)
    ? { ...raw, rawDocument: raw.document }
    : raw;
