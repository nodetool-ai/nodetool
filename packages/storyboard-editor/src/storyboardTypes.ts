import type {
  CreativeContext,
  OneTakeDirection,
  Scene,
  SceneClipDirection,
  Screenplay,
  Shot,
  StoryboardBeat
} from "@nodetool-ai/protocol";
import { SCENE_CLIP_MIN_SHOTS } from "@nodetool-ai/protocol";
import type {
  StoryboardImportSource,
  StoryboardSetupStage
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type {
  ImageModelValue,
  LanguageModelValue,
  VideoModelValue
} from "./modelTypes.js";

export interface StoryboardBoard {
  id: string;
  screenplay: Screenplay | null;
  shots: Shot[];
  title: string;
  brief: string;
  style: string;
  /** Shared product and reference direction persisted at the board root. */
  creativeContext?: CreativeContext;
  /**
   * Library entity (asset) ids applied to this board. Each shot's still/clip
   * prompt picks up the applicable entities' descriptors for consistency.
   */
  entityIds: string[];
  look_preset_ids?: string[];
  aspectRatio: string;
  /**
   * Where the board sits in the guided setup. A board built before the flow
   * existed, and one the flow has finished, both read "done".
   */
  setupStage: StoryboardSetupStage;
  /** Genre sits on the board, not the screenplay: it is picked before one exists. */
  genre: string;
  /** Language model the Director run uses. Null until the user picks one. */
  directorModel: LanguageModelValue | null;
  /** Image model every keyframe still is generated with. Null = node default. */
  imageModel: ImageModelValue | null;
  /** Video model every clip is generated with. Null = node default. */
  videoModel: VideoModelValue | null;
  activeShotId: string | null;
  /** Persisted timeline sequence this board was assembled into, if any. */
  timelineId: string | null;
  /**
   * The file this board's words were imported from (PRD § 7.6, § 7.7). It is
   * a contract, not a browser detail: `preserveWords` says the Director may
   * only add camera work, and every surface — the setup step, the Director
   * run, a headless caller — reads the same rule off the document.
   */
  importSource?: StoryboardImportSource | null;
  /** How many shots the Director is asked for. Missing reads as the default. */
  setupShotCount?: number;
  /** The inputs the current screenplay was directed from (PRD § 7.2). */
  setupDirectedFrom?: string | null;
  /** Ordered beat sheet planning pacing and entity continuity. */
  beats?: StoryboardBeat[];
  /**
   * The parts of the one-take prompt, when the board renders as one
   * continuous clip. `compileOneTake` builds the prompt from them.
   */
  oneTake?: OneTakeDirection;
  /**
   * Runs of 2 to 5 consecutive shots, each rendered as one clip. Settings a
   * scene clip leaves unset fall back to {@link oneTake}.
   */
  sceneClips?: SceneClipDirection[];
  /** Epoch ms of the last mutation; drives the sidebar's recency sort. */
  updatedAt: number;
}

/** The guided-setup fields one step writes. Omitted keys are left alone. */
export interface StoryboardSetupPatch {
  creative_context?: CreativeContext;
  production_review_fingerprint?: string;
  brief?: string;
  genre?: string;
  stage?: StoryboardSetupStage;
  /** The Director's length, in shots. */
  shotCount?: number;
  /** What the current screenplay was directed from, or null to forget it. */
  directedFrom?: string | null;
  /** The file the words came from, or null when there is no import left. */
  importSource?: StoryboardImportSource | null;
}

/**
 * The parts of a board its Markdown text writes. Everything else on the board
 * (models, setup state, one-take direction) stays as it is.
 */
export type StoryboardTextEdit = Pick<
  StoryboardBoard,
  | "screenplay"
  | "shots"
  | "brief"
  | "style"
  | "entityIds"
  | "aspectRatio"
  | "genre"
  | "look_preset_ids"
>;

/** The scene fields the surface edits; a scene carries no order of its own. */
export type ScenePatch = Partial<Pick<Scene, "slugline" | "lighting">>;

export interface ShotDraftCommit {
  shot: Partial<Shot>;
  sceneId: string | null;
  lighting?: string;
}

export interface StoryboardSnapshotCache {
  set(boardId: string, revision: string, board: StoryboardBoard): void;
  clear(boardId: string): void;
}

/** A board with nothing on it: the defaults every way of making a board starts from. */
export const blankStoryboardFields = (): Omit<
  StoryboardBoard,
  "id" | "updatedAt" | "look_preset_ids"
> => ({
  screenplay: null,
  shots: [],
  title: "",
  brief: "",
  style: "",
  entityIds: [],
  aspectRatio: "16:9",
  setupStage: "done",
  genre: "",
  directorModel: null,
  imageModel: null,
  videoModel: null,
  activeShotId: null,
  timelineId: null
});

export const emptyBoard = (id: string): StoryboardBoard => ({
  ...blankStoryboardFields(),
  id,
  look_preset_ids: [],
  updatedAt: Date.now()
});

/** Same generated asset: matched by asset_id when present, else by uri. */
export const sameMediaRef = (
  a: { asset_id?: string | null; uri?: string },
  b: { asset_id?: string | null; uri?: string }
): boolean => (b.asset_id ? a.asset_id === b.asset_id : a.uri === b.uri);

/**
 * Put `sceneClip` in the list: replace the one with its id in place, or
 * append it. Every other scene clip gives up the shots it shares with it,
 * keeps the longest unbroken part of its run that is left, and drops when no
 * part holds two shots. Keeping both ends of a run split in the middle would
 * leave a clip whose shots are no longer next to each other.
 */
export const upsertSceneClip = (
  sceneClips: readonly SceneClipDirection[],
  sceneClip: SceneClipDirection
): SceneClipDirection[] => {
  const taken = new Set(sceneClip.shot_ids);
  const others = sceneClips.flatMap((clip): SceneClipDirection[] => {
    if (clip.id === sceneClip.id) {
      return [sceneClip];
    }
    if (!clip.shot_ids.some((id) => taken.has(id))) {
      return [clip];
    }
    let shotIds: string[] = [];
    let part: string[] = [];
    for (const id of [...clip.shot_ids, null]) {
      if (id !== null && !taken.has(id)) {
        part.push(id);
        continue;
      }
      if (part.length > shotIds.length) {
        shotIds = part;
      }
      part = [];
    }
    return shotIds.length >= SCENE_CLIP_MIN_SHOTS
      ? [{ ...clip, shot_ids: shotIds }]
      : [];
  });
  return others.some((clip) => clip.id === sceneClip.id)
    ? others
    : [...others, sceneClip];
};
