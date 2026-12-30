/**
 * What a creator does with the takes of a clip: write notes on moments of a
 * take, turn them into the direction of the next one, and pick the take that
 * goes into the film. Rendering a take is `useRenderTake`.
 */

import {
  clipShotWindows,
  clipTakesOf,
  describeTakeNote,
  plainTakeDirection,
  takeNoteIsEmpty,
  takeNotesOf,
  type ClipEditMark,
  type ClipVersion,
  type Shot,
  type TakeNote
} from "@nodetool-ai/protocol";

import {
  layoutShot,
  shotSources,
  type RetargetShotSourceWindow,
  type ShotSource
} from "@nodetool-ai/timeline";
import { rpcRequest } from "../../lib/websocket/rpcRequest";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { useStoryboardStore } from "./StoryboardStore";
import { syncShotClipToTimeline } from "../storyboardTimelineSync";

export interface TakeTarget {
  boardId: string;
  /** The shot that owns the clip. */
  shotId: string;
}

/** Closer moments than this are the same paused picture. */
export const SAME_MOMENT_SECONDS = 0.05;

const DIRECTION_TIMEOUT_MS = 90_000;
const DIRECTION_MAX_TOKENS = 1200;

const shotsOf = (boardId: string): Shot[] =>
  useStoryboardStore.getState().getBoard(boardId)?.shots ?? [];

const shotOf = ({ boardId, shotId }: TakeTarget): Shot => {
  const shot = shotsOf(boardId).find((candidate) => candidate.id === shotId);
  if (!shot) {
    throw new Error("This shot no longer exists.");
  }
  return shot;
};

const writeNotes = (
  { boardId, shotId }: TakeTarget,
  update: (notes: readonly TakeNote[]) => TakeNote[]
): void =>
  useStoryboardStore.getState().setShotTakeNotes(boardId, shotId, update);

/**
 * Add a mark to the note at this moment of the take, or start a note there.
 * Returns the note's id.
 */
export const markTake = (
  target: TakeTarget,
  takeAssetId: string,
  seconds: number,
  mark?: ClipEditMark
): string => {
  const existing = takeNotesOf(shotOf(target), takeAssetId).find(
    (note) => Math.abs(note.seconds - seconds) < SAME_MOMENT_SECONDS
  );
  if (existing) {
    if (mark) {
      changeTakeNote(target, existing.id, { marks: [...existing.marks, mark] });
    }
    return existing.id;
  }
  const id = crypto.randomUUID();
  writeNotes(target, (notes) => [
    ...notes,
    {
      id,
      take_asset_id: takeAssetId,
      seconds,
      text: "",
      marks: mark ? [mark] : [],
      created_by: "user"
    }
  ]);
  return id;
};

export const changeTakeNote = (
  target: TakeTarget,
  noteId: string,
  change: Partial<Pick<TakeNote, "text" | "marks">>
): void =>
  writeNotes(target, (notes) =>
    notes.map((note) => (note.id === noteId ? { ...note, ...change } : note))
  );

export const removeTakeNote = (target: TakeTarget, noteId: string): void =>
  writeNotes(target, (notes) => notes.filter((note) => note.id !== noteId));

const pickShotGenerations = new Map<string, number>();
const pickQueues = new Map<string, Promise<unknown>>();

const shotGenKey = (boardId: string, shotId: string): string =>
  `${boardId}:${shotId}`;

const windowForShot = (
  shot: Shot,
  source: ShotSource | null
): RetargetShotSourceWindow | null | undefined => {
  if (!source) {
    return undefined;
  }
  if (source.windowMs !== null && source.availableMs !== null && source.availableMs > 0) {
    return {
      startSeconds: source.inPointMs / 1000,
      endSeconds: (source.inPointMs + source.availableMs) / 1000
    };
  }
  if (shot.covered_by) {
    const layout = layoutShot(shot, source);
    if (
      layout.inPointMs !== undefined &&
      layout.outPointMs !== undefined &&
      layout.outPointMs > layout.inPointMs
    ) {
      return {
        startSeconds: layout.inPointMs / 1000,
        endSeconds: layout.outPointMs / 1000
      };
    }
  }
  if (source.availableMs !== null && source.availableMs > 0) {
    return {
      startSeconds: source.inPointMs / 1000,
      endSeconds: (source.inPointMs + source.availableMs) / 1000
    };
  }
  // Standalone clip with no known duration: explicitly clear any obsolete
  // scene-clip window left on the timeline clip.
  return source.sourceShotId === shot.id &&
    source.windowMs === null &&
    source.inPointMs === 0
    ? null
    : undefined;
};

/**
 * Put a take into the film: it becomes the shot's clip, and the timeline clips
 * of every shot that plays from it follow. Timeline writes stay serialized per
 * board while superseding generations are tracked per affected shot, so rapid
 * picks on overlapping shots supersede cleanly without cancelling unrelated
 * shots' follower syncs.
 */
export const pickTake = async (
  { boardId, shotId }: TakeTarget,
  takeAssetId: string
): Promise<void> => {
  const index = clipTakesOf(shotOf({ boardId, shotId })).findIndex(
    (take) => take.asset_id === takeAssetId
  );
  if (index < 0) {
    throw new Error("This take no longer exists.");
  }
  const previousFollowerIds = shotsOf(boardId)
    .filter((shot) => shot.covered_by?.shot_id === shotId)
    .map((shot) => shot.id);
  useStoryboardStore.getState().acceptClipVersion(boardId, shotId, index);
  const playingShotIds = shotsOf(boardId)
    .filter((shot) => shot.id === shotId || shot.covered_by?.shot_id === shotId)
    .map((shot) => shot.id);
  const affectedShotIds = new Set<string>([
    shotId,
    ...previousFollowerIds,
    ...playingShotIds
  ]);
  const expectedGenerations = new Map<string, number>();
  for (const affectedId of affectedShotIds) {
    const key = shotGenKey(boardId, affectedId);
    const nextGen = (pickShotGenerations.get(key) ?? 0) + 1;
    pickShotGenerations.set(key, nextGen);
    expectedGenerations.set(affectedId, nextGen);
  }

  const run = async (): Promise<void> => {
    // One after the other: each one reads and writes the same timeline.
    for (const targetShotId of playingShotIds) {
      if (
        pickShotGenerations.get(shotGenKey(boardId, targetShotId)) !==
        expectedGenerations.get(targetShotId)
      ) {
        continue;
      }
      const shots = shotsOf(boardId);
      const shot = shots.find((candidate) => candidate.id === targetShotId);
      if (
        !shot ||
        (shot.id !== shotId && shot.covered_by?.shot_id !== shotId)
      ) {
        continue;
      }
      const sources = shotSources(shots);
      const sourceWindow = windowForShot(shot, sources.get(shot.id) ?? null);
      if (sourceWindow !== undefined) {
        await syncShotClipToTimeline(boardId, shot.id, takeAssetId, {
          sourceWindow
        });
      } else {
        await syncShotClipToTimeline(boardId, shot.id, takeAssetId);
      }
    }
  };

  const previous = pickQueues.get(boardId);
  const current = previous ? previous.then(run, run) : run();
  const cleanup = (): void => {
    if (pickQueues.get(boardId) === tail) {
      pickQueues.delete(boardId);
    }
  };
  const tail = current.then(cleanup, cleanup);
  pickQueues.set(boardId, tail);
  return current;
};

// ── The direction of the next take ───────────────────────────────────────────

const DIRECTION_SYSTEM_PROMPT = `You direct the next take of a short video clip. A reviewer watched the last take and wrote notes on moments of it. You get the prompt the clip is rendered with, the direction the last take added to it, and the notes. A note can come with its frame, with the reviewer's strokes and words drawn on it in a bright color.

Write the direction for the next take. It is added after the prompt and wins over it.
- The video model sees neither the last take nor these frames. Describe what must be seen on screen, as a fact, and name each thing by what it is and where it is.
- Never mention the notes, the marks, the reviewer or an earlier take. Say what happens, not what to avoid.
- Say in which shot and at which time each thing happens.
- Keep what the earlier direction asked for, unless a note changes it.
- Do not repeat the prompt, and add nothing the notes do not ask for.
Answer with the direction only, one short line for each point.`;

export interface TakeDirection {
  text: string;
  /** False when no language model answered and the notes stand as written. */
  written: boolean;
}

/**
 * Write the direction of the next take from the notes. The marked pictures go
 * to the language model only. Without a model, or when it fails, the creator's
 * own words and the places of the marks stand.
 */
export const writeTakeDirection = async (
  target: TakeTarget,
  take: ClipVersion,
  input: {
    /** What the clip is rendered with, without a take's direction. */
    prompt: string;
    clipSeconds: number;
    /** Data URLs of the marked frames, by note id. */
    pictures: ReadonlyMap<string, string>;
  },
  signal?: AbortSignal
): Promise<TakeDirection> => {
  const notes = takeNotesOf(shotOf(target), take.asset_id ?? "").filter(
    (note) => !takeNoteIsEmpty(note)
  );
  const previous = take.take?.direction ?? "";
  const windows = clipShotWindows(
    shotsOf(target.boardId),
    target.shotId,
    input.clipSeconds
  );
  const plain: TakeDirection = {
    text: plainTakeDirection(notes, previous, windows),
    written: false
  };
  const model =
    useStoryboardStore.getState().getBoard(target.boardId)?.directorModel ??
    useGlobalChatStore.getState().selectedModel;
  if (notes.length === 0) {
    // Another try with the same words. There is nothing to write.
    return { ...plain, written: true };
  }
  if (!model?.provider || !model.id) {
    return plain;
  }
  try {
    const answer = await rpcRequest(
      "generate_text",
      {
        provider: model.provider,
        model: model.id,
        system: DIRECTION_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: `PROMPT:\n${input.prompt}` },
              {
                type: "text",
                text: `DIRECTION OF THE LAST TAKE:\n${previous || "none"}`
              },
              ...notes.flatMap((note) => {
                const picture = input.pictures.get(note.id);
                return [
                  {
                    type: "text",
                    text: `NOTE. ${describeTakeNote(note, windows)}`
                  },
                  ...(picture
                    ? [
                        {
                          type: "image_url",
                          image: { type: "image", uri: picture }
                        }
                      ]
                    : [])
                ];
              })
            ]
          }
        ],
        max_tokens: DIRECTION_MAX_TOKENS
      },
      DIRECTION_TIMEOUT_MS,
      signal
    );
    const text = typeof answer.text === "string" ? answer.text.trim() : "";
    return text ? { text, written: true } : plain;
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    console.warn("New take: the language model wrote no direction.", error);
    return plain;
  }
};
