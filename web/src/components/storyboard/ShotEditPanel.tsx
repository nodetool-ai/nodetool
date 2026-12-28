/**
 * ShotEditPanel
 *
 * The shot editor the board opens in an overlay over itself. A header bar
 * carries the way back, the step to the previous and next shot, and the save
 * actions. Under it, the form sits in a left column (description, cast,
 * dialogue, shot details, an Advanced fold for notes and graphics, script
 * lines) and the viewer with
 * the takes gallery fills the right. Each column scrolls on its own.
 *
 * The two rows are a **draft**. Nothing typed here reaches the board until
 * `Save`, which writes the whole shot in one `updateShot` — one store update,
 * one undo step, so a creator who changes five fields undoes five fields
 * together rather than one keystroke at a time. `Regenerate` saves, then asks
 * for the still model and renders from what was saved, never from what is on
 * screen. Closing dirty asks.
 *
 * What is *not* draft state, because it is already a committed act: choosing a
 * version, deleting one, flipping, and uploading. Those write straight through,
 * as they do on the board.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { shotRenderMode } from "@nodetool-ai/protocol";
import type { Entity, Scene, Shot } from "@nodetool-ai/protocol";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import StopOutlinedIcon from "@mui/icons-material/StopOutlined";

import {
  Box,
  Button,
  Card,
  Caption,
  Chip,
  CloseButton,
  CollapsibleSection,
  Dialog,
  EditorButton,
  EditorMenu,
  FlexColumn,
  FlexRow,
  Label,
  MenuItemPrimitive,
  ScrollArea,
  Text,
  TextArea,
  ToolbarIconButton,
  Tooltip,
  SPACING,
  EYEBROW
} from "../ui_primitives";
import { colorForType } from "../../config/data_types";
import ShotGraphicsEditor from "./ShotGraphicsEditor";
import ShotEditViewer, { type ShotEditMedium } from "./ShotEditViewer";
import ShotEditTable, { ShotAdvancedFields } from "./ShotEditTable";
import ShotEntitiesField from "./ShotEntitiesField";
import ShotTakesGallery from "./ShotTakesGallery";
import ShotStillModifyPanel, {
  type StillModifyMode
} from "./ShotStillModifyPanel";
import ShotScriptPanel from "./ShotScriptPanel";
import ShotPromptPreview from "./ShotPromptPreview";
import ShotRenderDialog from "./ShotRenderDialog";
import { TransformWithWorkflowView } from "../assets/TransformWithWorkflowDialog";
import {
  transformSourceFromRef,
  type TransformApplyAction,
  type TransformSource
} from "../assets/transformWorkflow";
import { applyTransformResultToShot } from "../../lib/storyboard/applyTransformResult";
import {
  changedDraftKeys,
  conflictingDraftKeys,
  draftFromShot,
  isDraftDirty,
  isDurationInvalid,
  savedShot,
  shotPatchFromChangedDraft,
  shotPatchFromDraft,
  withCurrentDraftFields,
  type ShotDraft,
  type ShotDraftKey
} from "./shotDraft";
import {
  useStoryboardStore,
  type ShotDraftCommit
} from "../../stores/storyboard/StoryboardStore";
import {
  cancelShotGeneration,
  coveringOneTakeJob,
  useStoryboardGenerationStore
} from "../../stores/storyboard/StoryboardGenerationStore";
import { entitiesForShot } from "../../stores/storyboard/shotEntities";
import { displayNumber, sceneOrder } from "../../lib/storyboard/sceneOrder";
import { useGenerateShot } from "../../hooks/storyboard/useGenerateShot";
import {
  useBoardScriptLines,
  useShotDuration
} from "../../hooks/storyboard/useShotDuration";
import { useShotCostEstimate } from "../../hooks/storyboard/useShotCostEstimate";
import { useShotTimelineLink } from "../../hooks/storyboard/useShotTimelineLink";
import { useShotVideoModelId } from "../../hooks/storyboard/useShotVideoModelId";
import { useEntities } from "../../serverState/useEntities";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { requestDocumentFocus } from "../../stores/DocumentFocusStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { canTakeFocus } from "../../utils/browser";
import { getErrorMessage } from "../../utils/errorHandling";
import { isShotGenerating } from "./ShotStatusPill";

interface ShotEditPanelProps {
  boardId: string;
  /** The shot the panel edits — the card it sits under. */
  shotId: string;
  onClose: () => void;
  /**
   * Asks the board to move the panel under another shot. The panel cannot move
   * itself: where it sits is the board's grid placement, not its own state.
   * Without it, `Previous shot`/`Next shot` are not offered.
   */
  onShotChange?: (shotId: string) => void;
  /** Opens with the dialogue cell focused, for the card's dialogue icon. */
  focusDialogue?: boolean;
  readOnly?: boolean;
  /** A board-level transition that must pass through this panel's draft guard. */
  leaveRequest?: { id: number; shotId?: string } | null;
  onLeaveRequestComplete?: (result: "saved" | "discarded" | "cancelled") => void;
}

const EMPTY_IDS: string[] = [];
const EMPTY_SHOTS: Shot[] = [];
const EMPTY_SCENES: Scene[] = [];

/**
 * What the duration and cost hooks read while the dialog is closing and the
 * shot has already left the board. Both are pure functions of a shot, so a
 * blank one costs nothing and keeps the hook order stable.
 */
const PLACEHOLDER_SHOT: Shot = {
  type: "shot",
  id: "",
  index: 0,
  action: "",
  status: "planned"
};

/** Below this width the two columns stack and the body scrolls as one. */
const STACKED = "@container (max-width: 56rem)";

/** Autosave debounce after the last field edit in the shot editor. */
const AUTOSAVE_DELAY_MS = 400;

/** Sky — the app's colour for anything script- or voice-shaped. */
const SCRIPT_COLOR = colorForType("audio");

/** Violet — the app's colour for anything picture-shaped. */
const TIMELINE_COLOR = colorForType("video");

const defaultStageMedium = (shot: Shot | undefined): ShotEditMedium =>
  shot && (shot.clip || (!shot.keyframe && (shot.clip_versions?.length ?? 0) > 0))
    ? "clip"
    : "still";

/** Compact close on the left, shot stepper + active links centred, actions right. */
const headerSx = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
  alignItems: "center",
  gap: SPACING.md,
  px: SPACING.xl,
  py: SPACING.sm,
  borderBottom: "1px solid",
  borderColor: "divider",
  [STACKED]: {
    gridTemplateColumns: "minmax(0, 1fr)",
    justifyItems: "start"
  }
} as const;

/** The form column takes a fixed width, the viewer the rest. */
const columnsSx = {
  display: "grid",
  gridTemplateColumns: "minmax(20rem, 28rem) minmax(0, 1fr)",
  height: "100%",
  minHeight: 0,
  [STACKED]: {
    gridTemplateColumns: "minmax(0, 1fr)",
    height: "auto"
  }
} as const;

const formColumnSx = {
  height: "100%",
  p: SPACING.xl,
  borderRight: "1px solid",
  borderColor: "divider",
  [STACKED]: { height: "auto", borderRight: "none" }
} as const;

/** A fixed-height column: the stage gives way to the tools under it. */
const viewerColumnSx = {
  height: "100%",
  minHeight: 0,
  p: SPACING.xl,
  [STACKED]: { height: "auto" }
} as const;

/** Matches the form's `Shot details` heading. */
const sectionTitleSx = {
  ...EYEBROW,
  color: "text.disabled"
} as const;

/** The stage takes what the tools leave, down to a usable floor. */
const viewerSx = {
  flex: "1 1 0",
  minHeight: "14rem",
  [STACKED]: { flex: "none", height: "24rem" }
} as const;

/** The takes and the change tools scroll on their own, under the stage. */
const toolsSx = {
  flex: "0 1 auto",
  minHeight: 0,
  [STACKED]: { overflow: "visible" }
} as const;

/** A render that could not start: the hook records the ones it knows about. */
const reportRenderFailure = (error: unknown, message: string, retryMessage: string): void => {
  useNotificationStore.getState().addNotification({
    type: "error",
    alert: true,
    dismissable: true,
    content: `${message} ${getErrorMessage(error, retryMessage)}`
  });
};

/** A draft value as the conflict dialog shows it: names, not ids or objects. */
const formatDraftValue = (
  key: ShotDraftKey,
  value: ShotDraft[ShotDraftKey],
  sceneOptions: { value: string; label: string }[],
  notSet: string,
  editedGraphics: string
): string => {
  if (value === undefined || value === null || value === "") {
    return notSet;
  }
  if (key === "sceneId") {
    return (
      sceneOptions.find((option) => option.value === value)?.label ?? notSet
    );
  }
  if (typeof value === "object") {
    return editedGraphics;
  }
  return String(value);
};

const ShotEditPanelInner: React.FC<ShotEditPanelProps> = ({
  boardId,
  shotId,
  onClose,
  onShotChange,
  readOnly,
  leaveRequest,
  onLeaveRequestComplete
}) => {
  const { t, i18n } = useTranslation();
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage]
  );
  const moneyFormat = useMemo(
    () => new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 12
    }),
    [i18n.language, i18n.resolvedLanguage]
  );
  const [pending, setPending] = useState<{
    shotId?: string;
    requestId?: number;
    imageEditor?: boolean;
  } | null>(null);
  const [saveConflicts, setSaveConflicts] = useState<ShotDraftKey[]>([]);
  const [invalidLeavePrompt, setInvalidLeavePrompt] = useState(false);
  const conflictedRender = useRef<"still" | "clip" | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const imageLeaveResolver = useRef<((allowed: boolean) => void) | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [editStillAnchor, setEditStillAnchor] = useState<HTMLElement | null>(
    null
  );
  const [stillModifyMode, setStillModifyMode] =
    useState<StillModifyMode | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const shots = useStoryboardStore(
    (state) => state.boards[boardId]?.shots ?? EMPTY_SHOTS
  );
  const scenes = useStoryboardStore(
    (state) => state.boards[boardId]?.screenplay?.scenes ?? EMPTY_SCENES
  );
  const scriptId = useStoryboardStore(
    (state) => state.boards[boardId]?.screenplay?.script_id ?? null
  );
  const boardEntityIds = useStoryboardStore(
    (state) => state.boards[boardId]?.entityIds ?? EMPTY_IDS
  );
  const boardImageModelId = useStoryboardStore(
    (state) => state.boards[boardId]?.imageModel?.id
  );
  const boardStyle = useStoryboardStore(
    (state) => state.boards[boardId]?.style ?? ""
  );
  const boardLookIds = useStoryboardStore(
    (state) => state.boards[boardId]?.look_preset_ids ?? EMPTY_IDS
  );
  const applyShotDraft = useStoryboardStore((state) => state.applyShotDraft);
  const nudgeShot = useStoryboardStore((state) => state.nudgeShot);
  const removeShot = useStoryboardStore((state) => state.removeShot);
  const toggleShotEntity = useStoryboardStore(
    (state) => state.toggleShotEntity
  );
  const setEntityIds = useStoryboardStore((state) => state.setEntityIds);
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const { generateClip } = useGenerateShot();
  const { data: allEntities } = useEntities();

  const coveringJob = useStoryboardGenerationStore((state) =>
    coveringOneTakeJob(state.shotJobs, shotId)
  );
  const handleStopGeneration = useCallback(() => {
    cancelShotGeneration(boardId, shotId);
  }, [boardId, shotId]);

  const shot = shots.find((s) => s.id === shotId);
  const scene = useMemo(
    () => scenes.find((s) => s.id === shot?.scene_id) ?? null,
    [scenes, shot?.scene_id]
  );

  const [stageMediumState, setStageMediumState] = useState<{
    shotId: string;
    value: ShotEditMedium;
  }>(() => ({
    shotId,
    value: defaultStageMedium(shot)
  }));
  const stageMedium: ShotEditMedium =
    stageMediumState.shotId === shotId
      ? stageMediumState.value
      : defaultStageMedium(shot);
  const handleStageMediumChange = useCallback(
    (next: ShotEditMedium) => {
      setStageMediumState({ shotId, value: next });
      if (next !== "still") {
        setStillModifyMode(null);
      }
    },
    [shotId]
  );
  const closeStillModify = useCallback(() => setStillModifyMode(null), []);

  // The draft, reset whenever the panel moves to a different shot. Keyed on
  // the shot id rather than the object so a store write behind the panel (a
  // landed render) does not wipe what is being typed.
  const [draft, setDraft] = useState<ShotDraft | null>(null);
  const [original, setOriginal] = useState<ShotDraft | null>(null);
  const draftedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!shot || draftedFor.current === shot.id) {
      return;
    }
    const next = draftFromShot(shot, scene);
    draftedFor.current = shot.id;
    setDraft(next);
    setOriginal(next);
    setStillModifyMode(null);
  }, [shot, scene]);

  const dirty = !!draft && !!original && isDraftDirty(draft, original);

  const linksLines =
    !!scriptId && (shot?.script_line_ids?.length ?? 0) > 0;
  const previewShot = useMemo(
    () =>
      shot && draft
        ? savedShot(shot, shotPatchFromDraft(draft))
        : (shot ?? PLACEHOLDER_SHOT),
    [draft, shot]
  );
  const videoModelId = useShotVideoModelId(boardId, previewShot);
  const duration = useShotDuration(boardId, previewShot);
  const costEstimate = useShotCostEstimate(boardId, previewShot);
  const scriptLines = useBoardScriptLines(boardId);
  const timelineLink = useShotTimelineLink(boardId, shotId);
  const scriptLink = useMemo(() => {
    const ids = shot?.script_line_ids ?? [];
    if (!scriptId || ids.length === 0) {
      return null;
    }
    const order = [...scriptLines.keys()];
    const first = ids
      .map((id) => ({ id, position: order.indexOf(id) }))
      .filter((entry) => entry.position >= 0)
      .sort((a, b) => a.position - b.position)[0];
    return {
      lineId: first?.id ?? null,
      label: first
        ? t("i18n-cont-storyboard-04.storyboard.shotInspector.scriptLine", {
            line: numberFormat.format(first.position + 1)
          })
        : t("i18n-cont-storyboard-04.storyboard.shotInspector.script")
    };
  }, [numberFormat, scriptId, scriptLines, shot?.script_line_ids, t]);

  const { boardEntities, appliedIds } = useMemo(() => {
    const idSet = new Set(boardEntityIds);
    const onBoard = (allEntities ?? []).filter((e) => idSet.has(e.id));
    return {
      boardEntities: onBoard,
      appliedIds: shot
        ? entitiesForShot(shot, onBoard).map((e: Entity) => e.id)
        : EMPTY_IDS
    };
  }, [allEntities, boardEntityIds, shot]);

  const castNames = useMemo(
    () =>
      boardEntities
        .filter((entity) => appliedIds.includes(entity.id))
        .map((entity) => entity.name || t("screens4_16.shotEditPanel.untitledEntity")),
    [boardEntities, appliedIds, t]
  );

  // An entity picked with `@` in a prompt field joins the board and this shot,
  // as one picked in the cast field does. Picking one the shot already has
  // changes nothing: the cast field's toggle would remove it.
  const handleMentionEntity = useCallback(
    (entity: Entity) => {
      if (!boardEntityIds.includes(entity.id)) {
        setEntityIds(boardId, [...boardEntityIds, entity.id]);
      }
      if (!appliedIds.includes(entity.id)) {
        toggleShotEntity(boardId, shotId, entity.id, appliedIds);
      }
    },
    [boardEntityIds, appliedIds, setEntityIds, toggleShotEntity, boardId, shotId]
  );
  // The prompt preview reads the scene the draft points at, lit the way the
  // draft says: both are saved with the shot.
  const promptScene = useMemo((): Scene | null => {
    const target = scenes.find((s) => s.id === draft?.sceneId) ?? null;
    return target && draft ? { ...target, lighting: draft.lighting } : target;
  }, [scenes, draft]);

  const ordered = useMemo(
    () => sceneOrder(shots, scenes).flatMap((group) => group.shots),
    [shots, scenes]
  );
  const position = ordered.findIndex((s) => s.id === shotId);
  const numbering = shot
    ? displayNumber(shot, shots)
    : { scene: 0, shot: 0 };

  const sceneOptions = useMemo(
    () =>
      sceneOrder(shots, scenes).map((group, i) => ({
        value: group.sceneId ?? "",
        label: group.scene?.slugline || t("screens4_16.shotEditPanel.sceneOption", { scene: numberFormat.format(i + 1) })
      })),
    [shots, scenes, t, numberFormat]
  );

  /**
   * Commit the draft. The § 7.7.2 fields go in one `updateShot`; the scene
   * header's two board-level operations run first when they changed. Returns
   * the shot as saved, so `Regenerate` renders those values and not the props'
   * stale copy.
   */
  const commit = useCallback((resolution?: "mine" | "current"): Shot | null => {
    if (!shot || !draft || !original || readOnly) {
      return shot ?? null;
    }
    const current = draftFromShot(shot, scene);
    const conflicts = conflictingDraftKeys(draft, original, current);
    if (conflicts.length > 0 && resolution === undefined) {
      setSaveConflicts(conflicts);
      return null;
    }
    const resolvedDraft =
      resolution === "current"
        ? withCurrentDraftFields(draft, current, conflicts)
        : draft;
    const changed = changedDraftKeys(resolvedDraft, original);
    const patch = shotPatchFromChangedDraft(resolvedDraft, original, shot);
    const commit: ShotDraftCommit = {
      shot: patch,
      sceneId: changed.includes("sceneId")
        ? resolvedDraft.sceneId
        : current.sceneId
    };
    if (changed.includes("lighting")) {
      commit.lighting = resolvedDraft.lighting.trim();
    }
    applyShotDraft(boardId, shot.id, commit);
    const nextShot = savedShot(shot, patch);
    const nextScene = changed.includes("sceneId")
      ? (scenes.find((candidate) => candidate.id === resolvedDraft.sceneId) ??
        null)
      : scene;
    const savedScene =
      nextScene && changed.includes("lighting")
        ? { ...nextScene, lighting: resolvedDraft.lighting.trim() }
        : nextScene;
    const mergedDraft = withCurrentDraftFields(current, resolvedDraft, changed);
    setDraft(mergedDraft);
    setOriginal(draftFromShot(nextShot, savedScene));
    setSaveConflicts([]);
    return nextShot;
  }, [
    shot,
    draft,
    original,
    readOnly,
    scene,
    scenes,
    applyShotDraft,
    boardId
  ]);

  const durationInvalid = !!draft && isDurationInvalid(draft.durationSeconds);

  const focusInvalidDurationField = useCallback(() => {
    const input = panelRef.current?.querySelector<HTMLInputElement>(
      'input[aria-invalid="true"], input[type="number"]'
    );
    input?.focus();
    input?.select?.();
  }, []);

  const handleSave = useCallback(() => {
    if (!dirty) {
      return;
    }
    if (durationInvalid) {
      focusInvalidDurationField();
      return;
    }
    conflictedRender.current = null;
    commit();
  }, [commit, durationInvalid, dirty, focusInvalidDurationField]);

  // Autosave dirty changes cleanly like the board, coalescing typing into one
  // undo step after a short pause and flushing immediately on leave/unmount.
  const flushOnUnmountRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    flushOnUnmountRef.current = () => {
      if (dirty && !durationInvalid && !readOnly && saveConflicts.length === 0) {
        commit();
      }
    };
  }, [commit, dirty, durationInvalid, readOnly, saveConflicts.length]);

  useEffect(() => {
    if (!dirty || durationInvalid || readOnly || saveConflicts.length > 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      commit();
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, durationInvalid, readOnly, saveConflicts.length, commit]);

  useEffect(
    () => () => {
      flushOnUnmountRef.current();
    },
    []
  );

  // A still render asks for its model first, opened on the shot as saved.
  const [stillRenderShot, setStillRenderShot] = useState<Shot | null>(null);
  const closeStillRender = useCallback(() => setStillRenderShot(null), []);
  const startRender = useCallback(
    (kind: "still" | "clip", saved: Shot) => {
      if (kind === "still") {
        setStillRenderShot(saved);
        return;
      }
      void generateClip(boardId, saved).catch((error: unknown) =>
        reportRenderFailure(
          error,
          t("screens4_16.shotEditPanel.errors.renderDidNotStart"),
          t("screens4_16.shotEditPanel.errors.tryAgain")
        )
      );
    },
    [generateClip, boardId, t]
  );

  const handleRegenerate = useCallback(() => {
    setMenuAnchor(null);
    if (durationInvalid) {
      return;
    }
    const saved = dirty ? commit() : (shot ?? null);
    conflictedRender.current = saved ? null : "still";
    if (saved) {
      startRender("still", saved);
    }
  }, [commit, dirty, durationInvalid, shot, startRender]);

  // Reordering inside a scene: the board offers it by drag, which no keyboard
  // reaches. Crossing a scene is the slugline dropdown above.
  const handleNudge = useCallback(
    (direction: "up" | "down") => {
      setMenuAnchor(null);
      if (shot) {
        nudgeShot(boardId, shot.id, direction);
      }
    },
    [nudgeShot, boardId, shot]
  );

  const handleRenderClip = useCallback(() => {
    setMenuAnchor(null);
    if (durationInvalid) {
      return;
    }
    const saved = dirty ? commit() : (shot ?? null);
    conflictedRender.current = saved ? null : "clip";
    if (saved) {
      startRender("clip", saved);
    }
  }, [commit, dirty, durationInvalid, shot, startRender]);


  const handleDeleteConfirmed = useCallback(() => {
    setConfirmDelete(false);
    if (!shot) {
      return;
    }
    removeShot(boardId, shot.id);
    onClose();
  }, [removeShot, boardId, shot, onClose]);

  // "Transform with workflow" on the shot's still or clip: see
  // applyTransformResultToShot for where a result lands.
  const [transformSource, setTransformSource] = useState<TransformSource | null>(null);
  const shotMediaName = useCallback(
    (part: "still" | "clip") =>
      `${t("screens4_16.shotEditPanel.title", {
        scene: numbering.scene ? numberFormat.format(numbering.scene) : "—",
        shot: numbering.shot ? numberFormat.format(numbering.shot) : "—"
      })} ${t(`transformWithWorkflow.kind.${part === "still" ? "image" : "video"}`)}`,
    [numbering.scene, numbering.shot, numberFormat, t]
  );
  const stillSource = useMemo(
    () =>
      shot?.keyframe
        ? transformSourceFromRef(shot.keyframe, "image", shotMediaName("still"))
        : null,
    [shot?.keyframe, shotMediaName]
  );
  const shotClip = shot?.clip ?? shot?.clip_versions?.at(-1);
  const clipSource = useMemo(
    () =>
      shotClip ? transformSourceFromRef(shotClip, "video", shotMediaName("clip")) : null,
    [shotClip, shotMediaName]
  );
  const openTransform = useCallback((source: TransformSource | null) => {
    setMenuAnchor(null);
    setTransformSource(source);
  }, []);
  const transformApply = useMemo<TransformApplyAction>(
    () => ({
      label: t("transformWithWorkflow.apply.addAsTake"),
      kinds: ["image", "video"],
      onApply: (result) => {
        applyTransformResultToShot(boardId, shotId, result);
      }
    }),
    [boardId, shotId, t]
  );

  const completeLeave = useCallback(
    (
      target: {
        shotId?: string;
        requestId?: number;
        imageEditor?: boolean;
      },
      result: "saved" | "discarded"
    ) => {
      if (target.imageEditor) {
        imageLeaveResolver.current?.(true);
        imageLeaveResolver.current = null;
      } else if (target.shotId) {
        draftedFor.current = null;
        onShotChange?.(target.shotId);
      } else {
        onClose();
      }
      if (target.requestId !== undefined) {
        onLeaveRequestComplete?.(result);
      }
    },
    [onClose, onShotChange, onLeaveRequestComplete]
  );

  /** Autosave any valid edits and transition immediately (pausing on invalid fields or conflict). */
  const leave = useCallback(
    (target: {
      shotId?: string;
      requestId?: number;
      imageEditor?: boolean;
    }) => {
      if (dirty && !readOnly) {
        if (durationInvalid) {
          setPending(target);
          setInvalidLeavePrompt(true);
          focusInvalidDurationField();
          return;
        }
        const saved = commit();
        if (!saved) {
          setPending(target);
          return;
        }
        completeLeave(target, "saved");
        return;
      }
      completeLeave(target, "discarded");
    },
    [
      dirty,
      durationInvalid,
      readOnly,
      commit,
      completeLeave,
      focusInvalidDurationField
    ]
  );

  const handleCancelInvalidLeave = useCallback(() => {
    setInvalidLeavePrompt(false);
    if (pending?.imageEditor) {
      imageLeaveResolver.current?.(false);
      imageLeaveResolver.current = null;
    }
    if (pending?.requestId !== undefined) {
      onLeaveRequestComplete?.("cancelled");
    }
    setPending(null);
    focusInvalidDurationField();
  }, [pending, onLeaveRequestComplete, focusInvalidDurationField]);

  const handleDiscardInvalidLeave = useCallback(() => {
    const target = pending ?? {};
    setInvalidLeavePrompt(false);
    setPending(null);
    if (original) {
      setDraft(original);
    }
    completeLeave(target, "discarded");
  }, [pending, original, completeLeave]);

  const resolveSaveConflicts = useCallback(
    (resolution: "mine" | "current") => {
      const saved = commit(resolution);
      const render = conflictedRender.current;
      conflictedRender.current = null;
      if (saved && render) {
        startRender(render, saved);
      }
      if (saved && pending) {
        const target = pending;
        setPending(null);
        completeLeave(target, "saved");
      }
    },
    [commit, pending, completeLeave, startRender]
  );

  const requestImageEditorLeave = useCallback((): Promise<boolean> => {
    if (!dirty || readOnly) {
      return Promise.resolve(true);
    }
    if (durationInvalid) {
      setInvalidLeavePrompt(true);
      focusInvalidDurationField();
      return new Promise<boolean>((resolve) => {
        imageLeaveResolver.current = resolve;
        setPending({ imageEditor: true });
      });
    }
    const saved = commit();
    if (saved) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      imageLeaveResolver.current = resolve;
      setPending({ imageEditor: true });
    });
  }, [dirty, durationInvalid, readOnly, commit, focusInvalidDurationField]);

  const handledLeaveRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!leaveRequest || handledLeaveRequest.current === leaveRequest.id) {
      return;
    }
    handledLeaveRequest.current = leaveRequest.id;
    leave({ shotId: leaveRequest.shotId, requestId: leaveRequest.id });
  }, [leaveRequest, leave]);

  const handleClose = useCallback(() => leave({}), [leave]);

  const stepShot = useCallback(
    (delta: number) => {
      const next = ordered[position + delta];
      if (next) {
        leave({ shotId: next.id });
      }
    },
    [ordered, position, leave]
  );

  // `Cmd/Ctrl+S` saves, `Esc` closes — the overlay is not a MUI dialog, so it
  // listens for both itself. `←`/`→` step versions and are handled by the viewer, which
  // owns the still/clip toggle and the pager index (PRD § 7.5).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Every workspace tab stays mounted: a panel in a hidden tab must not
      // answer keys meant for the active one, nor cancel an IME composition.
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !canTakeFocus(panelRef.current)
      ) {
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        handleSave();
        return;
      }
      // While the discard question is up it owns Escape: answering it is what
      // closes the panel.
      if (event.key === "Escape" && pending === null) {
        event.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave, handleClose, pending]);

  const handleEditInScript = useCallback(() => {
    if (!scriptId || !shot) {
      return;
    }
    void requestImageEditorLeave().then((allowed) => {
      if (!allowed) {
        return;
      }
      const ids = shot.script_line_ids ?? [];
      const order = [...scriptLines.keys()];
      const first = ids
        .map((id) => ({ id, at: order.indexOf(id) }))
        .filter((entry) => entry.at >= 0)
        .sort((a, b) => a.at - b.at)[0];
      if (first) {
        requestDocumentFocus({
          type: "script",
          ref: scriptId,
          lineId: first.id
        });
      }
      openTab({
        type: "script",
        ref: scriptId,
        mode: "edit",
        title: t("screens4_16.shotEditPanel.scriptTabTitle")
      });
      onClose();
    });
  }, [
    scriptId,
    shot,
    requestImageEditorLeave,
    scriptLines,
    openTab,
    onClose,
    t
  ]);

  if (!shot || !draft) {
    return null;
  }

  const generating = isShotGenerating(shot) || coveringJob !== undefined;
  const stepCost = (label: string): string => {
    const cost = costEstimate.steps.find((step) => step.label === label)?.cost;
    return cost ? ` · ~${moneyFormat.format(cost)}` : "";
  };
  const renderMode = shotRenderMode(previewShot);
  const clipNeedsStill = renderMode === "keyframe" && !shot.keyframe;
  const shotsInScene = shots.filter(
    (s) => (s.scene_id ?? null) === (shot.scene_id ?? null)
  ).length;
  const draftLabels: Record<ShotDraftKey, string> = {
    slug: t("screens4_16.shotEditPanel.fields.shotTitle"),
    sceneId: t("screens4_16.shotEditPanel.fields.slugline"),
    lighting: t("screens4_16.shotEditPanel.fields.sceneLighting"),
    action: t("screens4_16.shotEditPanel.fields.description"),
    dialogue: t("screens4_16.shotEditPanel.fields.dialogue"),
    durationSeconds: t("screens4_16.shotEditPanel.fields.duration"),
    durationSource: t("screens4_16.shotEditPanel.fields.durationSource"),
    framing: t("screens4_16.shotEditPanel.fields.size"),
    angle: t("screens4_16.shotEditPanel.fields.perspective"),
    movement: t("screens4_16.shotEditPanel.fields.movement"),
    lookPresetIds: t("look_preset_field.title"),
    presetIds: t("screens4_16.shotEditPanel.fields.movement"),
    equipment: t("screens4_16.shotEditPanel.fields.equipment"),
    lens: t("screens4_16.shotEditPanel.fields.focalLength"),
    notes: t("screens4_16.shotEditPanel.fields.notes"),
    renderMode: t("screens4_16.shotEditPanel.fields.renderMode"),
    graphics: t("screens4_16.shotEditPanel.fields.graphics"),
    motion: t("screens4_16.shotEditPanel.fields.shotMotion"),
    endState: t("screens4_16.shotEditPanel.fields.end"),
    sound: t("screens4_16.shotEditPanel.fields.sound")
  };
  const sceneNumber = numbering.scene ? numberFormat.format(numbering.scene) : "—";
  const shotNumber = numbering.shot ? numberFormat.format(numbering.shot) : "—";
  const shotName = `${numberFormat.format(shot.index + 1)}. ${
    shot.slug ?? t("i18n-cont-storyboard-04.storyboard.shotInspector.untitledShot")
  }`;
  const notSetLabel = t("screens4_16.shotEditPanel.notSet");
  const editedGraphicsLabel = t("screens4_16.shotEditPanel.editedGraphics");
  const stillActionLabel = shot.keyframe
    ? t("screens4_16.shotEditPanel.regenerate")
    : t("screens4_16.shotEditPanel.generateStill", {
        defaultValue: "Generate still"
      });
  const clipActionLabel = shot.clip
    ? t("screens4_16.shotEditPanel.rerenderClip")
    : t("screens4_16.shotEditPanel.renderClip");
  const stillCount =
    (shot.keyframe_versions ?? (shot.keyframe ? [shot.keyframe] : [])).length;
  const clipCount =
    (shot.clip_versions ?? (shot.clip ? [shot.clip] : [])).length;
  const activeTakeCount = stageMedium === "clip" ? clipCount : stillCount;
  const canEditStill =
    !readOnly && stageMedium === "still" && Boolean(shot.keyframe);
  const editStillOptions: { value: StillModifyMode; label: string }[] = [
    {
      value: "edit",
      label: t("screens4_19.storyboard.shotStillModify.tabs.edit")
    },
    {
      value: "upscale",
      label: t("screens4_19.storyboard.shotStillModify.tabs.upscale")
    },
    {
      value: "reframe",
      label: t("screens4_19.storyboard.shotStillModify.tabs.reframe")
    },
    {
      value: "adjust",
      label: t("screens4_19.storyboard.shotStillModify.tabs.adjust")
    }
  ];

  const canStep = !!onShotChange;
  const canStepBack = canStep && position > 0;
  const canStepForward =
    canStep && position >= 0 && position < ordered.length - 1;

  const entityChips = (
    <ShotEntitiesField
      boardId={boardId}
      shotId={shot.id}
      boardEntities={boardEntities}
      appliedIds={appliedIds}
      boardEntityIds={boardEntityIds}
      readOnly={readOnly}
    />
  );

  return (
    <FlexColumn
      ref={panelRef}
      fullHeight
      className="shot-edit-panel"
      data-testid="shot-edit-panel"
      data-shot-id={shot.id}
      sx={{
        minWidth: 0,
        bgcolor: "background.default",
        containerType: "inline-size"
      }}
    >
      <Box sx={headerSx}>
        <Box sx={{ justifySelf: "start" }}>
          <CloseButton
            tooltip={t("screens4_16.shotEditPanel.closeEditor", {
              defaultValue: "Close shot editor"
            })}
            onClick={handleClose}
          />
        </Box>

        <FlexColumn align="center" gap={SPACING.micro} sx={{ minWidth: 0 }}>
          <FlexRow align="center" gap={SPACING.md}>
            {canStep && (
              <ToolbarIconButton
                icon={<ChevronLeftIcon />}
                tooltip={t("screens4_16.shotEditPanel.previousShot")}
                ariaLabel={t("screens4_16.shotEditPanel.previousShot")}
                onClick={() => stepShot(-1)}
                disabled={!canStepBack}
              />
            )}
            <Text size="big" data-testid="shot-edit-title">
              {t("screens4_16.shotEditPanel.title", { scene: sceneNumber, shot: shotNumber })}
            </Text>
            {canStep && (
              <ToolbarIconButton
                icon={<ChevronRightIcon />}
                tooltip={t("screens4_16.shotEditPanel.nextShot")}
                ariaLabel={t("screens4_16.shotEditPanel.nextShot")}
                onClick={() => stepShot(1)}
                disabled={!canStepForward}
              />
            )}
          </FlexRow>
          {(timelineLink || scriptLink) && (
            <FlexRow
              align="center"
              justify="center"
              gap={SPACING.xs}
              wrap
              data-testid="shot-document-links"
            >
              {timelineLink && (
                <Tooltip
                  title={t(
                    "i18n-cont-storyboard-04.storyboard.shotInspector.openCutTooltip"
                  )}
                  describeChild
                >
                  <Chip
                    compact
                    variant="outlined"
                    label={timelineLink.label}
                    accent={TIMELINE_COLOR}
                    onClick={timelineLink.open}
                  />
                </Tooltip>
              )}
              {scriptLink && (
                <Tooltip
                  title={t(
                    "i18n-cont-storyboard-04.storyboard.shotInspector.openScriptTooltip"
                  )}
                  describeChild
                >
                  <Chip
                    compact
                    variant="outlined"
                    label={scriptLink.label}
                    accent={SCRIPT_COLOR}
                    onClick={handleEditInScript}
                  />
                </Tooltip>
              )}
            </FlexRow>
          )}
        </FlexColumn>

        <FlexRow
          align="center"
          justify="flex-end"
          gap={SPACING.sm}
          wrap
          sx={{ justifySelf: "end", minWidth: 0 }}
        >
          {!readOnly && (
            <>
              <ToolbarIconButton
                icon={<MoreVertIcon fontSize="inherit" />}
                tooltip={t("screens4_16.shotEditPanel.moreActions")}
                ariaLabel={t("screens4_16.shotEditPanel.moreShotActions")}
                onClick={(event) => setMenuAnchor(event.currentTarget)}
              />
              {generating && (
                <EditorButton
                  variant="outlined"
                  color="error"
                  startIcon={<StopOutlinedIcon />}
                  onClick={handleStopGeneration}
                >
                  {t("screens4_16.shotEditPanel.stopGeneration", {
                    defaultValue: "Stop generation"
                  })}
                </EditorButton>
              )}
              {stageMedium === "clip" ? (
                <EditorButton
                  variant="contained"
                  color="primary"
                  onClick={handleRenderClip}
                  disabled={durationInvalid || generating || clipNeedsStill}
                  loading={generating}
                  tooltip={
                    generating
                      ? t("screens4_16.shotEditPanel.renderingAlready")
                      : clipNeedsStill
                        ? t("screens4_16.shotEditPanel.clipNeedsStill")
                        : stepCost("Clip")
                          ? `${clipActionLabel}${stepCost("Clip")}`
                          : undefined
                  }
                >
                  {clipActionLabel}
                </EditorButton>
              ) : (
                <EditorButton
                  variant="contained"
                  color="primary"
                  onClick={handleRegenerate}
                  disabled={durationInvalid || generating}
                  loading={generating}
                  tooltip={
                    generating
                      ? t("screens4_16.shotEditPanel.renderingAlready")
                      : stepCost("Still")
                        ? `${stillActionLabel}${stepCost("Still")}`
                        : undefined
                  }
                >
                  {stillActionLabel}
                </EditorButton>
              )}
            </>
          )}
        </FlexRow>
      </Box>

      <ScrollArea thin sx={{ flex: 1, minHeight: 0 }}>
        <Box sx={columnsSx}>
          <ScrollArea thin sx={formColumnSx}>
            <FlexColumn gap={SPACING.lg}>
              <ShotEditTable
                shotId={shot.id}
                boardLookIds={boardLookIds}
                draft={draft}
                onChange={setDraft}
                entities={entityChips}
                linksLines={linksLines}
                takesDuration={duration.seconds ?? null}
                readOnly={readOnly}
                videoModelId={videoModelId}
                onMentionEntity={handleMentionEntity}
              />
              <Card variant="outlined" padding="normal">
                <CollapsibleSection
                  title={<Caption sx={sectionTitleSx}>{t("screens4_16.shotEditPanel.advanced")}</Caption>}
                  compact
                  defaultOpen={false}
                >
                  <FlexColumn gap={SPACING.lg} sx={{ pt: SPACING.md }}>
                    <ShotAdvancedFields
                      draft={draft}
                      onChange={setDraft}
                      readOnly={readOnly}
                    />
                    <TextArea
                      compact
                      size="small"
                      minRows={2}
                      label={t("screens4_16.shotEditPanel.notes.label")}
                      placeholder={t("screens4_16.shotEditPanel.notes.placeholder")}
                      disabled={readOnly}
                      value={draft.notes}
                      onChange={(value) =>
                        setDraft({ ...draft, notes: value })
                      }
                    />
                    <ShotGraphicsEditor
                      shot={shot}
                      draft={draft}
                      onChange={setDraft}
                      readOnly={readOnly}
                    />
                  </FlexColumn>
                </CollapsibleSection>
              </Card>
              <ShotPromptPreview
                shot={previewShot}
                scene={promptScene}
                style={boardStyle}
                castNames={castNames}
                videoModelId={videoModelId}
                boardLookIds={boardLookIds}
                imageModelId={previewShot.still_model?.id ?? boardImageModelId}
              />
              <ShotScriptPanel
                boardId={boardId}
                shot={shot}
                readOnly={readOnly}
                onEditInScript={linksLines ? handleEditInScript : undefined}
              />
            </FlexColumn>
          </ScrollArea>

          <FlexColumn gap={SPACING.lg} sx={viewerColumnSx}>
            <Box sx={viewerSx}>
              <ShotEditViewer
                boardId={boardId}
                shot={previewShot}
                medium={stageMedium}
                onMediumChange={handleStageMediumChange}
                readOnly={readOnly}
                onLeave={onClose}
                onBeforeImageEditor={requestImageEditorLeave}
              />
            </Box>
            {stillModifyMode && canEditStill ? (
              <ScrollArea thin sx={toolsSx}>
                <ShotStillModifyPanel
                  boardId={boardId}
                  shot={shot}
                  mode={stillModifyMode}
                  onModeChange={setStillModifyMode}
                  onClose={closeStillModify}
                />
              </ScrollArea>
            ) : (activeTakeCount > 0 || canEditStill) ? (
              <FlexColumn gap={SPACING.sm} sx={toolsSx}>
                <FlexRow
                  align="center"
                  justify="space-between"
                  gap={SPACING.sm}
                >
                  {activeTakeCount > 0 ? (
                    <Caption color="secondary">
                      {t("screens4_16.shotEditPanel.tabs.takes")}
                    </Caption>
                  ) : (
                    <Box />
                  )}
                  {canEditStill && (
                    <>
                      <EditorButton
                        size="small"
                        variant="outlined"
                        endIcon={<ArrowDropDownIcon />}
                        aria-haspopup="menu"
                        aria-expanded={editStillAnchor !== null}
                        onClick={(event) =>
                          setEditStillAnchor(event.currentTarget)
                        }
                      >
                        {t("screens4_16.shotEditPanel.editStill", {
                          defaultValue: "Edit still"
                        })}
                      </EditorButton>
                      <EditorMenu
                        open={editStillAnchor !== null}
                        anchorEl={editStillAnchor}
                        onClose={() => setEditStillAnchor(null)}
                        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
                        transformOrigin={{ vertical: "top", horizontal: "right" }}
                      >
                        {editStillOptions.map((option) => (
                          <MenuItemPrimitive
                            key={option.value}
                            label={option.label}
                            onClick={() => {
                              setEditStillAnchor(null);
                              setStillModifyMode(option.value);
                            }}
                          />
                        ))}
                      </EditorMenu>
                    </>
                  )}
                </FlexRow>
                <ScrollArea thin sx={toolsSx}>
                  <ShotTakesGallery
                    boardId={boardId}
                    shot={shot}
                    readOnly={readOnly}
                    activeMedium={stageMedium}
                  />
                </ScrollArea>
              </FlexColumn>
            ) : null}
          </FlexColumn>
        </Box>
      </ScrollArea>

      <EditorMenu
        open={menuAnchor !== null}
        anchorEl={menuAnchor}
        onClose={() => setMenuAnchor(null)}
      >
        {stageMedium === "still" ? (
          <MenuItemPrimitive
            label={`${clipActionLabel}${stepCost("Clip")}`}
            secondary={
              generating
                ? t("screens4_16.shotEditPanel.renderingAlready")
                : clipNeedsStill
                  ? t("screens4_16.shotEditPanel.clipNeedsStill")
                  : undefined
            }
            disabled={generating || clipNeedsStill || durationInvalid}
            onClick={handleRenderClip}
          />
        ) : (
          renderMode !== "direct" && (
            <MenuItemPrimitive
              label={`${stillActionLabel}${stepCost("Still")}`}
              secondary={
                generating
                  ? t("screens4_16.shotEditPanel.renderingAlready")
                  : undefined
              }
              disabled={generating || durationInvalid}
              onClick={handleRegenerate}
            />
          )
        )}
        <MenuItemPrimitive
          label={t("screens4_16.shotEditPanel.moveEarlier")}
          dividerBefore
          onClick={() => handleNudge("up")}
          disabled={numbering.shot <= 1}
        />
        <MenuItemPrimitive
          label={t("screens4_16.shotEditPanel.moveLater")}
          onClick={() => handleNudge("down")}
          disabled={numbering.shot >= shotsInScene}
        />
        <MenuItemPrimitive
          label={t("transformWithWorkflow.openStill")}
          dividerBefore
          disabled={!stillSource}
          onClick={() => openTransform(stillSource)}
        />
        <MenuItemPrimitive
          label={t("transformWithWorkflow.openClip")}
          disabled={!clipSource}
          onClick={() => openTransform(clipSource)}
        />
        <MenuItemPrimitive
          color="error"
          dividerBefore
          icon={<DeleteOutlinedIcon fontSize="small" />}
          label={t("screens4_16.shotEditPanel.deleteShot", {
            defaultValue: "Delete shot"
          })}
          disabled={generating}
          onClick={() => {
            setMenuAnchor(null);
            setConfirmDelete(true);
          }}
        />
      </EditorMenu>

      {transformSource && (
        <TransformWithWorkflowView
          source={transformSource}
          onClose={() => setTransformSource(null)}
          apply={transformApply}
        />
      )}

      {stillRenderShot && (
        <ShotRenderDialog
          boardId={boardId}
          shot={stillRenderShot}
          step="still"
          onClose={closeStillRender}
        />
      )}

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={t(
          "i18n-cont-storyboard-04.storyboard.shotInspector.deleteDialogTitle"
        )}
        onConfirm={handleDeleteConfirmed}
        confirmText={t("i18n-cont-storyboard-04.storyboard.shotInspector.delete")}
        destructive
      >
        <Text>
          {t(
            "i18n-cont-storyboard-04.storyboard.shotInspector.deleteDescription",
            { shotName }
          )}
        </Text>
      </Dialog>

      <Dialog
        open={invalidLeavePrompt}
        onClose={handleCancelInvalidLeave}
        title={t("screens4_16.shotEditPanel.invalidDuration.title", {
          defaultValue: "Fix invalid duration before leaving"
        })}
        actions={
          <>
            <Button
              variant="text"
              color="error"
              onClick={handleDiscardInvalidLeave}
            >
              {t("screens4_16.shotEditPanel.invalidDuration.discard", {
                defaultValue: "Discard changes"
              })}
            </Button>
            <Button
              variant="contained"
              onClick={handleCancelInvalidLeave}
            >
              {t("screens4_16.shotEditPanel.keepEditing")}
            </Button>
          </>
        }
      >
        <Text>
          {t("screens4_16.shotEditPanel.invalidDuration.description", {
            defaultValue:
              "Enter a positive duration to save your changes, or discard all unsaved edits for this shot."
          })}
        </Text>
      </Dialog>

      <Dialog
        open={saveConflicts.length > 0}
        onClose={() => {
          setSaveConflicts([]);
          if (pending?.imageEditor) {
            imageLeaveResolver.current?.(false);
            imageLeaveResolver.current = null;
          }
          if (pending?.requestId !== undefined) {
            onLeaveRequestComplete?.("cancelled");
          }
          setPending(null);
        }}
        title={t("screens4_16.shotEditPanel.conflicts.title")}
        actions={
          <>
            <Button
              variant="text"
              color="inherit"
              onClick={() => {
                setSaveConflicts([]);
                if (pending?.imageEditor) {
                  imageLeaveResolver.current?.(false);
                  imageLeaveResolver.current = null;
                }
                if (pending?.requestId !== undefined) {
                  onLeaveRequestComplete?.("cancelled");
                }
                setPending(null);
              }}
            >
              {t("screens4_16.shotEditPanel.keepEditing")}
            </Button>
            <Button
              variant="text"
              color="inherit"
              onClick={() => resolveSaveConflicts("current")}
            >
              {t("screens4_16.shotEditPanel.conflicts.useCurrent")}
            </Button>
            <Button
              variant="contained"
              onClick={() => resolveSaveConflicts("mine")}
            >
              {t("screens4_16.shotEditPanel.conflicts.keepMine")}
            </Button>
          </>
        }
      >
        <FlexColumn gap={SPACING.md}>
          <Text>
            {t("screens4_16.shotEditPanel.conflicts.description")}
          </Text>
          {draft && original && shot &&
            saveConflicts.map((key) => {
              const current = draftFromShot(shot, scene);
              return (
                <FlexColumn key={key} gap={SPACING.xs}>
                  <Label>{draftLabels[key]}</Label>
                  <Caption color="secondary">{t("screens4_16.shotEditPanel.conflicts.yourEdit", { value: formatDraftValue(key, draft[key], sceneOptions, notSetLabel, editedGraphicsLabel) })}</Caption>
                  <Caption color="secondary">{t("screens4_16.shotEditPanel.conflicts.current", { value: formatDraftValue(key, current[key], sceneOptions, notSetLabel, editedGraphicsLabel) })}</Caption>
                </FlexColumn>
              );
            })}
        </FlexColumn>
      </Dialog>
    </FlexColumn>
  );
};

export const ShotEditPanel = memo(ShotEditPanelInner);
ShotEditPanel.displayName = "ShotEditPanel";

export default ShotEditPanel;
