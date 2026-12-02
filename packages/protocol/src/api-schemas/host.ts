import { z } from "zod";
import { assetResponse, listInput as assetListInput } from "./assets.js";
import {
  createStoryboardInput,
  storyboardDocument,
  storyboardResponse
} from "./storyboards.js";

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
