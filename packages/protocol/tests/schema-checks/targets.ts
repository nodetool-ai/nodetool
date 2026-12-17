/**
 * The compiled schemas and the example values each one is compared on.
 */

import * as application from "../../src/api-schemas/applications.js";
import * as assets from "../../src/api-schemas/assets.js";
import * as jobs from "../../src/api-schemas/jobs.js";
import * as jsscript from "../../src/api-schemas/js-scripts.js";
import * as messages from "../../src/api-schemas/messages.js";
import * as projects from "../../src/api-schemas/projects.js";
import * as scripts from "../../src/api-schemas/scripts.js";
import * as sketch from "../../src/api-schemas/sketch.js";
import * as storyboards from "../../src/api-schemas/storyboards.js";
import * as threads from "../../src/api-schemas/threads.js";
import * as timeline from "../../src/api-schemas/timeline.js";
import * as workflows from "../../src/api-schemas/workflows.js";
import type { z } from "zod";
import { largeTimeline, readExamples, sample, type Schema } from "./corpus.js";

export const MODULES = { application, assets, jobs, jsscript, messages, projects, scripts, sketch, storyboards, threads, timeline, workflows } as const;

export type Kind = "timeline" | "workflow" | "script" | "storyboard" | "imageDocument" | "jsScript" | "application" | "row";

export interface Target {
  module: keyof typeof MODULES;
  name: string;
  kind: Kind;
  examples(): unknown[];
}

const timelines = (): Record<string, unknown>[] => [
  ...(readExamples("timelines", (j) => j.document) as Record<string, unknown>[]),
  largeTimeline(60_000)
];
const workflowExamples = (): Record<string, unknown>[] =>
  (readExamples("nodetool-base", (j) => j).filter((_, i) => i % 23 === 0) as Record<string, unknown>[]).map((w, i) => {
    const filled: Record<string, unknown> = over("workflows", "workflowResponse", {}, i);
    for (const [k, v] of Object.entries(w)) if (v !== null && v !== undefined && v !== "") filled[k] = v;
    return filled;
  });
const storyboardDocs = (): Record<string, unknown>[] =>
  readExamples("storyboards", (j) => j.document) as Record<string, unknown>[];

/** A full sample of `module.name` with `fields` laid over it. */
const over = (module: keyof typeof MODULES, name: string, fields: Record<string, unknown>, seed = 0): Record<string, unknown> => ({
  ...(sample((MODULES[module] as Record<string, Schema>)[name]!, seed, true) as Record<string, unknown>),
  ...fields
});

const row = (base: Record<string, unknown>) => ({ id: "0123456789abcdef0123456789abcdef", projectId: "p1", name: "n", updatedAt: "2026-01-01T00:00:00.000Z", ...base });

export const TARGETS: Target[] = [
  { module: "timeline", name: "timelineDocument", kind: "timeline", examples: timelines },
  { module: "timeline", name: "timelineSequenceResponse", kind: "timeline", examples: () => timelines().map((document, i) => { const { setup: _setup, ...rest } = over("timeline", "timelineSequenceResponse", {}, i); return { ...rest, ...document }; }) },
  { module: "timeline", name: "timelineSequenceListItem", kind: "timeline", examples: () => [row({})] },
  { module: "timeline", name: "timelineListOutput", kind: "timeline", examples: () => [[row({})], []] },
  { module: "timeline", name: "patchTimelineInput", kind: "timeline", examples: () => timelines().map((document) => ({ document, name: "n" })) },
  { module: "timeline", name: "timelineUpdateInput", kind: "timeline", examples: () => timelines().map((document) => ({ id: "t1", document, baseUpdatedAt: "2026-01-01T00:00:00.000Z", schemaVersion: 1 })) },
  { module: "timeline", name: "timelineUpdateOutput", kind: "timeline", examples: () => timelines().slice(0, 3).map((document, i) => { const { setup: _setup, ...rest } = over("timeline", "timelineUpdateOutput", {}, i); return { ...rest, ...document, stripped: ["clips.0.x"] }; }) },
  { module: "workflows", name: "graph", kind: "workflow", examples: () => workflowExamples().map((w) => w.graph) },
  { module: "workflows", name: "workflowResponse", kind: "workflow", examples: workflowExamples },
  { module: "workflows", name: "updateInput", kind: "workflow", examples: () => workflowExamples().map((w) => ({ ...w, expected_updated_at: w.updated_at })) },
  { module: "workflows", name: "updateOutput", kind: "workflow", examples: () => [] },
  { module: "workflows", name: "autosaveInput", kind: "workflow", examples: () => workflowExamples().map((w) => ({ id: w.id, graph: w.graph, save_type: "autosave" })) },
  { module: "workflows", name: "autosaveOutput", kind: "workflow", examples: () => [] },
  { module: "workflows", name: "listOutput", kind: "workflow", examples: () => [{ workflows: workflowExamples().slice(0, 3), next: null }] },
  { module: "scripts", name: "scriptDocument", kind: "script", examples: () => [] },
  { module: "scripts", name: "scriptResponse", kind: "script", examples: () => [] },
  { module: "scripts", name: "scriptListItem", kind: "script", examples: () => [] },
  { module: "scripts", name: "scriptListOutput", kind: "script", examples: () => [] },
  { module: "scripts", name: "patchScriptInput", kind: "script", examples: () => [] },
  { module: "scripts", name: "scriptUpdateInput", kind: "script", examples: () => [] },
  { module: "scripts", name: "scriptUpdateOutput", kind: "script", examples: () => [] },
  { module: "storyboards", name: "storyboardDocument", kind: "storyboard", examples: storyboardDocs },
  { module: "storyboards", name: "storyboardResponse", kind: "storyboard", examples: () => storyboardDocs().map((document) => row({ document, createdAt: "2026-01-01T00:00:00.000Z" })) },
  { module: "storyboards", name: "storyboardListItem", kind: "storyboard", examples: () => [] },
  { module: "storyboards", name: "storyboardListOutput", kind: "storyboard", examples: () => [] },
  { module: "storyboards", name: "patchStoryboardInput", kind: "storyboard", examples: () => storyboardDocs().map((document) => ({ document })) },
  { module: "storyboards", name: "storyboardUpdateInput", kind: "storyboard", examples: () => storyboardDocs().map((document) => ({ id: "s1", document })) },
  { module: "storyboards", name: "storyboardUpdateOutput", kind: "storyboard", examples: () => [] },
  { module: "sketch", name: "imageDocumentData", kind: "imageDocument", examples: () => [] },
  { module: "sketch", name: "imageDocumentResponse", kind: "imageDocument", examples: () => [] },
  { module: "sketch", name: "imageDocumentListItem", kind: "imageDocument", examples: () => [] },
  { module: "sketch", name: "imageDocumentListOutput", kind: "imageDocument", examples: () => [] },
  { module: "sketch", name: "patchImageDocumentInput", kind: "imageDocument", examples: () => [] },
  { module: "sketch", name: "imageDocumentUpdateInput", kind: "imageDocument", examples: () => [] },
  { module: "sketch", name: "imageDocumentUpdateOutput", kind: "imageDocument", examples: () => [] },
  { module: "assets", name: "assetResponse", kind: "row", examples: () => [] },
  { module: "assets", name: "listOutput", kind: "row", examples: () => [] },
  { module: "jobs", name: "jobResponse", kind: "row", examples: () => [] },
  { module: "jobs", name: "listOutput", kind: "row", examples: () => [] },
  { module: "threads", name: "threadResponse", kind: "row", examples: () => [] },
  { module: "threads", name: "listOutput", kind: "row", examples: () => [] },
  { module: "messages", name: "messageResponse", kind: "row", examples: () => [] },
  { module: "messages", name: "listOutput", kind: "row", examples: () => [] },
  { module: "projects", name: "projectResponse", kind: "row", examples: () => [] },
  { module: "projects", name: "projectListOutput", kind: "row", examples: () => [] }
];

const appBundles = (): Record<string, unknown>[] => readExamples("apps", (j) => j) as Record<string, unknown>[];
const appDocs = (): Record<string, unknown>[] => appBundles().map((b) => b.app as Record<string, unknown>);
const jsScriptDocs = (): Record<string, unknown>[] => [
  jsscript.emptyJsScriptDocument(),
  ...appBundles().flatMap((b) => ((b.scripts ?? []) as { document: Record<string, unknown> }[]).map((s) => s.document))
];
const created = { createdAt: "2026-01-01T00:00:00.000Z" };

/**
 * Schemas with a C++ validator and no compiled TypeScript check. Only the
 * C++ parity suite compares them, so they stay out of `TARGETS`.
 */
export const CPP_ONLY_TARGETS: Target[] = [
  { module: "jsscript", name: "jsScriptDocument", kind: "jsScript", examples: jsScriptDocs },
  { module: "jsscript", name: "jsScriptResponse", kind: "jsScript", examples: () => jsScriptDocs().map((document) => row({ document, ...created })) },
  { module: "jsscript", name: "jsScriptListItem", kind: "jsScript", examples: () => [row({ description: "d", inputs: [{ name: "a", type: "str" }], outputs: [] })] },
  { module: "jsscript", name: "jsScriptListOutput", kind: "jsScript", examples: () => [[row({ description: "d", inputs: [], outputs: [] })], []] },
  { module: "jsscript", name: "patchJsScriptInput", kind: "jsScript", examples: () => jsScriptDocs().map((document) => ({ document })) },
  { module: "jsscript", name: "jsScriptUpdateInput", kind: "jsScript", examples: () => jsScriptDocs().map((document) => ({ id: "s1", document, baseUpdatedAt: "2026-01-01T00:00:00.000Z" })) },
  { module: "jsscript", name: "jsScriptUpdateOutput", kind: "jsScript", examples: () => jsScriptDocs().slice(0, 3).map((document) => row({ document, ...created, replayed: true })) },
  { module: "application", name: "applicationDocument", kind: "application", examples: appDocs },
  { module: "application", name: "applicationResponse", kind: "application", examples: () => appDocs().map((document) => row({ document, description: "d", ...created })) },
  { module: "application", name: "applicationListItem", kind: "application", examples: () => [] },
  { module: "application", name: "applicationListOutput", kind: "application", examples: () => [] },
  { module: "application", name: "patchApplicationInput", kind: "application", examples: () => appDocs().map((document) => ({ document })) },
  { module: "application", name: "applicationUpdateInput", kind: "application", examples: () => appDocs().map((document) => ({ id: "a1", document, description: "d" })) },
  { module: "application", name: "applicationUpdateOutput", kind: "application", examples: () => appDocs().slice(0, 3).map((document) => row({ document, description: "d", ...created, replayed: true })) }
];

export function schemaOf(target: Target): z.ZodType & Schema {
  const schema = (MODULES[target.module] as Record<string, unknown>)[target.name];
  if (!schema) throw new Error(`${target.module}.${target.name} is not exported`);
  return schema as z.ZodType & Schema;
}
