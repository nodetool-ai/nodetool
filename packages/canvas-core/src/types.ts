/**
 * Creative Canvas document model.
 *
 * A board is a free spatial layout of media, text and ink. Nothing on it
 * executes: layout, creative history (`derived_from`) and decisions are data.
 * Media bytes live outside the document and are referenced by `mediaKey`.
 */

export type CanvasItemType =
  | "image"
  | "svg"
  | "text"
  | "note"
  | "frame"
  | "ink"
  | "slot"
  | "linked"
  | "storyboard-strip"
  | "storyboard-shot"
  | "take";

export type LinkedResourceKind =
  | "asset"
  | "sketch"
  | "storyboard"
  | "shot"
  | "timeline"
  | "script"
  | "workflow"
  | "document"
  | "entity";

export type CreatedBy = "user" | "agent";

export type DecisionStatus = "candidate" | "picked" | "set_aside" | "approved";

export type ImageUploadStatus = "pending" | "failed";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Layout and drag operations need only the box and its position in a hierarchy. */
export interface CanvasBox extends Rect {
  id: string;
  type?: string;
  /** Child coordinates are local to the parent. */
  parentId?: string;
  /** When true, the box cannot be moved directly or carried by a container. */
  locked?: boolean;
}

interface CanvasItemBase extends CanvasBox {
  type: CanvasItemType;
  createdBy: CreatedBy;
}

export interface ImageItem extends CanvasItemBase {
  type: "image";
  mediaKey: string;
  caption?: string;
  status?: DecisionStatus;
  reason?: string;
  /** The request that produced this image, when generated. */
  requestId?: string;
  /**
   * The library asset holding the same bytes, once the image has been
   * exported for the agent or was placed from an asset.
   */
  assetId?: string;
  /**
   * Upload state for local IndexedDB images not yet synced to the server
   * asset store. Cleared once `assetId` is recorded.
   */
  uploadStatus?: ImageUploadStatus;
  /** Reason the last image upload attempt failed. */
  uploadError?: string;
  /**
   * The shot this image was chosen for. It stays when another image is chosen
   * later, so the canvas keeps the choice.
   */
  usedInShot?: { storyboardId: string; shotId: string; sceneId?: string };
}

export interface SvgItem extends CanvasItemBase {
  type: "svg";
  /** Sanitized SVG markup (`<svg ...>...</svg>`). */
  svg: string;
  title?: string;
  caption?: string;
  status?: DecisionStatus;
  reason?: string;
}

export interface TextItem extends CanvasItemBase {
  type: "text";
  content: string;
}

export interface NoteItem extends CanvasItemBase {
  type: "note";
  content: string;
  /**
   * The spot on the parent item this note talks about, as fractions of the
   * parent's size, so it survives a resize. Only set with `parentId`.
   */
  pin?: { x: number; y: number };
}

export interface FrameItem extends CanvasItemBase {
  type: "frame";
  title: string;
}

export type InkColor = "red" | "amber" | "blue" | "white" | "black";

export interface InkItem extends CanvasItemBase {
  type: "ink";
  /** Points relative to the item's own origin. */
  points: [number, number][];
  /** Optional stroke color; defaults to red. */
  color?: InkColor;
  /** Words typed right after the stroke. They belong to it. */
  text?: string;
}

/** A reserved output place, filled when its result arrives. */
export interface SlotItem extends CanvasItemBase {
  type: "slot";
  requestId: string;
  index: number;
  error?: string;
}

/** A live-linked NodeTool asset or document; edits elsewhere update it here. */
export interface LinkedItem extends CanvasItemBase {
  type: "linked";
  kind: LinkedResourceKind;
  refId: string;
  /** Shot id when `kind === "shot"`. */
  shotId?: string;
  title?: string;
  contentType?: string;
  projectId?: string;
  filePath?: string;
  status?: DecisionStatus;
  reason?: string;
}

export interface StoryboardStripItem extends CanvasItemBase {
  type: "storyboard-strip";
  storyboardId: string;
  /** When set, renders only this scene; when omitted, renders all scenes stacked vertically. */
  sceneId?: string;
  /** Optional shot to highlight/focus (e.g. from "Explore on canvas" on a shot). */
  focusShotId?: string;
  /** Collapsed scene ids persisted with the canvas. */
  collapsedSceneIds?: string[];
}

export interface StoryboardShotItem extends CanvasItemBase {
  type: "storyboard-shot";
  storyboardId: string;
  shotId: string;
  sceneId?: string;
  /** The StoryboardStripItem that owns/syncs this shot node. */
  stripId: string;
  status?: DecisionStatus;
  reason?: string;
}

/**
 * One take of a shot's clip. The take, its notes and which one is in the film
 * live in the storyboard; this card only names it.
 */
export interface TakeItem extends CanvasItemBase {
  type: "take";
  storyboardId: string;
  /** The shot that owns the clip. */
  shotId: string;
  /** The rendered take. */
  assetId?: string;
  /** `ClipVersion.take.id`, for a card made before its render finished. */
  takeId?: string;
  /** The still this clip starts from, for a clip made from an image card. */
  stillAssetId?: string;
  /** This take was in the film before another one was chosen. */
  wasInFilm?: boolean;
}

export type CanvasItem =
  | ImageItem
  | SvgItem
  | TextItem
  | NoteItem
  | FrameItem
  | InkItem
  | SlotItem
  | LinkedItem
  | StoryboardStripItem
  | StoryboardShotItem
  | TakeItem;

export type RelationshipType = "annotation" | "derived_from";

export interface CanvasRelationship {
  id: string;
  source: string;
  target: string;
  type: RelationshipType;
  label?: string;
}

export const REFERENCE_ROLES = [
  "subject",
  "style",
  "lighting",
  "composition",
  "reference"
] as const;

export type ReferenceRole = (typeof REFERENCE_ROLES)[number];

export interface GenerationInput {
  itemId: string;
  role: ReferenceRole;
}

/** One creative request: ordered inputs with roles and reserved outputs. */
export interface GenerationRequest {
  id: string;
  prompt: string;
  inputs: GenerationInput[];
  count: number;
  frameId: string;
  slotIds: string[];
  createdAt: number;
  /** Direct `generate_media` request ("image") vs local mock ("simulate"). */
  kind?: "image" | "simulate";
  model?: { provider: string; id: string; name?: string };
  aspectRatio?: string;
  resolution?: string;
}

/** A finished generation whose slot is no longer on the board, kept recoverable for the user. */
export interface RecoverableCompletion {
  slotId: string;
  requestId?: string;
  assetId?: string;
  mediaKey: string;
  kind?: GenerationRequest["kind"];
  prompt?: string;
  caption?: string;
  width: number;
  height: number;
  completedAt: number;
}

export interface CanvasDocument {
  id: string;
  title: string;
  revision: number;
  projectId?: string;
  updatedAt?: string;
  items: CanvasItem[];
  relationships: CanvasRelationship[];
  requests: GenerationRequest[];
  /**
   * Short number for each item and arrow, by id. Kept apart from the undo
   * snapshots and never reused, so "7" means the same thing for the life of
   * the canvas.
   */
  tags: Record<string, number>;
  nextTag: number;
  viewport: { x: number; y: number; zoom: number };
  /** Paid or completed generations that finished after their slot was undone or branched away. */
  recoverableCompletions?: RecoverableCompletion[];
}

export type CanvasTool = "select" | "hand" | "text" | "note" | "pen" | "arrow";
