import { z } from "zod";
import { assetResponse, listInput as assetListInput } from "./assets.js";
import { jobResponse } from "./jobs.js";
import {
  createInput as createMessageInput,
  messageResponse
} from "./messages.js";
import {
  createProjectInput,
  patchProjectInput,
  projectResponse
} from "./projects.js";
import {
  createScriptInput,
  scriptDocument,
  scriptResponse
} from "./scripts.js";
import {
  createImageDocumentInput,
  imageDocumentData,
  imageDocumentResponse
} from "./sketch.js";
import {
  createStoryboardInput,
  storyboardDocument,
  storyboardResponse
} from "./storyboards.js";
import {
  createInput as createThreadInput,
  threadResponse
} from "./threads.js";
import {
  createTimelineInput,
  timelineDocument,
  timelineSequenceResponse
} from "./timeline.js";
import {
  graph as workflowGraph,
  workflowBody,
  workflowResponse
} from "./workflows.js";

// ── Assets ──────────────────────────────────────────────────────────────────

export const assetRow = assetResponse.omit({
  get_url: true,
  thumb_url: true,
  proxy_url: true,
  proxy_status: true
});
export type AssetRow = z.infer<typeof assetRow>;

export const assetPut = z.object({
  name: z.string().min(1),
  contentType: z.string().min(1),
  parentId: z.string().nullable().optional(),
  nodeId: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  path: z.string().nullable().optional()
});
export type AssetPut = z.input<typeof assetPut>;

export const assetUpdateMeta = z.object({
  contentType: z.string().min(1).optional(),
  name: z.string().min(1).optional()
});
export type AssetUpdateMeta = z.input<typeof assetUpdateMeta>;

export const assetQuery = assetListInput
  .pick({
    parent_id: true,
    content_type: true,
    workflow_id: true,
    job_id: true
  })
  .extend({
    page_size: z.number().int().min(1).max(10000).optional()
  });
export type AssetQuery = z.input<typeof assetQuery>;

// ── Storyboards ─────────────────────────────────────────────────────────────

export const storyboardRow = storyboardResponse;
export type StoryboardRow = z.infer<typeof storyboardRow>;

export const storyboardCreate = createStoryboardInput.omit({
  projectId: true
});
export type StoryboardCreate = z.input<typeof storyboardCreate>;

export const storyboardPatch = z
  .object({
    name: z.string().min(1).optional(),
    document: storyboardDocument.optional(),
    timelineId: z.string().nullable().optional(),
    baseUpdatedAt: z.string().optional()
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.document !== undefined ||
      value.timelineId !== undefined,
    { message: "At least one field must be provided" }
  );
export type StoryboardPatch = z.input<typeof storyboardPatch>;

export const storyboardRecastFilter = z.object({
  templateId: z.string().min(1),
  recastKey: z.string().min(1)
});
export type StoryboardRecastFilter = z.infer<typeof storyboardRecastFilter>;

export const storyboardQuery = z.object({
  limit: z.number().int().min(1).max(1000).optional(),
  recastOf: storyboardRecastFilter.optional()
});
export type StoryboardQuery = z.input<typeof storyboardQuery>;

// ── Settings ────────────────────────────────────────────────────────────────

export const settingRow = z.object({
  key: z.string().min(1),
  value: z.string().nullable(),
  description: z.string(),
  updated_at: z.string().nullable()
});
export type SettingRow = z.infer<typeof settingRow>;

export const settingQuery = z.object({
  keys: z.array(z.string().min(1)).optional()
});
export type SettingQuery = z.input<typeof settingQuery>;

// ── Scripts ─────────────────────────────────────────────────────────────────

export const scriptRow = scriptResponse;
export type ScriptRow = z.infer<typeof scriptRow>;

export const scriptCreate = createScriptInput.omit({
  projectId: true
});
export type ScriptCreate = z.input<typeof scriptCreate>;

export const scriptPatch = z
  .object({
    name: z.string().min(1).optional(),
    document: scriptDocument.optional(),
    timelineId: z.string().nullable().optional(),
    storyboardId: z.string().nullable().optional(),
    baseUpdatedAt: z.string().optional()
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.document !== undefined ||
      value.timelineId !== undefined ||
      value.storyboardId !== undefined,
    { message: "At least one field must be provided" }
  );
export type ScriptPatch = z.input<typeof scriptPatch>;

export const scriptQuery = z.object({
  limit: z.number().int().min(1).max(1000).optional(),
  timelineId: z.string().min(1).optional()
});
export type ScriptQuery = z.input<typeof scriptQuery>;

// ── Timeline Sequences ──────────────────────────────────────────────────────

export const timelineSequenceRow = timelineSequenceResponse;
export type TimelineSequenceRow = z.infer<typeof timelineSequenceRow>;

export const timelineSequenceCreate = createTimelineInput
  .omit({ projectId: true })
  .extend({
    document: timelineDocument.optional()
  });
export type TimelineSequenceCreate = z.input<typeof timelineSequenceCreate>;

export const timelineSequencePatch = z
  .object({
    name: z.string().min(1).optional(),
    fps: z.number().int().min(1).optional(),
    width: z.number().int().min(1).optional(),
    height: z.number().int().min(1).optional(),
    durationMs: z.number().int().nonnegative().optional(),
    document: timelineDocument.optional(),
    baseUpdatedAt: z.string().optional()
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.fps !== undefined ||
      value.width !== undefined ||
      value.height !== undefined ||
      value.durationMs !== undefined ||
      value.document !== undefined,
    { message: "At least one field must be provided" }
  );
export type TimelineSequencePatch = z.input<typeof timelineSequencePatch>;

export const timelineSequenceQuery = z.object({
  limit: z.number().int().min(1).max(1000).optional()
});
export type TimelineSequenceQuery = z.input<typeof timelineSequenceQuery>;

// ── Image Documents ─────────────────────────────────────────────────────────

export const imageDocumentRow = imageDocumentResponse;
export type ImageDocumentRow = z.infer<typeof imageDocumentRow>;

export const imageDocumentCreate = createImageDocumentInput
  .omit({ projectId: true })
  .extend({
    document: imageDocumentData.optional()
  });
export type ImageDocumentCreate = z.input<typeof imageDocumentCreate>;

export const imageDocumentPatch = z
  .object({
    name: z.string().min(1).optional(),
    width: z.number().int().min(1).optional(),
    height: z.number().int().min(1).optional(),
    backgroundColor: z.string().optional(),
    document: imageDocumentData.optional(),
    thumbnailAssetId: z.string().nullable().optional(),
    baseUpdatedAt: z.string().optional()
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.width !== undefined ||
      value.height !== undefined ||
      value.backgroundColor !== undefined ||
      value.document !== undefined ||
      value.thumbnailAssetId !== undefined,
    { message: "At least one field must be provided" }
  );
export type ImageDocumentPatch = z.input<typeof imageDocumentPatch>;

export const imageDocumentQuery = z.object({
  limit: z.number().int().min(1).max(1000).optional()
});
export type ImageDocumentQuery = z.input<typeof imageDocumentQuery>;

// ── Entities ────────────────────────────────────────────────────────────────

export const entityKindSchema = z.enum([
  "character",
  "location",
  "style",
  "prop"
]);

export const entitySourceSchema = z.object({
  workflow_id: z.string().optional(),
  key: z.string().optional()
});

const entityReferenceImageSchema = z.object({
  type: z.literal("image"),
  uri: z.string().optional(),
  asset_id: z.string().nullable().optional()
});

export const entityRow = z.object({
  type: z.literal("entity"),
  id: z.string().min(1),
  kind: entityKindSchema,
  name: z.string(),
  descriptor: z.string(),
  description: z.string().optional(),
  reference_images: z.array(entityReferenceImageSchema).optional(),
  lora: z
    .object({
      url: z.string().optional(),
      asset_id: z.string().nullable().optional(),
      scale: z.number().optional()
    })
    .nullable()
    .optional(),
  voice_id: z.string().nullable().optional(),
  palette: z
    .array(z.object({ name: z.string().optional(), hex: z.string() }))
    .nullable()
    .optional(),
  tags: z.array(z.string()).optional(),
  project_id: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  source: entitySourceSchema.optional()
});
export type EntityRow = z.infer<typeof entityRow>;

export const entityCreate = z.object({
  kind: entityKindSchema,
  name: z.string().min(1),
  descriptor: z.string().min(1),
  imageAssetId: z.string().min(1),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  voiceId: z.string().nullable().optional(),
  source: entitySourceSchema.optional()
});
export type EntityCreate = z.input<typeof entityCreate>;

export const entityPatch = z
  .object({
    kind: entityKindSchema.optional(),
    name: z.string().min(1).optional(),
    descriptor: z.string().min(1).optional(),
    imageAssetId: z.string().min(1).optional(),
    description: z.string().optional(),
    tags: z.array(z.string()).optional(),
    voiceId: z.string().nullable().optional(),
    source: entitySourceSchema.optional()
  })
  .refine(
    (value) =>
      value.kind !== undefined ||
      value.name !== undefined ||
      value.descriptor !== undefined ||
      value.imageAssetId !== undefined ||
      value.description !== undefined ||
      value.tags !== undefined ||
      value.voiceId !== undefined ||
      value.source !== undefined,
    { message: "At least one field must be provided" }
  );
export type EntityPatch = z.input<typeof entityPatch>;

export const entityQuery = z.object({
  kind: entityKindSchema.optional(),
  tags: z.array(z.string().min(1)).optional(),
  nameContains: z.string().optional(),
  limit: z.number().int().min(1).max(1000).optional()
});
export type EntityQuery = z.input<typeof entityQuery>;

// ── Workflows ───────────────────────────────────────────────────────────────

export const workflowRow = workflowResponse;
export type WorkflowRow = z.infer<typeof workflowRow>;

export const workflowCreate = workflowBody
  .omit({ project_id: true })
  .extend({
    id: z.string().min(1).optional()
  });
export type WorkflowCreate = z.input<typeof workflowCreate>;

export const workflowPatch = z
  .object({
    name: z.string().min(1).optional(),
    tool_name: z.string().nullable().optional(),
    package_name: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
    tags: z.array(z.string()).nullable().optional(),
    description: z.string().nullable().optional(),
    thumbnail: z.string().nullable().optional(),
    thumbnail_url: z.string().nullable().optional(),
    access: z.string().optional(),
    graph: workflowGraph.nullable().optional(),
    settings: z.record(z.string(), z.unknown()).nullable().optional(),
    run_mode: z.string().nullable().optional(),
    workspace_id: z.string().nullable().optional(),
    html_app: z.string().nullable().optional(),
    app_doc: z.record(z.string(), z.unknown()).nullable().optional(),
    baseUpdatedAt: z.string().optional()
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.tool_name !== undefined ||
      value.package_name !== undefined ||
      value.path !== undefined ||
      value.tags !== undefined ||
      value.description !== undefined ||
      value.thumbnail !== undefined ||
      value.thumbnail_url !== undefined ||
      value.access !== undefined ||
      value.graph !== undefined ||
      value.settings !== undefined ||
      value.run_mode !== undefined ||
      value.workspace_id !== undefined ||
      value.html_app !== undefined ||
      value.app_doc !== undefined,
    { message: "At least one field must be provided" }
  );
export type WorkflowPatch = z.input<typeof workflowPatch>;

export const workflowQuery = z.object({
  limit: z.number().int().min(1).max(1000).optional(),
  run_mode: z.string().min(1).optional(),
  tag: z.string().min(1).optional()
});
export type WorkflowQuery = z.input<typeof workflowQuery>;

// ── Jobs ────────────────────────────────────────────────────────────────────

export const jobRow = jobResponse;
export type JobRow = z.infer<typeof jobRow>;

export const jobQuery = z.object({
  limit: z.number().int().min(1).max(500).optional(),
  workflow_id: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  include_outputs: z.boolean().optional()
});
export type JobQuery = z.input<typeof jobQuery>;

// ── Threads ─────────────────────────────────────────────────────────────────

export const threadRow = threadResponse;
export type ThreadRow = z.infer<typeof threadRow>;

export const threadCreate = createThreadInput
  .omit({ project_id: true })
  .extend({
    id: z.string().min(1).optional()
  });
export type ThreadCreate = z.input<typeof threadCreate>;

export const threadPatch = z
  .object({
    title: z.string().min(1).optional()
  })
  .refine((value) => value.title !== undefined, {
    message: "At least one field must be provided"
  });
export type ThreadPatch = z.input<typeof threadPatch>;

export const threadQuery = z.object({
  limit: z.number().int().min(1).max(500).optional(),
  reverse: z.boolean().optional(),
  workflow_id: z.string().min(1).optional()
});
export type ThreadQuery = z.input<typeof threadQuery>;

// ── Messages ────────────────────────────────────────────────────────────────

export const messageRow = messageResponse;
export type MessageRow = z.infer<typeof messageRow>;

export const messageCreate = createMessageInput.extend({
  id: z.string().min(1).optional(),
  thread_id: z.string().min(1)
});
export type MessageCreate = z.input<typeof messageCreate>;

export const messageQuery = z.object({
  thread_id: z.string().min(1),
  limit: z.number().int().min(1).max(1000).optional(),
  reverse: z.boolean().optional()
});
export type MessageQuery = z.input<typeof messageQuery>;

// ── Projects ────────────────────────────────────────────────────────────────

export const projectRow = projectResponse.omit({ folder: true });
export type ProjectRow = z.infer<typeof projectRow>;

export const projectCreate = createProjectInput.omit({ location: true });
export type ProjectCreate = z.input<typeof projectCreate>;

export const projectPatch = patchProjectInput;
export type ProjectPatch = z.input<typeof projectPatch>;

export const projectQuery = z.object({
  limit: z.number().int().min(1).max(1000).optional(),
  archived: z.boolean().optional()
});
export type ProjectQuery = z.input<typeof projectQuery>;
