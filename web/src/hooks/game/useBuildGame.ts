/**
 * The Game flow's build: make a playable game from the reviewed design.
 *
 * It creates the template's game in the workflow's project, records the game
 * id on `settings.game` before anything is generated (so a reload or a retry
 * reuses that game instead of making a second one), then generates each image
 * slot through `games.generateAsset` — the same path the game editor's asset
 * panel uses, which stages the image, records its prompt and binds it on the
 * current draft. Every slot's prompt is `gameSlotPrompt` over the reviewed
 * subject, the chosen style's descriptor and the slot's cast member, the
 * builder the headless `build_game` graph uses.
 *
 * The game it creates is already the designed game: `createAdventureGame`
 * lays out rooms and corridors from the design's layout and seeds them with
 * gems, enemies, hazards and a sealed exit, with health, a win and a loss.
 * The wall slot is prepared as an edge-shaded tileset so every wall tile
 * shows its exposed sides.
 *
 * Slots are generated one at a time so a cancel stops spending at the next
 * slot. Each drawn slot records what it was drawn from on `drawn_slots`, so
 * a rebuild of the same game skips a slot whose art is still bound and whose
 * model and prompt are unchanged, and pays only for what changed. A rebuild
 * also re-lays out the level from the current design, keeping the art, and
 * renames the game when the creator changed the name. A slot that fails keeps the template's placeholder and is reported;
 * the build fails only when no image slot succeeded. The music slot is
 * generated after the art when a music model answers, and the level plays
 * silent otherwise. Sound effects keep the template's built-in sounds.
 *
 * Once the art is in, `bindAdventureArt` points every sprite, animation clip
 * and wall tile at the generated frames, and the build parks a prompt for the
 * game editor's assistant to playtest the game and tune it to the design.
 *
 * One build runs per workflow. The registry is module level because the step
 * that starts a build can unmount while it runs (the tab is closed, or the
 * host swaps), and a second click from a remounted step must not pay twice.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { bindAdventureArt, createAdventureGame } from "@nodetool-ai/game-runtime";
import {
  findNativeGameTemplate,
  gameSlotGenerationRequest,
  gameSlotPrompt,
  type GameSlotSpec,
  type GameStyleChoice
} from "@nodetool-ai/protocol";
import type {
  GameDesign,
  GameSetup
} from "@nodetool-ai/protocol/api-schemas/workflows.js";

import { useGameAssistantKickoffStore } from "../../stores/game/GameAssistantKickoffStore";
import { gameFinishPrompt } from "../../components/game/gameAssistantPrompt";
import { newDocumentId } from "../../lib/newDocumentId";
import { trpc, trpcClient } from "../../trpc/client";

/** The game document each native template starts from, built from the design. */
const TEMPLATE_DOCUMENTS: Record<
  string,
  (id: string, design: GameDesign) => ReturnType<typeof createAdventureGame>
> = {
  topdown: (id, design) =>
    createAdventureGame(id, {
      title: design.title.trim() || undefined,
      size: design.layout?.size,
      difficulty: design.layout?.difficulty
    })
};

/** Preparation that replaces a slot's default one in the build. */
const SLOT_PREPARATION: Record<string, Record<string, unknown>> = {
  // Sixteen edge-shaded variants, one per combination of exposed sides.
  wall: { tileset: { tileWidth: 32, tileHeight: 32, edges: 3 } }
};

/** The slots the build generates: every visual one. Sounds keep the template's. */
export const gameImageSlots = (
  slots: readonly GameSlotSpec[]
): GameSlotSpec[] =>
  slots.filter((slot) => slot.kind !== "sfx" && slot.kind !== "music");

/** The music slots the build generates after the art, when a music model answers. */
export const gameMusicSlots = (
  slots: readonly GameSlotSpec[]
): GameSlotSpec[] => slots.filter((slot) => slot.kind === "music");

export interface BuildGameInput {
  projectId: string;
  /** The game's name, also its tab title. */
  name: string;
  template: string;
  design: GameDesign;
  style: GameStyleChoice | null;
  imageModel: { provider: string; id: string };
  /** A game an earlier build of this workflow already made. */
  gameId?: string;
  /** What each slot of that game was drawn from, from `settings.game`. */
  drawnSlots?: Record<string, string>;
  /** Writes onto `settings.game`; the build records the game id with it. */
  setGame: (patch: Partial<GameSetup>) => Promise<void>;
  /** Words the build's refusals in the creator's language. */
  t: TFunction;
}

export interface BuildGameSlotFailure {
  slot: string;
  reason: string;
}

export interface BuildGameResult {
  gameId: string;
  name: string;
  projectId: string;
  /** Image slots that kept the template's placeholder, with why. */
  failures: BuildGameSlotFailure[];
  /** Music slots left silent because no music model answered, with why. */
  skipped: BuildGameSlotFailure[];
}

export interface BuildGameProgress {
  /** The slot being generated, as the creator reads it. */
  label: string;
  /** What is being made: art is drawn, the music loop is composed. */
  kind: "image" | "music";
  done: number;
  total: number;
}

interface BuildState {
  controller: AbortController;
  progress: BuildGameProgress | null;
  listeners: Set<() => void>;
}

interface ActiveBuild extends BuildState {
  promise: Promise<BuildGameResult>;
}

const activeBuilds = new Map<string, ActiveBuild>();

/** True while a build of this workflow is running, from any mount. */
export const isGameBuildLive = (workflowId: string): boolean =>
  activeBuilds.has(workflowId);

const notify = (build: BuildState): void => {
  for (const listener of build.listeners) {
    listener();
  }
};

/** How a slot reads in the progress line. */
const slotLabel = (slot: GameSlotSpec, design: GameDesign): string => {
  const member = design.cast.find((entry) => entry.slot_id === slot.id);
  return member?.name.trim() || slot.id;
};

/** What a slot is drawn from: the model, then the full prompt. */
export const slotSource = (
  model: { provider: string; id: string } | null,
  prompt: string
): string => `${model ? `${model.provider}:${model.id}` : "music"}\n${prompt}`;

/** The prompt an image slot is drawn from, and what records it as drawn. */
export const imageSlotSource = (
  slot: GameSlotSpec,
  design: GameDesign,
  style: GameStyleChoice | null,
  model: { provider: string; id: string }
): { prompt: string; source: string } => {
  const subject =
    design.slot_prompts.find((entry) => entry.slot_id === slot.id)?.prompt ??
    "";
  const { prompt } = gameSlotPrompt(slot, subject, style, design.cast);
  return { prompt, source: slotSource(model, prompt) };
};

/**
 * The image slots a rebuild will draw: those whose model or prompt changed
 * since they were drawn, and those whose art the game no longer holds. A
 * first build draws them all. `heldSlots` is undefined until the game is
 * read, and the record of what was drawn stands alone until then.
 */
export const gameSlotsToDraw = (
  slots: readonly GameSlotSpec[],
  design: GameDesign,
  style: GameStyleChoice | null,
  model: { provider: string; id: string },
  drawnSlots: Record<string, string> | undefined,
  heldSlots?: ReadonlySet<string>
): GameSlotSpec[] =>
  gameImageSlots(slots).filter(
    (slot) =>
      drawnSlots?.[slot.id] !==
        imageSlotSource(slot, design, style, model).source ||
      (heldSlots !== undefined && !heldSlots.has(slot.id))
  );

type AnyDocument = Awaited<
  ReturnType<typeof trpcClient.games.getDraft.query>
>["document"];

/** True when the slot holds generated art, not the template's placeholder. */
const isDrawn = (document: AnyDocument | null, slot: string): boolean => {
  const binding = document?.assets[slot];
  return binding !== undefined && !binding.assetId.startsWith("builtin:");
};

/**
 * The slots of a built game that hold generated art. The creator can unbind
 * art in the editor after a build, and a rebuild draws those slots again.
 * Undefined until the game is read, and when there is no game yet.
 */
export const useGameHeldArt = (
  gameId: string | undefined,
  enabled: boolean
): ReadonlySet<string> | undefined => {
  const { data } = trpc.games.getDraft.useQuery(
    { id: gameId ?? "" },
    { enabled: enabled && gameId !== undefined, staleTime: 0 }
  );
  return useMemo(
    () =>
      data
        ? new Set(
            Object.keys(data.document.assets).filter((slot) =>
              isDrawn(data.document, slot)
            )
          )
        : undefined,
    [data]
  );
};

/**
 * Lay a reused game out again from the current design and keep every piece
 * of generated art it holds, so a changed layout or title reaches the level
 * without paying for the art twice.
 */
const relayGame = async (
  gameId: string,
  input: BuildGameInput,
  createDocument: (id: string, design: GameDesign) => ReturnType<typeof createAdventureGame>,
  signal: AbortSignal
): Promise<AnyDocument | null> => {
  const draft = await trpcClient.games.getDraft.query({ id: gameId }, { signal });
  if (draft.game.name !== input.name) {
    await trpcClient.games.rename.mutate({ id: gameId, name: input.name }, { signal });
  }
  if (draft.document.schemaVersion === 3) {
    return draft.document;
  }
  const kept = Object.fromEntries(
    Object.entries(draft.document.assets).filter(
      ([, binding]) => !binding.assetId.startsWith("builtin:")
    )
  );
  const fresh = createDocument(draft.document.id, input.design);
  const document = { ...fresh, assets: { ...fresh.assets, ...kept } };
  await trpcClient.games.saveDraftDocument.mutate(
    { id: gameId, baseUpdatedAt: draft.game.draftUpdatedAt, document },
    { signal }
  );
  return document as AnyDocument;
};

const abortError = (): DOMException =>
  new DOMException("The build was canceled.", "AbortError");

const runBuild = async (
  input: BuildGameInput,
  build: BuildState
): Promise<BuildGameResult> => {
  const { signal } = build.controller;
  const template = findNativeGameTemplate(input.template);
  const createDocument = template ? TEMPLATE_DOCUMENTS[template.id] : undefined;
  if (!template || !createDocument) {
    throw new Error(
      input.t("flowShell.game.reasons.cannotBuild", {
        template: input.template
      })
    );
  }

  let gameId = input.gameId;
  // Art already drawn into a reused game, and what each piece was drawn from.
  let existing: AnyDocument | null = null;
  const drawn: Record<string, string> = {};
  if (gameId) {
    existing = await relayGame(gameId, input, createDocument, signal);
    Object.assign(drawn, input.drawnSlots ?? {});
  } else {
    const created = await trpcClient.games.create.mutate(
      {
        projectId: input.projectId,
        name: input.name,
        dimension: "2d",
        document: createDocument(newDocumentId(), input.design)
      },
      { signal }
    );
    gameId = created.game.id;
  }
  // Recorded before the first paid call, so a reload resumes on this game.
  await input.setGame({
    game_id: gameId,
    project_name: input.name,
    drawn_slots: { ...drawn }
  });
  const reuse = (slot: string, source: string): boolean =>
    drawn[slot] === source && isDrawn(existing, slot);
  const recordDrawn = async (slot: string, source: string): Promise<void> => {
    drawn[slot] = source;
    await input.setGame({ drawn_slots: { ...drawn } });
  };

  const slots = gameImageSlots(template.manifest.slots);
  const musicSlots = gameMusicSlots(template.manifest.slots);
  const failures: BuildGameSlotFailure[] = [];
  for (const [index, slot] of slots.entries()) {
    if (signal.aborted) {
      throw abortError();
    }
    build.progress = {
      label: slotLabel(slot, input.design),
      kind: "image",
      done: index,
      total: slots.length + musicSlots.length
    };
    notify(build);
    const { prompt, source } = imageSlotSource(
      slot,
      input.design,
      input.style,
      input.imageModel
    );
    const request = gameSlotGenerationRequest(slot);
    const preparation = SLOT_PREPARATION[slot.id] ?? request.preparation;
    if (reuse(slot.id, source)) {
      continue;
    }
    try {
      await trpcClient.games.generateAsset.mutate(
        {
          id: gameId,
          slot: slot.id,
          kind: "image",
          prompt,
          ...(preparation && { preparation }),
          provider: input.imageModel.provider,
          model: input.imageModel.id
        },
        { signal }
      );
      await recordDrawn(slot.id, source);
    } catch (cause) {
      if (signal.aborted) {
        throw abortError();
      }
      failures.push({
        slot: slot.id,
        reason: cause instanceof Error ? cause.message : String(cause)
      });
    }
  }
  if (slots.length > 0 && failures.length === slots.length) {
    throw new Error(
      input.t("flowShell.game.reasons.noArt", {
        reason: failures[0]?.reason ?? ""
      })
    );
  }
  // Music is a bonus: without a music model the level plays silent, and the
  // creator is not warned about art that never was.
  const skipped: BuildGameSlotFailure[] = [];
  for (const slot of musicSlots) {
    if (signal.aborted) {
      throw abortError();
    }
    build.progress = {
      label: slot.id,
      kind: "music",
      done: slots.length + musicSlots.indexOf(slot),
      total: slots.length + musicSlots.length
    };
    notify(build);
    const subject =
      input.design.slot_prompts.find((entry) => entry.slot_id === slot.id)
        ?.prompt ?? "";
    const prompt = gameSlotPrompt(slot, subject, null, []).prompt;
    const source = slotSource(null, prompt);
    if (reuse(slot.id, source)) {
      continue;
    }
    try {
      await trpcClient.games.generateAsset.mutate(
        { id: gameId, slot: slot.id, kind: "music", prompt },
        { signal }
      );
      await recordDrawn(slot.id, source);
    } catch (cause) {
      if (signal.aborted) {
        throw abortError();
      }
      skipped.push({
        slot: slot.id,
        reason: cause instanceof Error ? cause.message : String(cause)
      });
    }
  }
  // Point the sprites, clips and wall tiles at the frames the art was cut into.
  const draft = await trpcClient.games.getDraft.query({ id: gameId }, { signal });
  if (draft.document.schemaVersion !== 3) {
    await trpcClient.games.saveDraftDocument.mutate(
      {
        id: gameId,
        baseUpdatedAt: draft.game.draftUpdatedAt,
        document: bindAdventureArt(draft.document)
      },
      { signal }
    );
  }
  await input.setGame({ stage: "done" });
  // The room and its art are in; the editor's assistant builds the rest.
  useGameAssistantKickoffStore
    .getState()
    .queue(gameId, gameFinishPrompt(input.design, failures));
  return { gameId, name: input.name, projectId: input.projectId, failures, skipped };
};

/** Start a build for a workflow, or join the one already running. */
export const startGameBuild = (
  workflowId: string,
  input: BuildGameInput
): Promise<BuildGameResult> => {
  const running = activeBuilds.get(workflowId);
  if (running) {
    return running.promise;
  }
  const state: BuildState = {
    controller: new AbortController(),
    progress: null,
    listeners: new Set()
  };
  const build: ActiveBuild = Object.assign(state, {
    promise: runBuild(input, state).finally(() => {
      if (activeBuilds.get(workflowId) === build) {
        activeBuilds.delete(workflowId);
      }
      state.progress = null;
      notify(state);
    })
  });
  activeBuilds.set(workflowId, build);
  notify(build);
  return build.promise;
};

/** Stop the running build at its next slot. */
export const cancelGameBuild = (workflowId: string): void => {
  activeBuilds.get(workflowId)?.controller.abort();
};

export interface UseBuildGameResult {
  buildGame: (
    input: BuildGameInput,
    signal?: AbortSignal
  ) => Promise<BuildGameResult>;
  cancelBuild: () => void;
  building: boolean;
  progress: BuildGameProgress | null;
  /**
   * Why a build this mount joined but did not start failed. The step that
   * started it is gone, so nothing else would show the reason.
   */
  joinedError: string | null;
  dismissJoinedError: () => void;
}

export const useBuildGame = (workflowId: string): UseBuildGameResult => {
  const [, setVersion] = useState(0);
  const [subscribed, setSubscribed] = useState<ActiveBuild | null>(
    () => activeBuilds.get(workflowId) ?? null
  );
  const [joinedError, setJoinedError] = useState<string | null>(null);
  const startedHere = useRef<ActiveBuild | null>(null);

  // Follow the build that is running for this workflow, including one a
  // previous mount started.
  useEffect(() => {
    const build = subscribed ?? activeBuilds.get(workflowId) ?? null;
    if (!build) {
      return undefined;
    }
    const listener = () => setVersion((value) => value + 1);
    build.listeners.add(listener);
    let mounted = true;
    // A build this mount joined reports its failure here; the step that
    // started it already showed its own.
    build.promise.catch((cause: unknown) => {
      const aborted = cause instanceof DOMException && cause.name === "AbortError";
      if (mounted && startedHere.current !== build && !aborted) {
        setJoinedError(cause instanceof Error ? cause.message : String(cause));
      }
    });
    if (build !== subscribed) {
      setSubscribed(build);
    }
    return () => {
      mounted = false;
      build.listeners.delete(listener);
    };
  }, [subscribed, workflowId]);

  const buildGame = useCallback(
    (input: BuildGameInput, signal?: AbortSignal) => {
      const promise = startGameBuild(workflowId, input);
      const build = activeBuilds.get(workflowId) ?? null;
      startedHere.current = build;
      setJoinedError(null);
      setSubscribed(build);
      // The shell's Cancel aborts its own signal; that stops this build.
      signal?.addEventListener("abort", () => cancelGameBuild(workflowId), {
        once: true
      });
      return promise;
    },
    [workflowId]
  );

  const cancelBuild = useCallback(() => {
    cancelGameBuild(workflowId);
  }, [workflowId]);

  const dismissJoinedError = useCallback(() => setJoinedError(null), []);

  const live = subscribed !== null && activeBuilds.get(workflowId) === subscribed;
  return {
    buildGame,
    cancelBuild,
    building: live,
    progress: live ? subscribed.progress : null,
    joinedError,
    dismissJoinedError
  };
};

export default useBuildGame;
