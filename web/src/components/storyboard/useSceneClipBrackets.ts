/**
 * useSceneClipBrackets
 *
 * The behavior behind the brackets, shared by the storyboard grid and the
 * canvas row: which shots are bracketed, what each cell shows, and what
 * dragging, the menu, the transition field and playback do.
 *
 * An automatic group is only computed. It becomes a saved scene clip when the
 * creator changes it here, or renders it.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import {
  clipShotWindowAt,
  clipShotWindows,
  sceneClipDurationFor,
  sceneClipGroups,
  sceneClipShotSeconds
} from "@nodetool-ai/protocol";
import type {
  SceneClipDirection,
  SceneClipGroup,
  Shot,
  VideoRef
} from "@nodetool-ai/protocol";

import {
  upsertSceneClip,
  useStoryboardStore
} from "../../stores/storyboard/StoryboardStore";
import { useSceneClipPlaybackStore } from "../../stores/storyboard/SceneClipPlaybackStore";
import { useSceneClipModel } from "../../hooks/storyboard/useSceneClipModel";
import { useMeasuredShots } from "../../hooks/storyboard/useShotDuration";
import { sceneClipMaxSeconds } from "../../hooks/storyboard/sceneClipBatch";
import { sceneClipStatus } from "./sceneClips";
import {
  joinedSceneClipRun,
  resizeSceneClipRun,
  sceneClipStepTarget,
  sceneClipWithRun,
  splitSceneClip,
  type SceneClipEdge
} from "./sceneClipRunEdits";
import type { SceneClipBracketProps } from "./SceneClipBracket";

export interface OpenSceneClipArgs {
  boardId: string;
  ownerShotId: string;
  atSeconds: number;
}

export interface SceneClipDraft {
  sceneShots: Shot[];
  clip: SceneClipDirection;
  saved: boolean;
}

export interface SceneClipBracketOptions {
  boardId: string;
  /** Names this surface for playback. Defaults to a fresh id. */
  surfaceId?: string;
  readOnly?: boolean;
  /** Opens a group's settings. */
  onOpenDraft: (draft: SceneClipDraft) => void;
  /**
   * Opens a rendered clip at a time. Absent: the group's settings, which show
   * the clip.
   */
  onOpenClip?: (args: OpenSceneClipArgs) => void;
  /** Names the button that opens a rendered clip. */
  openClipLabel?: string;
  /** Called after a change the surface has to persist itself. */
  onChange?: () => void;
}

/** What a cell needs that does not depend on where the surface places it. */
export type SceneClipCell = Omit<
  SceneClipBracketProps,
  "continuedBefore" | "continuedAfter" | "overhang"
>;

export interface SceneClipBrackets {
  /** Every bracketed shot's cell, keyed by shot id. */
  cells: ReadonlyMap<string, SceneClipCell>;
  /** Lone shots that can group with the next one, with the action. */
  groupable: ReadonlyMap<string, () => void>;
  /** The clip playing on this surface, or null. */
  stage: {
    locator: VideoRef;
    currentShotId: string;
    paused: boolean;
    cue: { seconds: number };
    onTimeUpdate: (seconds: number) => void;
    onToggle: () => void;
  } | null;
}

interface SceneClipDrag {
  edge: SceneClipEdge;
  clip: SceneClipDirection;
  /** The run as the drag started, so an unmoved handle saves nothing. */
  from: string;
}

/** A jump stops short of the end, where playback closes. */
const END_MARGIN_SECONDS = 0.2;

const NO_SHOTS: readonly Shot[] = [];
const NO_CLIPS: readonly SceneClipDirection[] = [];

/** The length of the owner's clip, as far as the board knows it. */
const clipSeconds = (
  shots: readonly Shot[],
  owner: Shot,
  ids: readonly string[]
): number =>
  owner.clip?.duration ??
  Math.max(
    ...shots.map((shot) =>
      shot.covered_by?.shot_id === owner.id
        ? (shot.covered_by.end_seconds ?? 0)
        : 0
    ),
    shots
      .filter((shot) => ids.includes(shot.id))
      .reduce((sum, shot) => sum + sceneClipShotSeconds(shot), 0)
  );

export function useSceneClipBrackets({
  boardId,
  surfaceId: givenSurfaceId,
  readOnly,
  onOpenDraft,
  onOpenClip,
  openClipLabel,
  onChange
}: SceneClipBracketOptions): SceneClipBrackets {
  const { t, i18n } = useTranslation();
  const ownId = useId();
  const surfaceId = givenSurfaceId ?? ownId;
  const storedShots = useStoryboardStore(
    (state) => state.boards[boardId]?.shots ?? NO_SHOTS
  );
  // Grouping and lengths count audio-timed shots at their takes' length.
  const shots = useMeasuredShots(boardId, storedShots);
  const savedClips = useStoryboardStore(
    (state) => state.boards[boardId]?.sceneClips ?? NO_CLIPS
  );
  const { model, catalog } = useSceneClipModel(boardId);
  const maxSeconds = sceneClipMaxSeconds(model, catalog);
  const durations = useMemo(
    () =>
      catalog.find(
        (entry) => entry.id === model?.id && entry.provider === model.provider
      )?.durations,
    [catalog, model]
  );

  // The run being dragged, shown before it is saved.
  const [drag, setDrag] = useState<SceneClipDrag | null>(null);
  const [focusHandle, setFocusHandle] = useState<string | null>(null);

  const clips = useMemo(
    () => (drag ? upsertSceneClip(savedClips, drag.clip) : [...savedClips]),
    [savedClips, drag]
  );
  const groups = useMemo(
    () => sceneClipGroups(shots, clips, { maxSeconds }),
    [shots, clips, maxSeconds]
  );

  /** The group as a saved entry, which an automatic group becomes on change. */
  const entryOf = useCallback(
    (group: SceneClipGroup): SceneClipDirection =>
      group.clip ?? {
        id: crypto.randomUUID(),
        prompt: "",
        shot_ids: group.shot_ids
      },
    []
  );

  const save = useCallback(
    (...entries: SceneClipDirection[]) => {
      const store = useStoryboardStore.getState();
      for (const entry of entries) {
        store.setSceneClip(boardId, entry);
      }
      onChange?.();
    },
    [boardId, onChange]
  );

  const openDraft = useCallback(
    (group: SceneClipGroup) => {
      const run = shots.filter((shot) => group.shot_ids.includes(shot.id));
      const sceneId = run[0]?.scene_id ?? null;
      const clip = entryOf(group);
      const total = run.reduce(
        (sum, shot) => sum + sceneClipShotSeconds(shot),
        0
      );
      const offered = sceneClipDurationFor(total, durations);
      onOpenDraft({
        sceneShots: shots
          .filter((shot) => (shot.scene_id ?? null) === sceneId)
          .sort((a, b) => a.index - b.index),
        clip:
          !group.clip && offered
            ? { ...clip, duration_seconds: offered }
            : clip,
        saved: group.clip !== null
      });
    },
    [shots, durations, entryOf, onOpenDraft]
  );

  const openClip = useCallback(
    (group: SceneClipGroup, atSeconds: number) => {
      const ownerShotId = group.shot_ids[0];
      if (onOpenClip) {
        onOpenClip({ boardId, ownerShotId, atSeconds });
      } else {
        openDraft(group);
      }
    },
    [boardId, onOpenClip, openDraft]
  );

  // ── Dragging an end ───────────────────────────────────────────────────
  const dragRef = useRef<SceneClipDrag | null>(null);
  const setDragged = useCallback((next: SceneClipDrag | null) => {
    dragRef.current = next;
    setDrag(next);
  }, []);
  const startDrag = useCallback(
    (group: SceneClipGroup, edge: SceneClipEdge) => {
      const clip = entryOf(group);
      setDragged({ edge, clip, from: clip.shot_ids.join() });
    },
    [entryOf, setDragged]
  );
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) {
      return;
    }
    const move = (event: PointerEvent): void => {
      const current = dragRef.current;
      const target = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-bracket-shot-id]")
        ?.dataset.bracketShotId;
      if (!current || !target) {
        return;
      }
      const ids = resizeSceneClipRun(
        shots,
        current.clip.shot_ids,
        current.edge,
        target
      );
      if (ids.join() !== current.clip.shot_ids.join()) {
        setDragged({
          ...current,
          clip: sceneClipWithRun(current.clip, ids)
        });
      }
    };
    const up = (): void => {
      const current = dragRef.current;
      setDragged(null);
      if (current && current.clip.shot_ids.join() !== current.from) {
        save(current.clip);
      }
    };
    const cancel = (): void => setDragged(null);
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        cancel();
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [dragging, shots, save, setDragged]);

  // A keyboard resize moves the handle to another cell: keep the focus on it.
  useEffect(() => {
    if (focusHandle) {
      document
        .querySelector<HTMLElement>(`[data-bracket-handle="${focusHandle}"]`)
        ?.focus();
      setFocusHandle(null);
    }
  }, [focusHandle, groups]);

  // ── Playback ──────────────────────────────────────────────────────────
  const playback = useSceneClipPlaybackStore((state) =>
    state.playback?.surfaceId === surfaceId ? state.playback : null
  );
  const play = useSceneClipPlaybackStore((state) => state.play);
  const seek = useSceneClipPlaybackStore((state) => state.seek);
  const jump = useSceneClipPlaybackStore((state) => state.jump);
  const togglePaused = useSceneClipPlaybackStore((state) => state.togglePaused);
  const stopPlayback = useSceneClipPlaybackStore((state) => state.stop);
  useEffect(() => () => stopPlayback(surfaceId), [stopPlayback, surfaceId]);

  const playingGroup = groups.find((group) => group.id === playback?.groupId);
  const playingOwner = shots.find(
    (shot) => shot.id === playingGroup?.shot_ids[0]
  );
  const windows = useMemo(
    () =>
      playingGroup && playingOwner
        ? clipShotWindows(
            shots,
            playingOwner.id,
            clipSeconds(shots, playingOwner, playingGroup.shot_ids)
          )
        : [],
    [shots, playingGroup, playingOwner]
  );

  const onTimeUpdate = useCallback(
    (seconds: number) => {
      const end = windows.at(-1)?.end_seconds ?? 0;
      const window = clipShotWindowAt(windows, seconds);
      // A rounded clip length can end a fraction before the last window does.
      if (!window || seconds >= end - 0.1) {
        stopPlayback(surfaceId);
        return;
      }
      seek(seconds, window.shot_id);
    },
    [windows, seek, stopPlayback, surfaceId]
  );

  // ── Cells ─────────────────────────────────────────────────────────────
  const number = useCallback(
    (value: number) =>
      new Intl.NumberFormat(i18n.language, {
        maximumFractionDigits: 1
      }).format(value),
    [i18n.language]
  );

  const { cells, groupable } = useMemo(() => {
    const ordered = [...shots].sort((a, b) => a.index - b.index);
    const byId = new Map(ordered.map((shot) => [shot.id, shot]));
    const sceneNumber = new Map<string, number>();
    const counts = new Map<string | null, number>();
    for (const shot of ordered) {
      const scene = shot.scene_id ?? null;
      const next = (counts.get(scene) ?? 0) + 1;
      counts.set(scene, next);
      sceneNumber.set(shot.id, next);
    }
    const groupAt = new Map<string, SceneClipGroup>();
    for (const group of groups) {
      for (const id of group.shot_ids) {
        groupAt.set(id, group);
      }
    }
    const nextShot = (id: string): Shot | undefined =>
      ordered[ordered.findIndex((shot) => shot.id === id) + 1];
    /** The shots right after `id` that a join would take: a group or one. */
    const following = (id: string): string[] => {
      const next = nextShot(id);
      return next ? (groupAt.get(next.id)?.shot_ids ?? [next.id]) : [];
    };

    const result = new Map<string, SceneClipCell>();
    for (const group of groups) {
      const run = group.shot_ids.flatMap((id) => byId.get(id) ?? []);
      const owner = run[0];
      if (!owner) {
        continue;
      }
      const status = group.clip
        ? sceneClipStatus(shots, group.clip)
        : "automatic";
      const statusLabel =
        status === "automatic"
          ? t("sceneClipBracket.automatic")
          : t(`screens4_14.storyboard.sceneClip.status.${status}`);
      const total = run.reduce(
        (sum, shot) => sum + sceneClipShotSeconds(shot),
        0
      );
      const seconds =
        status === "rendered"
          ? clipSeconds(shots, owner, group.shot_ids)
          : (group.clip?.duration_seconds ??
            sceneClipDurationFor(total, durations) ??
            total);
      const lengthLabel = t("sceneClipBracket.length", {
        count: run.length,
        duration: t("screens4_14.storyboard.sceneClip.seconds", {
          value: number(seconds)
        })
      });
      const playing = playback?.groupId === group.id;

      const actions: SceneClipCell["actions"][number][] = [
        {
          key: "open",
          label: t("sceneClipBracket.open"),
          onSelect: () => openDraft(group)
        }
      ];
      if (!readOnly) {
        const resize = (
          key: string,
          labelKey: string,
          edge: SceneClipEdge,
          delta: number
        ): void => {
          const target = sceneClipStepTarget(
            shots,
            group.shot_ids,
            edge,
            delta
          );
          if (!target) {
            return;
          }
          const ids = resizeSceneClipRun(shots, group.shot_ids, edge, target);
          if (ids.join() === group.shot_ids.join()) {
            return;
          }
          actions.push({
            key,
            label: t(labelKey),
            onSelect: () => save(sceneClipWithRun(entryOf(group), ids))
          });
        };
        resize("addPrevious", "sceneClipBracket.addPrevious", "start", -1);
        resize("addNext", "sceneClipBracket.addNext", "end", 1);
        resize("removeFirst", "sceneClipBracket.removeFirst", "start", 1);
        resize("removeLast", "sceneClipBracket.removeLast", "end", -1);
        for (let after = 1; after < group.shot_ids.length; after++) {
          actions.push({
            key: `split-${after}`,
            label: t("sceneClipBracket.splitAfter", {
              number: sceneNumber.get(group.shot_ids[after - 1])
            }),
            onSelect: () =>
              save(
                ...splitSceneClip(entryOf(group), after, () =>
                  crypto.randomUUID()
                )
              )
          });
        }
        const rest = following(group.shot_ids[group.shot_ids.length - 1]);
        const joined =
          rest.length > 0
            ? joinedSceneClipRun(shots, group.shot_ids, rest)
            : null;
        if (joined) {
          actions.push({
            key: "join",
            label: t("sceneClipBracket.joinNext"),
            onSelect: () => save(sceneClipWithRun(entryOf(group), joined))
          });
        }
      }

      const rendered = status === "rendered" && Boolean(owner.clip);
      const spans = rendered ? clipShotWindows(shots, owner.id, seconds) : [];
      const totalSeconds = spans.at(-1)?.end_seconds ?? 0;
      const at = playing ? (playback?.seconds ?? 0) : 0;
      const seekTo = (target: number): void => {
        const to = Math.max(
          0,
          Math.min(target, totalSeconds - END_MARGIN_SECONDS)
        );
        const shotId = clipShotWindowAt(spans, to)?.shot_id ?? owner.id;
        if (playing) {
          jump(to, shotId);
          return;
        }
        play({
          surfaceId,
          boardId,
          groupId: group.id,
          seconds: to,
          currentShotId: shotId,
          paused: false,
          cue: { seconds: to },
          toggle: togglePaused
        });
      };
      run.forEach((shot, index) => {
        const span = spans.find((window) => window.shot_id === shot.id);
        result.set(shot.id, {
          groupId: group.id,
          status,
          statusLabel,
          lengthLabel,
          shotNumber: sceneNumber.get(shot.id) ?? index + 1,
          first: index === 0,
          last: index === run.length - 1,
          player: span
            ? {
                startSeconds: span.start_seconds,
                endSeconds: span.end_seconds,
                totalSeconds,
                atSeconds: at,
                playing: playing && !playback?.paused,
                current: (playing ? playback?.currentShotId : owner.id) === shot.id,
                onToggle: () => (playing ? togglePaused() : seekTo(0)),
                onSeek: seekTo,
                openLabel: openClipLabel ?? t("sceneClipBracket.openShort"),
                onOpen: () => {
                  stopPlayback(surfaceId);
                  openClip(group, at);
                }
              }
            : undefined,
          transition: shot.end_state ?? "",
          readOnly,
          actions,
          onTransitionChange: (value) => {
            useStoryboardStore
              .getState()
              .updateShot(boardId, shot.id, { end_state: value });
            onChange?.();
          },
          onResizeStart: (edge) => startDrag(group, edge),
          onResizeStep: (edge, delta) => {
            const target = sceneClipStepTarget(
              shots,
              group.shot_ids,
              edge,
              delta
            );
            const ids = target
              ? resizeSceneClipRun(shots, group.shot_ids, edge, target)
              : group.shot_ids;
            if (ids.join() === group.shot_ids.join()) {
              return;
            }
            const entry = sceneClipWithRun(entryOf(group), ids);
            save(entry);
            setFocusHandle(`${edge}:${entry.id}`);
          }
        });
      });
    }

    const lone = new Map<string, () => void>();
    if (!readOnly) {
      for (const shot of ordered) {
        const next = nextShot(shot.id);
        if (groupAt.has(shot.id) || !next) {
          continue;
        }
        const joined = joinedSceneClipRun(shots, [shot.id], following(shot.id));
        if (joined) {
          lone.set(shot.id, () =>
            save({
              ...(groupAt.get(next.id)?.clip ?? {
                id: crypto.randomUUID(),
                prompt: ""
              }),
              shot_ids: joined
            })
          );
        }
      }
    }
    return { cells: result, groupable: lone };
  }, [
    shots,
    groups,
    durations,
    readOnly,
    playback,
    windows,
    t,
    number,
    boardId,
    surfaceId,
    save,
    entryOf,
    openDraft,
    openClip,
    startDrag,
    play,
    jump,
    togglePaused,
    openClipLabel,
    stopPlayback,
    onChange
  ]);

  const currentShotId = playback?.currentShotId;
  const paused = playback?.paused ?? false;
  const cue = playback?.cue;
  const locator = playingOwner?.clip;
  const stage = useMemo(
    () =>
      currentShotId && cue && locator
        ? {
            locator,
            currentShotId,
            paused,
            cue,
            onTimeUpdate,
            onToggle: togglePaused
          }
        : null,
    [currentShotId, paused, cue, locator, onTimeUpdate, togglePaused]
  );

  return { cells, groupable, stage };
}
