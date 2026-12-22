/**
 * StoryboardBoard
 *
 * A compact toolbar over a grid of {@link ShotCard}s, grouped under scene
 * headers. The toolbar carries the board's name, its genre, a one-line
 * summary, and the actions that spend money (render stills, render clips);
 * the Screenplay/Direction form — including *Direct* — folds into a
 * collapsible section behind *Board settings*, open by default while the board
 * has no shots. What comes after the board — *Extract script*, *Assemble
 * timeline* — sits in a next-steps strip under the grid.
 *
 * The grid is a view of one stored order. `shot.index` is the whole order and
 * a scene is a contiguous run inside it (PRD § 7.7.3), so this file derives
 * groups and captions with {@link sceneOrder} and never writes an order of its
 * own: dropping a card is `moveShot(shotId, sceneId, position)` and the `+`
 * between cards is `insertShot(afterShotId)`. Both reindex in the store.
 *
 * Selecting a card opens the selection footer under the grid and scrolls it
 * into view; the arrow keys walk the selection along the grid.
 *
 * `Edit` on a card opens {@link ShotEditPanel} in an overlay that covers the
 * board. The board stays mounted underneath, inert, so closing the editor
 * returns to the same scroll position.
 */

import React, {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import {
  isPackageAssetUri,
  shotRenderMode,
  requiredVideoTasksForShots
} from "@nodetool-ai/protocol";
import { effectiveShotDuration } from "@nodetool-ai/timeline";
import type {
  SceneClipDirection,
  Shot,
  ShotModelRef
} from "@nodetool-ai/protocol";
import AddIcon from "@mui/icons-material/AddOutlined";
import SearchOutlinedIcon from "@mui/icons-material/SearchOutlined";
import TuneIcon from "@mui/icons-material/Tune";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import SlideshowIcon from "@mui/icons-material/Slideshow";
import PlayCircleOutlineIcon from "@mui/icons-material/PlayCircleOutline";
import NotesOutlinedIcon from "@mui/icons-material/NotesOutlined";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import StopOutlinedIcon from "@mui/icons-material/StopOutlined";
import ViewModuleOutlinedIcon from "@mui/icons-material/ViewModuleOutlined";
import ViewAgendaOutlinedIcon from "@mui/icons-material/ViewAgendaOutlined";
import ViewTimelineOutlinedIcon from "@mui/icons-material/ViewTimelineOutlined";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";

import { ASPECT_OPTIONS } from "./aspectOptions";
import {
  CLIP_TASK_LABELS,
  STILL_MODEL_TASKS,
  clipTaskForShot,
  imageValue,
  modelFieldSx,
  videoValue
} from "./shotRenderModels";
import RenderCostSummary from "./RenderCostSummary";

import ErrorBanner from "../support/ErrorBanner";
import {
  AlertBanner,
  Box,
  Card,
  Caption,
  CloseButton,
  Collapse,
  Dialog,
  Divider,
  EditorButton,
  EditorMenu,
  EmptyState,
  FlexColumn,
  FlexRow,
  FormField,
  FormGrid,
  FormSection,
  LoadingSpinner,
  MenuItemPrimitive,
  ModeSwitch,
  Panel,
  ScrollArea,
  SearchInput,
  SectionHeader,
  SelectField,
  SaveStatus,
  Skeleton,
  Text,
  TextArea,
  TextInput,
  ToolbarIconButton,
  Tooltip,
  UndoRedoButtons,
  BORDER_RADIUS,
  SPACING,
  SPACING_PX,
  Z_INDEX,
  type DocumentBarRender,
  type DocumentBarSlots,
  type SaveStatusValue,
  AssistantToggle
} from "../ui_primitives";
import {
  useBoard,
  useStoryboardStore,
  useStoryboardCanUndo,
  useStoryboardCanRedo
} from "../../stores/storyboard/StoryboardStore";
import {
  cancelBoardGenerations,
  useStoryboardGenerationStore
} from "../../stores/storyboard/StoryboardGenerationStore";
import { useGenerateShot } from "../../hooks/storyboard/useGenerateShot";
import { useSceneClipSender } from "../../hooks/storyboard/useRenderSceneClip";
import { useSceneClipModel } from "../../hooks/storyboard/useSceneClipModel";
import { planSceneClipBatch } from "../../hooks/storyboard/sceneClipBatch";
import { sceneClipBlockerText } from "./sceneClipBlockerText";
import { useStoryboardShotFocus } from "../../hooks/storyboard/useStoryboardShotFocus";
import {
  useImageModelsByProvider,
  useVideoModelsByProvider,
  type VideoModelTask
} from "../../hooks/useModelsByProvider";
import { modelMatchesTask } from "../../hooks/modelTaskMatching";
import type { ImageModelValue, VideoModelValue } from "../../stores/ApiTypes";
import LanguageModelSelect from "../properties/LanguageModelSelect";
import { useInStudio } from "../../studio/StudioContext";
import ImageModelSelect from "../properties/ImageModelSelect";
import VideoModelSelect from "../properties/VideoModelSelect";
import { useNotificationStore } from "../../stores/NotificationStore";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import { useEntities } from "../../serverState/useEntities";
import { noteCutExported } from "../../lib/analytics";
import { boardRenderContext } from "../../lib/storyboard/boardRenderContext";
import { exportStoryboardZip } from "../../utils/storyboardZip";
import { flushStoryboardSave } from "../../hooks/storyboard/storyboardSaveRegistry";
import { useTimeline } from "../../hooks/useTimelineSequence";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import {
  useRenderBatchCostEstimate,
  type RenderBatchCostEstimate
} from "../../hooks/storyboard/useRenderBatchCostEstimate";
import {
  useBoardScriptLines,
  useMeasuredShots
} from "../../hooks/storyboard/useShotDuration";
import { sceneOrder, type SceneGroup } from "../../lib/storyboard/sceneOrder";
import BoardGenreChip from "./BoardGenreChip";
import BoardLineageChip from "./BoardLineageChip";
import BoardRetryFailed from "./BoardRetryFailed";
import BoardStaleBanner from "./BoardStaleBanner";
import BoardStyleDialog from "./BoardStyleDialog";
import EntityStillModelWarning from "./EntityStillModelWarning";
import SceneHeader from "./SceneHeader";
import SceneClipControls from "./SceneClipControls";
import {
  newSceneClipShotIds,
  sceneClipStatus,
  sceneClipsInGroup
} from "./sceneClips";
import ScriptLinkControl, {
  ScriptLinkNotices,
  useScriptLinkAction
} from "./ScriptLinkControl";
import { useStoryboardSaveStatus } from "../../stores/storyboard/StoryboardSaveStatusStore";
import ShotCard from "./ShotCard";
import { SceneClipBracket, SceneClipGroupHint } from "./SceneClipBracket";
import SceneClipStage from "./SceneClipStage";
import SceneClipStageOverlay from "./SceneClipStageOverlay";
import {
  useSceneClipBrackets,
  type OpenSceneClipArgs,
  type SceneClipDraft
} from "./useSceneClipBrackets";
import { shotPreviewClip } from "./ShotActions";
import { shotWorkflowMedia } from "./shotWorkflowMedia";
import BoardActionsMenu from "./BoardActionsMenu";
import BoardMediaToggle from "./BoardMediaToggle";
import StoryboardSlideshow from "./StoryboardSlideshow";
import ShotEditPanel from "./ShotEditPanel";
import OneTakePanel from "./OneTakePanel";
const SceneClipDialog = React.lazy(() => import("./SceneClipDialog"));
const ClipEditor = React.lazy(() =>
  import("./clipEdit").then((module) => ({ default: module.ClipEditor }))
);
import ShotInsertPoint, { SHOT_INSERT_POINT_CLASS } from "./ShotInsertPoint";
import { searchSceneGroups } from "./shotSearch";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import StoryboardEntitiesField from "./StoryboardEntitiesField";
import { sceneDropTarget } from "./sceneDrop";
import { isShotNavigationKey, navigateShots } from "./shotOrder";
import {
  RENDER_BATCH_CONCURRENCY,
  renderBatchConcurrencyForProvider,
  runRenderBatch
} from "../../hooks/storyboard/renderBatchQueue";
import { isShotGenerating } from "./ShotStatusPill";
import { isAssemblableShot } from "./assembleTimeline";
import {
  getRememberedModel,
  getRememberedModelForTask
} from "../../stores/lastModelStore";
import { countOwnedClips } from "../../lib/assembledSequenceMerge";

// The preview mounts the timeline compositor; keep it out of the board bundle.
const LazyStoryboardPreview = React.lazy(() => import("./StoryboardPreview"));
// The text view carries the Markdown editor; it loads when first opened.
const LazyStoryboardTextView = React.lazy(() => import("./text/StoryboardTextView"));
// The beat sheet view carries the two-column beat sheet + project references editor.
const LazyStoryboardBeatSheetView = React.lazy(
  () => import("./StoryboardBeatSheetView")
);

interface StoryboardBoardProps {
  boardId: string;
  readOnly?: boolean;
  /** Wired by the parent to a Director run; receives the requested shot count. */
  onDirect?: (shotCount: number) => void;
  /** True while a Director run is in flight (disables and relabels the button). */
  directing?: boolean;
  /** Error from the last Director run, shown under the header fields. */
  directError?: string | null;
  /** Wired by the parent to the timeline handoff. */
  onAssemble?: () => void;
  /**
   * Opens the linked timeline. Absent: the board opens it as a workspace tab.
   */
  onOpenTimeline?: (timelineId: string) => void;
  /** True while assembly is in flight. */
  assembling?: boolean;
  /** Error from the last assembly, shown under the header fields. */
  assembleError?: string | null;
  /** Queue request whose unaccepted take should be opened in the shot editor. */
  reviewRequest?: StoryboardReviewRequest | null;
  /** Whether the parent shows the board assistant beside the board. */
  assistantOpen?: boolean;
  /** Shows or hides the assistant. The toolbar offers no toggle without it. */
  onToggleAssistant?: () => void;
  /**
   * Draws the workspace document bar. The board then hands it the save
   * status, Undo/Redo, the Board/Preview mode, the settings and assistant
   * toggles, Render, Open timeline and ⋮, and drops its own header rows.
   */
  documentBar?: DocumentBarRender;
}

const BAR_SAVE_STATUS: Record<string, SaveStatusValue> = {
  unsaved: "dirty",
  saving: "saving",
  error: "error"
};

export interface StoryboardReviewRequest {
  shotId: string;
  requestId: string;
}

const SHOT_COUNT_OPTIONS = [3, 4, 5, 6, 8, 10, 12];

/** Auto-expand the shot search bar once a board reaches this many shots. */
const SEARCH_AUTO_EXPAND_THRESHOLD = 12;

/** Minimum responsive card width: 3–4 cards on desktop, 3 at 1280px, 1 on phones. */
const RESPONSIVE_CARD_WIDTH = "34ch";

const FORM_STACK_BELOW = 860;

const settingsRailSx = {
  [`@media (min-width: ${FORM_STACK_BELOW + 1}px)`]: {
    paddingLeft: SPACING.xl,
    borderLeft: "1px solid",
    borderColor: "divider"
  }
} as const;

/**
 * Responsive shot grid across every viewport width without a manual size slider.
 */
const shotGridSx = {
  display: "grid",
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${RESPONSIVE_CARD_WIDTH}), 1fr))`,
  gap: SPACING.xl,
  alignItems: "start"
} as const;

const addShotCardSx = {
  width: "100%",
  aspectRatio: "16 / 9",
  minHeight: "10rem",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: SPACING.xs,
  p: SPACING.lg,
  borderRadius: BORDER_RADIUS.lg,
  border: "1px dashed",
  borderColor: "divider",
  bgcolor: "transparent",
  color: "text.secondary",
  cursor: "pointer",
  font: "inherit",
  "&:hover": {
    borderColor: "primary.main",
    color: "text.primary",
    bgcolor: "action.hover"
  },
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "primary.main",
    outlineOffset: "2px"
  }
} as const;

/** The editor's overlay: the board's whole area, above the board. */
const editOverlaySx = {
  position: "absolute",
  inset: 0,
  zIndex: Z_INDEX.overlay,
  bgcolor: "background.default"
} as const;

/**
 * One card's cell. It hosts the trailing insert point, which is revealed by
 * hover or by a keyboard focus landing anywhere inside the cell.
 */
const NO_SCENE_CLIPS: readonly SceneClipDirection[] = [];

const shotSlotSx = {
  position: "relative",
  [`&:hover .${SHOT_INSERT_POINT_CLASS}`]: { opacity: 1 },
  [`&:focus-within .${SHOT_INSERT_POINT_CLASS}`]: { opacity: 1 }
} as const;

/**
 * Display caption (`Shot N`) and search caption (`Scene N | Shot N`) for every
 * card from the derived scene groups. Cards sit under a Scene header, so
 * repeating the scene number on every card is redundant while search still
 * indexes both.
 */
const captionsByShotId = (
  groups: readonly SceneGroup[],
  translate: (key: string, options: Record<string, string>) => string,
  locale: string
): { card: Map<string, string>; search: Map<string, string> } => {
  const card = new Map<string, string>();
  const search = new Map<string, string>();
  const number = new Intl.NumberFormat(locale);
  groups.forEach((group, sceneIndex) => {
    group.shots.forEach((shot, shotIndex) => {
      const sceneNum = number.format(sceneIndex + 1);
      const shotNum = number.format(shotIndex + 1);
      card.set(
        shot.id,
        translate("screens4_15.storyboard.shotCard.shotNumber", {
          number: shotNum
        })
      );
      search.set(
        shot.id,
        translate("screens4_20.storyboardBoard.sceneShotCaption", {
          scene: sceneNum,
          shot: shotNum
        })
      );
    });
  });
  return { card, search };
};

/**
 * A batch render button reading "Render N stills" or "Render N clips", with
 * estimated spend tucked into the tooltip and confirmation dialog.
 */
interface RenderBatchButtonProps {
  kind: "stills" | "clips";
  label: string;
  estimate: RenderBatchCostEstimate;
  disabled: boolean;
  highlighted: boolean;
  onClick: () => void;
  /** Shares a row with its sibling on a phone instead of sizing to its label. */
  fullWidth?: boolean;
}

const RenderBatchButton: React.FC<RenderBatchButtonProps> = ({
  kind,
  label,
  estimate,
  disabled,
  highlighted,
  onClick,
  fullWidth
}) => {
  const { t, i18n } = useTranslation();
  const formatCost = (usd: number): string => {
    const fractionDigits = usd >= 0.01 ? 3 : usd > 0 ? Math.min(12, Math.ceil(-Math.log10(usd)) + 2) : 0;
    return new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: fractionDigits
    }).format(Number.isFinite(usd) ? usd : 0);
  };
  const { requestCount, cost, pricedRequestCount, reasons, notes } = estimate;
  const priced = pricedRequestCount > 0 && cost > 0;
  const partial = priced && pricedRequestCount < requestCount;
  const buttonText =
    requestCount > 0
      ? kind === "stills"
        ? t("screens4_20.storyboardBoard.renderStillsCount", {
            count: requestCount,
            defaultValue:
              requestCount === 1
                ? "Render {{count}} still"
                : "Render {{count}} stills"
          })
        : t("screens4_20.storyboardBoard.renderClipsCount", {
            count: requestCount,
            defaultValue:
              requestCount === 1
                ? "Render {{count}} clip"
                : "Render {{count}} clips"
          })
      : label;

  return (
    <Tooltip
      placement="top"
      title={
        <FlexColumn gap={SPACING.micro}>
          <Text size="small">
            {priced
              ? t("screens4_20.storyboardBoard.requestCost", {
                  count: requestCount,
                  cost: formatCost(cost),
                  partial,
                  pricedCount: pricedRequestCount
                })
              : t("screens4_20.storyboardBoard.requestCountUnpriced", { count: requestCount })}
          </Text>
          {reasons.map((reason) => (
            <Caption key={reason} color="secondary">
              {reason}
            </Caption>
          ))}
          {priced &&
            notes.map((note) => (
              <Caption key={note} color="secondary">
                {note}
              </Caption>
            ))}
          {priced && (
            <Caption color="secondary">
              {t("screens4_20.storyboardBoard.providerPricingNote")}
            </Caption>
          )}
        </FlexColumn>
      }
    >
      {/* A disabled button swallows pointer events, so the tooltip needs a host. */}
      <FlexRow
        component="span"
        sx={fullWidth ? { flex: 1, minWidth: 0 } : undefined}
      >
        <EditorButton
          variant={highlighted ? "contained" : "outlined"}
          color="primary"
          aria-current={highlighted ? "step" : undefined}
          onClick={onClick}
          disabled={disabled}
          fullWidth={fullWidth}
        >
          {buttonText}
        </EditorButton>
      </FlexRow>
    </Tooltip>
  );
};

const StoryboardBoardInner: React.FC<StoryboardBoardProps> = ({
  boardId,
  readOnly,
  onDirect,
  directing,
  directError,
  onAssemble,
  onOpenTimeline,
  assembling,
  assembleError,
  reviewRequest,
  assistantOpen = false,
  onToggleAssistant,
  documentBar
}) => {
  const { t, i18n } = useTranslation();
  const formatCost = (usd: number): string => {
    const fractionDigits = usd >= 0.01 ? 3 : usd > 0 ? Math.min(12, Math.ceil(-Math.log10(usd)) + 2) : 0;
    return new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: fractionDigits
    }).format(Number.isFinite(usd) ? usd : 0);
  };
  const {
    title,
    brief,
    style,
    genre,
    entityIds,
    aspectRatio,
    directorModel,
    imageModel,
    videoModel,
    screenplay,
    shots,
    activeShotId,
    timelineId
  } = useBoard(boardId);

  // Land on the shot a script line or a cut clip linked to, once it has loaded.
  useStoryboardShotFocus(boardId);

  const inStudio = useInStudio();
  const theme = useTheme();
  const compactToolbar = useMediaQuery(theme.breakpoints.down("sm"));
  const setTitle = useStoryboardStore((state) => state.setTitle);
  const setBrief = useStoryboardStore((state) => state.setBrief);
  const setStyle = useStoryboardStore((state) => state.setStyle);
  const setAspectRatio = useStoryboardStore((state) => state.setAspectRatio);
  const setDirectorModel = useStoryboardStore(
    (state) => state.setDirectorModel
  );
  const setImageModel = useStoryboardStore((state) => state.setImageModel);
  const setVideoModel = useStoryboardStore((state) => state.setVideoModel);
  const selectShot = useStoryboardStore((state) => state.selectShot);
  const removeShots = useStoryboardStore((state) => state.removeShots);
  const addShot = useStoryboardStore((state) => state.addShot);
  const insertShot = useStoryboardStore((state) => state.insertShot);
  const moveShot = useStoryboardStore((state) => state.moveShot);
  const undo = useStoryboardStore((state) => state.undo);
  const redo = useStoryboardStore((state) => state.redo);
  const canUndo = useStoryboardCanUndo(boardId);
  const canRedo = useStoryboardCanRedo(boardId);
  const onUndo = useCallback(() => undo(boardId), [undo, boardId]);
  const onRedo = useCallback(() => redo(boardId), [redo, boardId]);
  const barMode = !!documentBar;
  const saveStatus = useStoryboardSaveStatus(boardId);
  const scriptLink = useScriptLinkAction(boardId, directing);
  const [renderCaret, setRenderCaret] = useState<HTMLButtonElement | null>(
    null
  );
  const [renderMenuOpen, setRenderMenuOpen] = useState(false);

  const [shotCount, setShotCount] = useState<number>(6);
  const [confirmRedirect, setConfirmRedirect] = useState(false);
  const [view, setView] = useState<"beats" | "board" | "preview" | "text">("board");
  const previewOpen = view === "preview";
  const openBoardView = useCallback(() => setView("board"), []);
  const togglePreview = useCallback(() => setView((current) => (current === "preview" ? "board" : "preview")), []);
  // The shot the slideshow opens on: null opens it on the selection (or the
  // first shot); undefined keeps it closed.
  const [slideshowStart, setSlideshowStart] = useState<
    string | null | undefined
  >(undefined);
  const openSlideshow = useCallback(() => setSlideshowStart(null), []);
  const handlePlayShot = useCallback(
    (shotId: string) => setSlideshowStart(shotId),
    []
  );
  const closeSlideshow = useCallback(() => setSlideshowStart(undefined), []);
  const [downloading, setDownloading] = useState(false);
  const [downloadFallbackError, setDownloadFallbackError] = useState<
    string | null
  >(null);
  const [assembleConfirmOpen, setAssembleConfirmOpen] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const openStyle = useCallback(() => setStyleOpen(true), []);
  const closeStyle = useCallback(() => setStyleOpen(false), []);
  const [renderDialog, setRenderDialog] = useState<{
    kind: "stills" | "clips";
    shotIds: string[] | null;
  } | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [stillSelection, setStillSelection] = useState<ImageModelValue | null>(
    null
  );
  const [clipSelections, setClipSelections] = useState<
    Partial<Record<VideoModelTask, VideoModelValue>>
  >({});
  const { models: imageModels } = useImageModelsByProvider();
  const { models: videoModels } = useVideoModelsByProvider();
  const imageDefault = useModelPreferencesStore(
    (state) => state.defaults["image_model"]
  );

  // Which shot's editor is open, and which cell it opened on. The board holds
  // this rather than the card, because the overlay covers the whole board.
  const [editing, setEditing] = useState<{
    shotId: string;
    focus: "fields" | "dialogue";
  } | null>(null);
  const [leaveRequest, setLeaveRequest] = useState<{
    id: number;
    reason: "switch" | "download";
    shotId?: string;
    focus?: "fields" | "dialogue";
  } | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(
    null
  );
  const selectSingleShot = useCallback(
    (shotId: string) => {
      setMultiSelectedIds([shotId]);
      setSelectionAnchorId(shotId);
      selectShot(boardId, shotId);
    },
    [selectShot, boardId]
  );

  const nextLeaveRequestId = useRef(0);
  const handleEditShot = useCallback(
    (shotId: string, focus: "fields" | "dialogue" = "fields") => {
      if (editing && editing.shotId !== shotId) {
        nextLeaveRequestId.current += 1;
        setLeaveRequest({
          id: nextLeaveRequestId.current,
          reason: "switch",
          shotId,
          focus
        });
        return;
      }
      selectSingleShot(shotId);
      setEditing({ shotId, focus });
    },
    [editing, selectSingleShot]
  );
  const handleEditShotFields = useCallback(
    (shotId: string) => handleEditShot(shotId, "fields"),
    [handleEditShot]
  );
  // Keyed on the request object, not its id: asking to review the same take
  // twice (after closing the editor) is two requests.
  const handledReviewRequest = useRef<typeof reviewRequest>(null);
  useEffect(() => {
    if (
      readOnly ||
      !reviewRequest ||
      handledReviewRequest.current === reviewRequest
    ) {
      return;
    }
    handledReviewRequest.current = reviewRequest;
    handleEditShot(reviewRequest.shotId, "fields");
  }, [handleEditShot, readOnly, reviewRequest]);
  const closeEditing = useCallback(() => setEditing(null), []);
  // The edited shot can leave the board (deleted, undone, re-directed). With
  // no panel mounted, nothing would answer a leave request, and every other
  // Edit button and Download ZIP would wait on it.
  useEffect(() => {
    if (editing && !shots.some((s) => s.id === editing.shotId)) {
      setEditing(null);
      setLeaveRequest(null);
    }
  }, [editing, shots]);
  // Stepping from the panel moves it to the shot it steps to; the focus goes
  // back to the fields, since the dialogue cell was this shot's request.
  const handleEditingShotChange = useCallback(
    (shotId: string) => {
      selectSingleShot(shotId);
      setEditing({ shotId, focus: "fields" });
    },
    [selectSingleShot]
  );

  // The one grouping pass the render needs: the headers, the cards under each,
  // the captions, and the scene a drop resolves against all read it.
  const scenes = screenplay?.scenes;
  const sceneGroups = useMemo(() => sceneOrder(shots, scenes), [shots, scenes]);
  const captions = useMemo(
    () => captionsByShotId(sceneGroups, t, i18n.resolvedLanguage ?? i18n.language),
    [sceneGroups, t, i18n.resolvedLanguage, i18n.language]
  );
  // Each card shows the length its clip renders at: the takes of a linked
  // script when they time the shot, the shot's own seconds otherwise.
  const scriptLines = useBoardScriptLines(boardId);
  const durations = useMemo(() => {
    const seconds = new Map<string, number>();
    for (const shot of shots) {
      const duration = effectiveShotDuration(shot, scriptLines).seconds;
      if (duration != null && duration > 0) {
        seconds.set(shot.id, duration);
      }
    }
    return seconds;
  }, [shots, scriptLines]);
  // Quick search narrows the cards shown. Reordering and inserting act on the
  // full board, so both are off while a query hides shots.
  const [shotQuery, setShotQuery] = useState("");
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = shotQuery.trim() !== "";
  const showFullSearch =
    shots.length >= SEARCH_AUTO_EXPAND_THRESHOLD || searchExpanded || searching;
  const visibleGroups = useMemo(
    () => searchSceneGroups(sceneGroups, shotQuery, captions.search),
    [sceneGroups, shotQuery, captions.search]
  );
  const visibleShotIds = useMemo(
    () => visibleGroups.flatMap((group) => group.shots.map((shot) => shot.id)),
    [visibleGroups]
  );
  const focusSearch = useCallback(() => {
    if (shots.length === 0) {
      return;
    }
    setSearchExpanded(true);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, [shots.length]);
  const toggleSearch = useCallback(() => {
    if (showFullSearch) {
      setShotQuery("");
      setSearchExpanded(false);
      return;
    }
    setSearchExpanded(true);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, [showFullSearch]);
  useGlobalCombo("/", focusSearch, {
    target: () => searchRef.current ?? gridRef.current
  });
  const sceneClips =
    useStoryboardStore((state) => state.boards[boardId]?.sceneClips) ??
    NO_SCENE_CLIPS;
  const sceneClipsByGroup = useMemo(
    () =>
      new Map(
        sceneGroups.map((group) => [
          group.sceneId,
          sceneClipsInGroup(group.shots, sceneClips)
        ])
      ),
    [sceneGroups, sceneClips]
  );
  const [sceneClipDialog, setSceneClipDialog] =
    useState<SceneClipDraft | null>(null);
  const openSceneClip = useCallback(
    (sceneId: string | null, clip: SceneClipDirection | null) => {
      const group = sceneGroups.find((g) => g.sceneId === sceneId);
      if (!group) {
        return;
      }
      setSceneClipDialog(
        clip
          ? { sceneShots: group.shots, clip, saved: true }
          : {
              sceneShots: group.shots,
              clip: {
                id: crypto.randomUUID(),
                prompt: "",
                shot_ids: newSceneClipShotIds(
                  group.shots,
                  sceneClipsByGroup.get(sceneId) ?? NO_SCENE_CLIPS
                )
              },
              saved: false
            }
      );
    },
    [sceneGroups, sceneClipsByGroup]
  );
  const closeSceneClip = useCallback(() => setSceneClipDialog(null), []);
  const [openClip, setOpenClip] = useState<OpenSceneClipArgs | null>(null);
  const closeClip = useCallback(() => setOpenClip(null), []);
  const brackets = useSceneClipBrackets({
    boardId,
    readOnly,
    onOpenDraft: setSceneClipDialog,
    onOpenClip: readOnly ? undefined : setOpenClip
  });
  // How many cards fit a row, so a bracket that wraps can say it continues.
  const [gridColumns, setGridColumns] = useState(0);

  const hasShots = shots.length > 0;
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || typeof ResizeObserver === "undefined") {
      return;
    }
    const measure = (): void => {
      const group = grid.querySelector<HTMLElement>('[role="group"]');
      const tracks = group
        ? getComputedStyle(group).gridTemplateColumns.split(" ")
        : [];
      setGridColumns(tracks.length);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [hasShots, view]);
  const hasAnyClip = useMemo(
    () => shots.some((shot) => Boolean(shotPreviewClip(shot))),
    [shots]
  );
  const boardWorkflowMedia = useMemo(
    () => shots.flatMap(shotWorkflowMedia),
    [shots]
  );

  // A board with no shots is a board being set up: the form is the surface.
  // Once shots exist the grid is, and the form folds behind the toolbar.
  const [settingsOpen, setSettingsOpen] = useState(!hasShots);
  const toggleSettings = useCallback(
    () => setSettingsOpen((open) => !open),
    []
  );
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const settingsPanelId = `storyboard-board-settings-${boardId}`;
  const [oneTakeOpen, setOneTakeOpen] = useState(false);
  const toggleOneTake = useCallback(() => setOneTakeOpen((open) => !open), []);
  const closeOneTake = useCallback(() => setOneTakeOpen(false), []);
  const oneTakePanelId = `storyboard-one-take-${boardId}`;

  const gridRef = useRef<HTMLDivElement>(null);

  // Multi-selection for batch rendering or deleting specific shots.
  // Plain clicks keep `activeShotId` as the single selected shot; Ctrl/Cmd
  // toggles a card and Shift extends a range along `visibleShotIds`.
  const shotIdSet = useMemo(() => new Set(shots.map((s) => s.id)), [shots]);
  const selectedShotIds = useMemo(() => {
    const valid = multiSelectedIds.filter((id) => shotIdSet.has(id));
    if (valid.length > 0) {
      return valid;
    }
    return activeShotId && shotIdSet.has(activeShotId) ? [activeShotId] : [];
  }, [multiSelectedIds, activeShotId, shotIdSet]);
  const selectedShotIdSet = useMemo(
    () => new Set(selectedShotIds),
    [selectedShotIds]
  );
  const selectedShots = useMemo(
    () => shots.filter((shot) => selectedShotIdSet.has(shot.id)),
    [shots, selectedShotIdSet]
  );
  const clearMultiSelection = useCallback(() => {
    setMultiSelectedIds([]);
    setSelectionAnchorId(null);
    selectShot(boardId, null);
  }, [selectShot, boardId]);

  const handleConfirmBulkDelete = useCallback(() => {
    setConfirmBulkDelete(false);
    if (selectedShotIds.length === 0) {
      return;
    }
    removeShots(boardId, selectedShotIds);
    setMultiSelectedIds([]);
    setSelectionAnchorId(null);
  }, [removeShots, boardId, selectedShotIds]);

  // Single click selects one shot; Ctrl/Cmd toggles membership; Shift extends
  // a contiguous range; double-click or Enter opens the shot editor; Space
  // plays from the selected shot.
  const handleSelectShot = useCallback(
    (shotId: string, event?: React.MouseEvent<HTMLDivElement>) => {
      if (event?.shiftKey) {
        const anchor = selectionAnchorId ?? activeShotId ?? shotId;
        const fromIndex = visibleShotIds.indexOf(anchor);
        const toIndex = visibleShotIds.indexOf(shotId);
        if (fromIndex >= 0 && toIndex >= 0) {
          const start = Math.min(fromIndex, toIndex);
          const end = Math.max(fromIndex, toIndex);
          const range = visibleShotIds.slice(start, end + 1);
          const next =
            event.ctrlKey || event.metaKey
              ? Array.from(new Set([...selectedShotIds, ...range]))
              : range;
          setMultiSelectedIds(next);
          if (!selectionAnchorId) {
            setSelectionAnchorId(anchor);
          }
          selectShot(boardId, shotId);
          return;
        }
      }
      if (event && (event.ctrlKey || event.metaKey)) {
        const next = selectedShotIds.includes(shotId)
          ? selectedShotIds.filter((id) => id !== shotId)
          : [...selectedShotIds, shotId];
        setMultiSelectedIds(next);
        setSelectionAnchorId(shotId);
        selectShot(boardId, next.at(-1) ?? null);
        return;
      }
      selectSingleShot(shotId);
    },
    [
      selectionAnchorId,
      activeShotId,
      visibleShotIds,
      selectedShotIds,
      selectShot,
      selectSingleShot,
      boardId
    ]
  );

  // Arrow keys walk the selection along the grid and move focus with it;
  // Enter opens the shot editor; Space plays from the shot; Escape clears selection.
  const handleGridKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented) {
        return;
      }
      // SAFETY: keydown on the grid fires for DOM elements, never a bare EventTarget.
      const target = event.target as HTMLElement;
      if (
        !gridRef.current?.contains(target) ||
        target.closest(
          "input, textarea, select, [contenteditable=true], [role=combobox], [role=listbox], [role=slider]"
        ) ||
        target.closest(".shot-edit-panel")
      ) {
        return;
      }
      const focusedCardId =
        target.closest("[data-shot-id]")?.getAttribute("data-shot-id") ?? null;
      const targetShotId = focusedCardId ?? activeShotId;
      const insideNestedButton = Boolean(
        target.closest("button, a, [role='menuitem']")
      );
      if (event.key === "Enter" && !insideNestedButton && targetShotId && !readOnly) {
        event.preventDefault();
        handleEditShot(targetShotId, "fields");
        return;
      }
      if (event.key === " " && !insideNestedButton && targetShotId) {
        event.preventDefault();
        setSlideshowStart(targetShotId);
        return;
      }
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        !insideNestedButton &&
        !readOnly &&
        !directing &&
        selectedShotIds.length > 1
      ) {
        event.preventDefault();
        setConfirmBulkDelete(true);
        return;
      }
      if (event.key === "Escape") {
        if (activeShotId || multiSelectedIds.length > 0) {
          event.preventDefault();
          clearMultiSelection();
        }
        return;
      }
      if (!isShotNavigationKey(event.key)) {
        return;
      }
      const next = navigateShots(visibleShotIds, activeShotId, event.key);
      if (!next) {
        return;
      }
      event.preventDefault();
      setMultiSelectedIds([]);
      setSelectionAnchorId(next);
      if (next !== activeShotId) {
        selectShot(boardId, next);
      }
      gridRef.current
        ?.querySelector<HTMLElement>(`[data-shot-id="${next}"]`)
        ?.focus();
    },
    [
      visibleShotIds,
      activeShotId,
      multiSelectedIds.length,
      selectedShotIds.length,
      directing,
      clearMultiSelection,
      selectShot,
      boardId,
      readOnly,
      handleEditShot
    ]
  );

  // Enter in the search field opens the first match: it is selected and
  // focused through the same single-selection path as a plain card click,
  // clearing any prior multi-selection and resetting the selection anchor.
  const handleSearchSubmit = useCallback(() => {
    const first = visibleShotIds[0];
    if (!first || !searching) {
      return;
    }
    handleSelectShot(first);
    // Focus also scrolls the card into view.
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-shot-id="${first}"]`)
      ?.focus();
  }, [visibleShotIds, searching, handleSelectShot]);

  // Drag one card onto another: the dragged shot takes the target's slot.
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const handleDragStart = useCallback((shotId: string) => {
    setDraggingId(shotId);
  }, []);
  const handleDragEnter = useCallback(
    (shotId: string) => {
      if (!draggingId) {
        return;
      }
      setDropTargetId(shotId === draggingId ? null : shotId);
    },
    [draggingId]
  );
  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    setDropTargetId(null);
  }, []);
  // A drop can cross a scene header, so it names a scene and a position in it
  // rather than rewriting a flat list (PRD § 7.7.3). The store reindexes.
  const handleDrop = useCallback(
    (targetId: string) => {
      const drop = draggingId
        ? sceneDropTarget(sceneGroups, draggingId, targetId)
        : null;
      if (draggingId && drop) {
        moveShot(boardId, draggingId, drop.sceneId, drop.position);
      }
      setDraggingId(null);
      setDropTargetId(null);
    },
    [draggingId, moveShot, boardId, sceneGroups]
  );

  // A shot added by hand opens in the inspector, blank, ready to describe.
  const handleAddShot = useCallback(() => {
    addShot(boardId);
  }, [addShot, boardId]);

  // The `+` between two cards: the new shot joins the scene of the card it
  // follows, and the store reindexes the board around it.
  const handleInsertShot = useCallback(
    (afterShotId: string) => {
      insertShot(boardId, afterShotId);
    },
    [insertShot, boardId]
  );

  const runDirect = useCallback(() => {
    onDirect?.(shotCount);
  }, [onDirect, shotCount]);

  // Directing rewrites the whole screenplay, replacing every existing shot
  // (and its generated stills and clips). Confirm before clobbering work.
  const handleDirect = useCallback(() => {
    if (hasShots) {
      setConfirmRedirect(true);
      return;
    }
    runDirect();
  }, [hasShots, runDirect]);

  const handleConfirmRedirect = useCallback(() => {
    setConfirmRedirect(false);
    runDirect();
  }, [runDirect]);

  const hasRenderedShot = useMemo(() => shots.some(isAssemblableShot), [shots]);
  const assemblableShotCount = shots.filter(isAssemblableShot).length;
  const skippedAssemblyCount = shots.length - assemblableShotCount;
  const hasUnselectedClip = shots.some(
    (shot) =>
      !shot.clip && shot.clip_versions?.some((version) => !!version.asset_id)
  );
  const linkedTimeline = useTimeline(timelineId);
  const replacedClipCount = linkedTimeline.data
    ? countOwnedClips(linkedTimeline.data.clips, {
        boardId,
        scriptId: screenplay?.script_id ?? null
      })
    : null;
  const handleAssembleClick = useCallback(() => {
    if (timelineId) {
      setAssembleConfirmOpen(true);
      return;
    }
    onAssemble?.();
  }, [timelineId, onAssemble]);
  const handleOpenTimeline = useCallback(() => {
    if (!timelineId) {
      return;
    }
    if (onOpenTimeline) {
      onOpenTimeline(timelineId);
      return;
    }
    useWorkspaceTabsStore.getState().openTab({
      type: "timeline",
      ref: timelineId,
      mode: "edit",
      title: linkedTimeline.data?.name,
      projectId: linkedTimeline.data?.projectId
    });
  }, [timelineId, onOpenTimeline, linkedTimeline.data]);
  const handleConfirmAssemble = useCallback(() => {
    setAssembleConfirmOpen(false);
    onAssemble?.();
  }, [onAssemble]);

  // The preview plays clips and falls back to held keyframe stills, so any
  // shot carrying either asset is enough to have something to watch. An
  // installed example board's stills are shipped `package://` files with no
  // asset id, and the player holds those too.
  const hasPlayableShot = useMemo(
    () =>
      shots.some(
        (s) =>
          !!s.clip?.asset_id ||
          !!s.keyframe?.asset_id ||
          isPackageAssetUri(s.keyframe?.uri)
      ),
    [shots]
  );

  // Stills are the board's picture of each shot, for review. Only a legacy
  // keyframe-mode clip reads one; every other clip renders without it.
  const pendingStills = useMemo(
    () =>
      shots.filter(
        (s) =>
          shotRenderMode(s) !== "direct" &&
          !s.keyframe &&
          (s.status === "planned" || s.status === "failed")
      ),
    [shots]
  );

  const hasIncompleteStills = shots.some(
    (s) => shotRenderMode(s) !== "direct" && !s.keyframe
  );

  const pendingClips = useMemo(
    () =>
      shots.filter(
        (s) =>
          (!!s.keyframe ||
            shotRenderMode(s) === "direct" ||
            shotRenderMode(s) === "reference") &&
          !s.clip &&
          // A shot another shot's clip already covers has nothing to render.
          !s.covered_by &&
          s.status !== "keyframe_generating" &&
          s.status !== "clip_generating"
      ),
    [shots]
  );

  const selectedStillTargets = useMemo(
    () =>
      selectedShots.filter(
        (s) => shotRenderMode(s) !== "direct" && !isShotGenerating(s)
      ),
    [selectedShots]
  );

  const selectedClipTargets = useMemo(
    () =>
      selectedShots.filter(
        (s) =>
          (!!s.keyframe ||
            shotRenderMode(s) === "direct" ||
            shotRenderMode(s) === "reference") &&
          !s.covered_by &&
          !isShotGenerating(s)
      ),
    [selectedShots]
  );

  const dialogStillTargets = useMemo(() => {
    if (renderDialog?.kind === "stills" && renderDialog.shotIds) {
      const targetSet = new Set(renderDialog.shotIds);
      return shots.filter(
        (s) =>
          targetSet.has(s.id) &&
          shotRenderMode(s) !== "direct" &&
          !isShotGenerating(s)
      );
    }
    return pendingStills;
  }, [renderDialog, shots, pendingStills]);

  const dialogClipTargets = useMemo(() => {
    if (renderDialog?.kind === "clips" && renderDialog.shotIds) {
      const targetSet = new Set(renderDialog.shotIds);
      return shots.filter(
        (s) =>
          targetSet.has(s.id) &&
          (!!s.keyframe ||
            shotRenderMode(s) === "direct" ||
            shotRenderMode(s) === "reference") &&
          !s.covered_by &&
          !isShotGenerating(s)
      );
    }
    return pendingClips;
  }, [renderDialog, shots, pendingClips]);

  const activeBoardJobCount = useStoryboardGenerationStore((state) => {
    let count = 0;
    for (const job of Object.values(state.shotJobs)) {
      if (
        job.boardId === boardId &&
        (job.status === "queued" || job.status === "running")
      ) {
        count += 1;
      }
    }
    return count;
  });
  const generatingShotCount = useMemo(
    () => shots.filter(isShotGenerating).length,
    [shots]
  );
  const isBoardGenerating = activeBoardJobCount > 0 || generatingShotCount > 0;
  const handleStopAllGeneration = useCallback(() => {
    cancelBoardGenerations(boardId);
  }, [boardId]);

  const nextRenderStep = hasIncompleteStills
    ? pendingStills.length > 0
      ? "stills"
      : null
    : pendingClips.length > 0
      ? "clips"
      : null;
  const stillStepActive = nextRenderStep === "stills";
  const clipStepActive = nextRenderStep === "clips";
  // Neighboring shots of one scene render as one scene clip; the rest render
  // alone.
  const sceneClipContext = useSceneClipModel(boardId);
  const sendSceneClip = useSceneClipSender(boardId);
  const storedBoard = useStoryboardStore((state) => state.boards[boardId]);
  const measuredShots = useMeasuredShots(boardId, shots);
  const batchBoard = useMemo(
    () =>
      storedBoard && {
        ...storedBoard,
        shots: measuredShots,
        sceneClips: [...sceneClips]
      },
    [storedBoard, measuredShots, sceneClips]
  );
  const [sceneModelSelection, setSceneModelSelection] =
    useState<VideoModelValue | null>(null);
  const clipSelectionIds =
    renderDialog?.kind === "clips" ? renderDialog.shotIds : null;
  const sceneClipBatch = useMemo(
    () =>
      planSceneClipBatch({
        board: batchBoard,
        ...sceneClipContext,
        model:
          renderDialog?.kind === "clips" && sceneModelSelection
            ? {
                id: sceneModelSelection.id,
                provider: sceneModelSelection.provider,
                name: sceneModelSelection.name
              }
            : sceneClipContext.model,
        targetIds: new Set(dialogClipTargets.map((shot) => shot.id)),
        selection: Boolean(clipSelectionIds)
      }),
    [
      batchBoard,
      sceneClipContext,
      renderDialog,
      sceneModelSelection,
      dialogClipTargets,
      clipSelectionIds
    ]
  );
  const singleClipTargets = useMemo(
    () =>
      dialogClipTargets.filter(
        (shot) => !sceneClipBatch.groupedShotIds.has(shot.id)
      ),
    [dialogClipTargets, sceneClipBatch]
  );
  const hasClipWork =
    sceneClipBatch.render.length > 0 || singleClipTargets.length > 0;
  const clipModelTasks = requiredVideoTasksForShots(singleClipTargets);
  const settingsVisible = settingsOpen;

  // The toolbar's one-line summary: how big the board is, how it looks, and
  // who is in it — the fields the folded form would otherwise hide.
  const { data: allEntities } = useEntities();
  // Every card's stale marker compares against the same board values the
  // enqueue path stamped a version with, so it is derived once here rather
  // than per card (PRD § 7.7.4). Built from what `useBoard` already returned,
  // not a second read of the store.
  const renderContext = useCallback(
    (shot: Shot) =>
      boardRenderContext(
        { aspectRatio, style, entityIds, imageModel, videoModel, screenplay },
        allEntities ?? [],
        shot
      ),
    [
      aspectRatio,
      style,
      entityIds,
      imageModel,
      videoModel,
      screenplay,
      allEntities
    ]
  );

  const { generateKeyframe, generateClip } = useGenerateShot();
  const resolveImageModel = useCallback(
    (value: ShotModelRef | null | undefined): ImageModelValue | null => {
      if (!value) {
        return null;
      }
      const model = imageModels.find(
        (candidate) =>
          candidate.id === value.id && candidate.provider === value.provider
      );
      return model ? imageValue(model) : null;
    },
    [imageModels]
  );
  const findRememberedImageModel = useCallback((): ImageModelValue | null => {
    const remembered = getRememberedModel("image");
    if (!remembered?.model || !remembered.provider) {
      return null;
    }
    return resolveImageModel({
      id: remembered.model,
      provider: remembered.provider
    });
  }, [resolveImageModel]);

  const resolveVideoModel = useCallback(
    (
      value: ShotModelRef | null | undefined,
      task: VideoModelTask
    ): VideoModelValue | null => {
      if (!value) {
        return null;
      }
      const model = videoModels.find(
        (candidate) =>
          candidate.id === value.id &&
          candidate.provider === value.provider &&
          modelMatchesTask(candidate.supported_tasks, task)
      );
      return model ? videoValue(model) : null;
    },
    [videoModels]
  );

  const findRememberedVideoModel = useCallback(
    (task: VideoModelTask): VideoModelValue | null => {
      const remembered =
        getRememberedModelForTask("video", task) ?? getRememberedModel("video");
      if (!remembered?.model || !remembered.provider) {
        return null;
      }
      return resolveVideoModel(
        { id: remembered.model, provider: remembered.provider },
        task
      );
    },
    [resolveVideoModel]
  );

  const defaultStillSelection = useMemo(
    () =>
      findRememberedImageModel() ??
      [...shots]
        .reverse()
        .map((shot) => resolveImageModel(shot.still_model))
        .find((model): model is ImageModelValue => model !== null) ??
      resolveImageModel(imageModel) ??
      // The saved image default, which connecting a provider sets. An
      // installed example board has no model of its own to fall back on.
      resolveImageModel(imageDefault),
    [findRememberedImageModel, shots, resolveImageModel, imageModel, imageDefault]
  );

  const defaultClipSelectionsForTasks = useCallback(
    (tasks: readonly VideoModelTask[]) => {
      const selections: Partial<Record<VideoModelTask, VideoModelValue>> = {};
      for (const task of tasks) {
        const shotModel = [...shots]
          .reverse()
          .filter((shot) => clipTaskForShot(shot) === task)
          .map((shot) => resolveVideoModel(shot.clip_model, task))
          .find((model): model is VideoModelValue => model !== null);
        const selected =
          findRememberedVideoModel(task) ??
          shotModel ??
          resolveVideoModel(videoModel, task);
        if (selected) {
          selections[task] = selected;
        }
      }
      return selections;
    },
    [shots, findRememberedVideoModel, resolveVideoModel, videoModel]
  );

  const defaultClipSelections = useMemo(
    () => defaultClipSelectionsForTasks(clipModelTasks),
    [defaultClipSelectionsForTasks, clipModelTasks]
  );

  const openStillRenderDialog = useCallback(() => {
    setStillSelection(defaultStillSelection);
    setRenderDialog({ kind: "stills", shotIds: null });
  }, [defaultStillSelection]);

  const resetSceneModelSelection = useCallback(() => {
    const entry = videoModels.find(
      (candidate) =>
        candidate.id === sceneClipContext.model?.id &&
        candidate.provider === sceneClipContext.model.provider
    );
    setSceneModelSelection(
      entry
        ? videoValue(entry)
        : findRememberedVideoModel("reference_to_video")
    );
  }, [videoModels, sceneClipContext.model, findRememberedVideoModel]);

  const openClipRenderDialog = useCallback(() => {
    resetSceneModelSelection();
    setClipSelections(
      defaultClipSelectionsForTasks(requiredVideoTasksForShots(pendingClips))
    );
    setRenderDialog({ kind: "clips", shotIds: null });
  }, [defaultClipSelectionsForTasks, pendingClips, resetSceneModelSelection]);

  const openSelectedStillRenderDialog = useCallback(() => {
    if (selectedStillTargets.length === 0) {
      return;
    }
    setStillSelection(defaultStillSelection);
    setRenderDialog({
      kind: "stills",
      shotIds: selectedStillTargets.map((shot) => shot.id)
    });
  }, [defaultStillSelection, selectedStillTargets]);

  const openSelectedClipRenderDialog = useCallback(() => {
    if (selectedClipTargets.length === 0) {
      return;
    }
    resetSceneModelSelection();
    setClipSelections(
      defaultClipSelectionsForTasks(
        requiredVideoTasksForShots(selectedClipTargets)
      )
    );
    setRenderDialog({
      kind: "clips",
      shotIds: selectedClipTargets.map((shot) => shot.id)
    });
  }, [
    defaultClipSelectionsForTasks,
    selectedClipTargets,
    resetSceneModelSelection
  ]);

  // A shot that cannot start records the reason on itself (its card shows it,
  // and it is toasted), so one failure must not stop the rest of the batch.
  const handleGenerateAllStills = useCallback(() => {
    if (!stillSelection || dialogStillTargets.length === 0) {
      return;
    }
    setImageModel(boardId, stillSelection);
    setRenderDialog(null);
    void runRenderBatch(
      "keyframe",
      dialogStillTargets.map((shot) => shot.id),
      async (shotId, batchId) => {
        // Read when its turn comes: a shot edited or removed while it waited
        // renders as it stands now, or not at all.
        const shot = useStoryboardStore
          .getState()
          .getBoard(boardId)
          ?.shots.find((candidate) => candidate.id === shotId);
        if (shot) {
          await generateKeyframe(boardId, shot, stillSelection, batchId);
        }
      },
      renderBatchConcurrencyForProvider(stillSelection.provider),
      boardId
    );
  }, [dialogStillTargets, generateKeyframe, boardId, stillSelection, setImageModel]);
  const handleGenerateAllClips = useCallback(() => {
    if (!hasClipWork || clipModelTasks.some((task) => !clipSelections[task])) {
      return;
    }
    const lastTask = clipModelTasks.at(-1);
    const lastModel = lastTask ? clipSelections[lastTask] : sceneModelSelection;
    if (lastModel) {
      setVideoModel(boardId, lastModel);
    }
    setRenderDialog(null);
    // An automatic group becomes a saved scene clip when it renders.
    const sceneClipsByOwner = new Map(
      sceneClipBatch.render.map((item) => {
        const id = item.saved.id || crypto.randomUUID();
        if (!item.saved.id) {
          useStoryboardStore
            .getState()
            .setSceneClip(boardId, { ...item.saved, id });
        }
        return [item.ownerShotId, { ...item.send, id }] as const;
      })
    );
    const batchId = crypto.randomUUID();
    void runRenderBatch(
      "clip",
      [
        ...sceneClipsByOwner.keys(),
        ...singleClipTargets.map((shot) => shot.id)
      ],
      async (shotId) => {
        const sceneClip = sceneClipsByOwner.get(shotId);
        if (sceneClip) {
          await sendSceneClip(sceneClip).catch((error: unknown) => {
            useNotificationStore.getState().addNotification({
              type: "error",
              alert: true,
              dismissable: true,
              content: `${t("screens4_14.storyboard.sceneClip.startFailed")} ${
                error instanceof Error ? error.message : String(error)
              }`
            });
          });
          return;
        }
        const shot = useStoryboardStore
          .getState()
          .getBoard(boardId)
          ?.shots.find((candidate) => candidate.id === shotId);
        if (shot) {
          await generateClip(
            boardId,
            shot,
            clipSelections[clipTaskForShot(shot)],
            batchId
          );
        }
      },
      RENDER_BATCH_CONCURRENCY,
      boardId
    );
  }, [
    hasClipWork,
    sceneClipBatch,
    singleClipTargets,
    sendSceneClip,
    sceneModelSelection,
    generateClip,
    boardId,
    clipModelTasks,
    clipSelections,
    setVideoModel,
    t
  ]);

  // What each batch button is about to spend, over exactly the shots it loops.
  const effectiveStillSelection =
    renderDialog?.kind === "stills" ? stillSelection : defaultStillSelection;
  const stillModelForShot = useCallback(
    () => effectiveStillSelection,
    [effectiveStillSelection]
  );
  const effectiveClipSelections =
    renderDialog?.kind === "clips" ? clipSelections : defaultClipSelections;
  const clipModelForShot = useCallback(
    (shot: Shot) => effectiveClipSelections[clipTaskForShot(shot)] ?? null,
    [effectiveClipSelections]
  );
  const stillsCost = useRenderBatchCostEstimate(
    boardId,
    dialogStillTargets,
    "still",
    stillModelForShot
  );
  const singleClipsCost = useRenderBatchCostEstimate(
    boardId,
    singleClipTargets,
    "clip",
    clipModelForShot
  );
  const clipsCost = useMemo((): RenderBatchCostEstimate => {
    const priced = sceneClipBatch.render.filter((item) => item.cost !== null);
    const shotCount = (items: typeof priced): number =>
      items.reduce((sum, item) => sum + item.group.shot_ids.length, 0);
    return {
      shotCount:
        singleClipsCost.shotCount + shotCount(sceneClipBatch.render),
      requestCount:
        singleClipsCost.requestCount + sceneClipBatch.render.length,
      cost: priced.reduce(
        (sum, item) => sum + (item.cost ?? 0),
        singleClipsCost.cost
      ),
      pricedCount: singleClipsCost.pricedCount + shotCount(priced),
      pricedRequestCount:
        singleClipsCost.pricedRequestCount + priced.length,
      reasons: Array.from(
        new Set([...singleClipsCost.reasons, ...sceneClipBatch.reasons])
      ),
      notes: Array.from(
        new Set([...singleClipsCost.notes, ...sceneClipBatch.notes])
      )
    };
  }, [sceneClipBatch, singleClipsCost]);
  // The stills batch is half the spend: those shots need clips next. Priced
  // with each shot's remembered clip model, so the dialog can show the whole
  // job before the first half of it starts.
  const followUpClipsCost = useRenderBatchCostEstimate(
    boardId,
    dialogStillTargets,
    "clip"
  );

  const downloadZip = useCallback(
    async (flush: boolean) => {
      setDownloading(true);
      try {
        if (flush) {
          const saved = await flushStoryboardSave(boardId);
          if (!saved.ok) {
            setDownloadFallbackError(saved.error);
            return;
          }
        }
        await exportStoryboardZip(boardId, title || "storyboard");
        noteCutExported("storyboard", "media_zip");
      } catch (error) {
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: t("screens4_20.storyboardBoard.downloadFailed", {
            error: error instanceof Error ? error.message : String(error)
          })
        });
      } finally {
        setDownloading(false);
      }
    },
    [boardId, title, t]
  );

  const handleDownloadZip = useCallback(() => {
    if (editing) {
      nextLeaveRequestId.current += 1;
      setLeaveRequest({
        id: nextLeaveRequestId.current,
        reason: "download"
      });
      return;
    }
    void downloadZip(true);
  }, [editing, downloadZip]);

  const handleLeaveRequestComplete = useCallback(
    (result: "saved" | "discarded" | "cancelled") => {
      const request = leaveRequest;
      setLeaveRequest(null);
      if (!request || result === "cancelled") {
        return;
      }
      if (request.reason === "switch" && request.shotId) {
        selectSingleShot(request.shotId);
        setEditing({
          shotId: request.shotId,
          focus: request.focus ?? "fields"
        });
        return;
      }
      if (request.reason === "download") {
        void downloadZip(true);
      }
    },
    [leaveRequest, selectSingleShot, downloadZip]
  );

  const undoRedo = (
    <UndoRedoButtons
      canUndo={canUndo}
      canRedo={canRedo}
      onUndo={onUndo}
      onRedo={onRedo}
      undoTooltip={t("screens4_20.storyboardBoard.undoTooltip")}
      redoTooltip={t("screens4_20.storyboardBoard.redoTooltip")}
    />
  );
  const downloadingStatus = downloading && (
    <FlexRow align="center" gap={SPACING.xs} role="status">
      <LoadingSpinner inline size={16} />
      <Caption color="secondary">{t("screens4_20.storyboardBoard.preparingZip")}</Caption>
    </FlexRow>
  );
  const actionsMenu = (
    <BoardActionsMenu
      onChangeStyle={openStyle}
      onDownloadZip={handleDownloadZip}
      downloading={downloading}
      hasShots={hasShots}
      workflowMedia={boardWorkflowMedia}
    />
  );
  const stopGenerationButton = isBoardGenerating && !readOnly && (
    <EditorButton
      variant="outlined"
      color="error"
      startIcon={<StopOutlinedIcon />}
      onClick={handleStopAllGeneration}
      data-testid="stop-board-generation"
    >
      {t("screens4_20.storyboardBoard.stopGeneration", {
        defaultValue: "Stop generation"
      })}
    </EditorButton>
  );
  const renderStillsButton = (
    <RenderBatchButton
      kind="stills"
      label={t("screens4_20.storyboardBoard.renderStills")}
      estimate={stillsCost}
      disabled={pendingStills.length === 0 || !!directing}
      highlighted={stillStepActive}
      onClick={openStillRenderDialog}
      fullWidth={compactToolbar}
    />
  );
  const renderClipsButton = (
    <RenderBatchButton
      kind="clips"
      label={t("screens4_20.storyboardBoard.renderClips")}
      estimate={clipsCost}
      disabled={pendingClips.length === 0 || !!directing}
      highlighted={clipStepActive}
      onClick={openClipRenderDialog}
      fullWidth={compactToolbar}
    />
  );
  const timelineDisabledTooltip = !hasRenderedShot
    ? hasUnselectedClip
      ? t("screens4_20.storyboardBoard.setCurrentClipForTimeline")
      : t("screens4_20.storyboardBoard.renderMediaForTimeline")
    : undefined;
  const handoffButtons = (
    <>
      <ScriptLinkControl boardId={boardId} disabled={directing} />
      <Tooltip title={timelineDisabledTooltip ?? ""} disabled={!timelineDisabledTooltip}>
        <span>
          <EditorButton
            variant={timelineId ? "outlined" : "contained"}
            color="primary"
            onClick={handleAssembleClick}
            disabled={!onAssemble || assembling || !hasRenderedShot}
          >
            {assembling
              ? t("screens4_20.storyboardBoard.assembling")
              : timelineId
                ? t("screens4_20.storyboardBoard.rebuildLinkedTimeline")
                : t("screens4_20.storyboardBoard.createTimeline")}
          </EditorButton>
        </span>
      </Tooltip>
      {timelineId && (
        <EditorButton
          variant="outlined"
          startIcon={<MovieOutlinedIcon />}
          onClick={handleOpenTimeline}
        >
          {t("screens4_20.storyboardBoard.openTimeline")}
        </EditorButton>
      )}
    </>
  );

  // The document bar's half of the header. When stills or clips remain to
  // render, the primary button is the render split button. Once nothing is
  // left to render, the primary CTA promotes to the next step: Create timeline
  // or Open timeline.
  const hasPendingRender = pendingStills.length > 0 || pendingClips.length > 0;
  const renderStep =
    hasIncompleteStills && pendingStills.length > 0 ? "stills" : "clips";
  const closeRenderMenu = () => setRenderMenuOpen(false);
  const renderSplit = (
    <FlexRow align="center" gap={SPACING.micro}>
      <RenderBatchButton
        kind={renderStep}
        label={
          renderStep === "stills"
            ? t("screens4_20.storyboardBoard.renderStills")
            : t("screens4_20.storyboardBoard.renderClips")
        }
        estimate={renderStep === "stills" ? stillsCost : clipsCost}
        disabled={
          (renderStep === "stills"
            ? pendingStills.length === 0
            : pendingClips.length === 0) || !!directing
        }
        highlighted
        onClick={
          renderStep === "stills"
            ? openStillRenderDialog
            : openClipRenderDialog
        }
      />
      <ToolbarIconButton
        ref={setRenderCaret}
        icon={<ArrowDropDownIcon />}
        tooltip={t("screens4_20.storyboardBoard.renderOptions")}
        ariaLabel={t("screens4_20.storyboardBoard.renderOptions")}
        aria-haspopup="menu"
        aria-expanded={renderMenuOpen}
        disabled={!!directing}
        onClick={() => setRenderMenuOpen(true)}
      />
      <EditorMenu
        anchorEl={renderCaret}
        open={renderMenuOpen}
        onClose={closeRenderMenu}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <MenuItemPrimitive
          label={t("screens4_20.storyboardBoard.renderStills")}
          disabled={pendingStills.length === 0}
          onClick={() => {
            closeRenderMenu();
            openStillRenderDialog();
          }}
        />
        <MenuItemPrimitive
          label={t("screens4_20.storyboardBoard.renderClips")}
          disabled={pendingClips.length === 0}
          onClick={() => {
            closeRenderMenu();
            openClipRenderDialog();
          }}
        />
      </EditorMenu>
    </FlexRow>
  );
  const primaryBarAction = hasPendingRender ? (
    <>
      {renderSplit}
      {timelineId && (
        <EditorButton
          variant="outlined"
          startIcon={<MovieOutlinedIcon />}
          onClick={handleOpenTimeline}
        >
          {t("screens4_20.storyboardBoard.openTimeline")}
        </EditorButton>
      )}
    </>
  ) : timelineId ? (
    <EditorButton
      variant="contained"
      color="primary"
      startIcon={<MovieOutlinedIcon />}
      onClick={handleOpenTimeline}
    >
      {t("screens4_20.storyboardBoard.openTimeline")}
    </EditorButton>
  ) : hasShots ? (
    <Tooltip
      title={timelineDisabledTooltip ?? ""}
      disabled={!timelineDisabledTooltip}
    >
      <span>
        <EditorButton
          variant="contained"
          color="primary"
          onClick={handleAssembleClick}
          disabled={!onAssemble || assembling || !hasRenderedShot}
        >
          {assembling
            ? t("screens4_20.storyboardBoard.assembling")
            : t("screens4_20.storyboardBoard.createTimeline")}
        </EditorButton>
      </span>
    </Tooltip>
  ) : null;
  const barMenu = (
    <BoardActionsMenu
      onChangeStyle={openStyle}
      onDownloadZip={handleDownloadZip}
      downloading={downloading}
      hasShots={hasShots}
      workflowMedia={boardWorkflowMedia}
      leadingItems={(close) => [
        ...(hasShots
          ? [
              <MenuItemPrimitive
                key="slideshow"
                label={t("screens4_20.storyboardBoard.slideshow")}
                icon={<SlideshowIcon fontSize="small" />}
                onClick={() => {
                  close();
                  openSlideshow();
                }}
              />
            ]
          : []),
        <MenuItemPrimitive
          key="one-take"
          label={t("screens4_20.storyboardBoard.oneTake")}
          icon={<MovieOutlinedIcon fontSize="small" />}
          selected={oneTakeOpen}
          onClick={() => {
            close();
            toggleOneTake();
          }}
        />,
        <MenuItemPrimitive
          key="script-link"
          label={scriptLink.label}
          secondary={scriptLink.tooltip}
          icon={<DescriptionOutlinedIcon fontSize="small" />}
          disabled={scriptLink.disabled}
          onClick={() => {
            close();
            scriptLink.onClick();
          }}
        />,
        <MenuItemPrimitive
          key="timeline"
          label={
            assembling
              ? t("screens4_20.storyboardBoard.assembling")
              : timelineId
                ? t("screens4_20.storyboardBoard.rebuildLinkedTimeline")
                : t("screens4_20.storyboardBoard.createTimeline")
          }
          secondary={timelineDisabledTooltip}
          icon={<ViewTimelineOutlinedIcon fontSize="small" />}
          disabled={!onAssemble || assembling || !hasRenderedShot}
          onClick={() => {
            close();
            handleAssembleClick();
          }}
        />
      ]}
    />
  );
  const handleModeChange = useCallback(
    (next: "beats" | "board" | "preview" | "text") => {
      setEditing(null);
      setView(next);
    },
    []
  );
  const handleModeBarClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!editing) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest("button[value='board']")
      ) {
        setEditing(null);
        setView("board");
      }
    },
    [editing]
  );
  const statusSlot = !readOnly && (
    <SaveStatus state={BAR_SAVE_STATUS[saveStatus] ?? "saved"} />
  );
  const briefAndStyleLabel = t("screens4_20.storyboardBoard.briefAndStyle", {
    defaultValue: "Brief & style"
  });
  // A phone keeps its row of icons under the bar, so the bar only reports
  // the save state there.
  const barSlots: DocumentBarSlots = compactToolbar
    ? { status: statusSlot }
    : readOnly
      ? {
          view: (
            <>
              {view === "board" && hasAnyClip && <BoardMediaToggle />}
              {view === "board" &&
                shots.length > 0 &&
                shots.length < SEARCH_AUTO_EXPAND_THRESHOLD && (
                  <ToolbarIconButton
                    icon={<SearchOutlinedIcon />}
                    tooltip={t("screens4_20.storyboardBoard.searchShotsPlaceholder")}
                    ariaLabel={t("screens4_20.storyboardBoard.searchShotsLabel")}
                    active={showFullSearch}
                    aria-expanded={showFullSearch}
                    onClick={toggleSearch}
                  />
                )}
            </>
          ),
          actions: hasShots && (
            <EditorButton
              variant="outlined"
              startIcon={<SlideshowIcon />}
              onClick={openSlideshow}
            >
              {t("screens4_20.storyboardBoard.slideshow")}
            </EditorButton>
          )
        }
      : {
          status: statusSlot,
          history: undoRedo,
          mode: (
            <Box onClick={handleModeBarClick}>
              <ModeSwitch<"beats" | "board" | "preview" | "text">
                ariaLabel={t("i18n-next103.documentBar.mode")}
                options={[
                  {
                    value: "beats",
                    label: t("storyboardBeatSheet.mode", {
                      defaultValue: "Beat sheet"
                    }),
                    icon: <ViewAgendaOutlinedIcon />
                  },
                  {
                    value: "board",
                    label: t("i18n-next51.storyboard.board"),
                    icon: <ViewModuleOutlinedIcon />
                  },
                  {
                    value: "preview",
                    label: t("simple_entry.storyboard.cut"),
                    icon: <PlayCircleOutlineIcon />
                  },
                  {
                    value: "text",
                    label: t("storyboardText.mode"),
                    icon: <NotesOutlinedIcon />
                  }
                ]}
                value={view}
                onChange={handleModeChange}
              />
            </Box>
          ),
          view: (
            <>
              {view === "board" && !editing && hasAnyClip && <BoardMediaToggle />}
              {view === "board" &&
                !editing &&
                shots.length > 0 &&
                shots.length < SEARCH_AUTO_EXPAND_THRESHOLD && (
                  <ToolbarIconButton
                    icon={<SearchOutlinedIcon />}
                    tooltip={t("screens4_20.storyboardBoard.searchShotsPlaceholder")}
                    ariaLabel={t("screens4_20.storyboardBoard.searchShotsLabel")}
                    active={showFullSearch}
                    aria-expanded={showFullSearch}
                    onClick={toggleSearch}
                  />
                )}
              <EditorButton
                variant={settingsVisible ? "contained" : "text"}
                color={settingsVisible ? "primary" : "inherit"}
                startIcon={<TuneIcon />}
                onClick={toggleSettings}
                aria-expanded={settingsVisible}
                aria-controls={settingsPanelId}
                sx={
                  settingsVisible
                    ? undefined
                    : {
                        color: "text.secondary",
                        "&:hover": { color: "text.primary" }
                      }
                }
              >
                {briefAndStyleLabel}
              </EditorButton>
              {onToggleAssistant && (
                <AssistantToggle
                  open={assistantOpen}
                  onToggle={onToggleAssistant}
                />
              )}
            </>
          ),
          actions: (
            <>
              {stopGenerationButton}
              {primaryBarAction}
              {barMenu}
            </>
          )
        };
  // In the bar's Beat Sheet, Preview and Text modes that surface takes the grid's place.
  const beatsMode = barMode && view === "beats";
  const textMode = barMode && view === "text";
  const cutTimelineMode = barMode && previewOpen && !readOnly;
  const previewMode = (barMode && previewOpen) || textMode || beatsMode;
  const boardChips = (
    <>
      <BoardGenreChip boardId={boardId} genre={genre} readOnly={readOnly} />
      <BoardLineageChip boardId={boardId} />
    </>
  );

  return (
    <Box sx={{ position: "relative", height: "100%", minHeight: 0 }}>
      {documentBar?.(barSlots)}
      <ScrollArea
        fullHeight
        thin
        className="storyboard-board"
        data-focus-id="storyboard-board"
        inert={editing ? true : undefined}
      >
        <FlexColumn
          gap={cutTimelineMode ? 0 : SPACING.lg}
          sx={
            cutTimelineMode
              ? {
                  height: "100%",
                  minHeight: 0,
                  p: 0
                }
              : {
                  p: SPACING.xl,
                  "@media (max-width: 600px)": {
                    p: SPACING.md,
                    gap: SPACING.md
                  }
                }
          }
        >
          {/* The header reads top to bottom as the board, then the work on
              it: the title row carries the tools that act on the whole
              board, and the row under it watches and renders the shots.
              Tools that act on the grid sit in the shot toolbar above it. */}
          {!barMode && (
          <FlexRow align="center" gap={SPACING.lg} wrap>
            <Text size="big">{title || t("screens4_20.storyboardBoard.untitledFilm")}</Text>
            <BoardGenreChip
              boardId={boardId}
              genre={genre}
              readOnly={readOnly}
            />
            <BoardLineageChip boardId={boardId} />
            {!compactToolbar && !readOnly && (
              <>
                <Box sx={{ flex: 1 }} />
                <FlexRow align="center" gap={SPACING.md} wrap>
                  {undoRedo}
                  <EditorButton
                    variant={settingsVisible ? "contained" : "text"}
                    color={settingsVisible ? "primary" : "inherit"}
                    startIcon={<TuneIcon />}
                    onClick={toggleSettings}
                    aria-expanded={settingsVisible}
                    aria-controls={settingsPanelId}
                    sx={
                      settingsVisible
                        ? undefined
                        : {
                            color: "text.secondary",
                            "&:hover": { color: "text.primary" }
                          }
                    }
                  >
                    {briefAndStyleLabel}
                  </EditorButton>
                  {onToggleAssistant && (
                    <EditorButton
                      variant={assistantOpen ? "contained" : "outlined"}
                      startIcon={<AutoAwesomeIcon />}
                      onClick={onToggleAssistant}
                      aria-pressed={assistantOpen}
                    >
                      {t("screens4_20.storyboardBoard.assistant")}
                    </EditorButton>
                  )}
                  {downloadingStatus}
                  {actionsMenu}
                </FlexRow>
              </>
            )}
          </FlexRow>
          )}

          {!compactToolbar && !barMode && (hasShots || !readOnly) && (
            <FlexRow align="center" gap={SPACING.md} wrap>
              {!readOnly && (
                <EditorButton
                  variant="outlined"
                  startIcon={<PlayCircleOutlineIcon />}
                  onClick={togglePreview}
                  disabled={!hasPlayableShot}
                >
                  {previewOpen ? t("screens4_20.storyboardBoard.hidePreview") : t("screens4_20.storyboardBoard.preview")}
                </EditorButton>
              )}
              {hasShots && (
                <EditorButton
                  variant="outlined"
                  startIcon={<SlideshowIcon />}
                  onClick={openSlideshow}
                >
                  {t("screens4_20.storyboardBoard.slideshow")}
                </EditorButton>
              )}
              {!readOnly && (
                <>
                  {handoffButtons}
                  <Box sx={{ flex: 1 }} />
                  <EditorButton
                    variant={oneTakeOpen ? "contained" : "outlined"}
                    startIcon={<MovieOutlinedIcon />}
                    onClick={toggleOneTake}
                    aria-expanded={oneTakeOpen}
                    aria-controls={oneTakePanelId}
                  >
                    {t("screens4_20.storyboardBoard.oneTake")}
                  </EditorButton>
                  {stopGenerationButton}
                  {renderStillsButton}
                  {renderClipsButton}
                </>
              )}
            </FlexRow>
          )}

          {/* A phone has no room for a row of labelled buttons: the board's
              tools become one row of icons, and the two render buttons, which
              spend money, keep their labels and share the row under it. The
              card size slider is left out, since one column fills the width
              at any size. */}
          {compactToolbar && (hasShots || !readOnly) && (
            <FlexColumn gap={SPACING.sm}>
              <FlexRow align="center" gap={SPACING.xs} wrap>
                {!readOnly && undoRedo}
                {!readOnly && (
                  <ToolbarIconButton
                    icon={<AddIcon />}
                    tooltip={t("screens4_20.storyboardBoard.addShot")}
                    onClick={handleAddShot}
                    disabled={directing}
                  />
                )}
                {hasShots && (
                  <ToolbarIconButton
                    icon={<SlideshowIcon />}
                    tooltip={t("screens4_20.storyboardBoard.slideshow")}
                    onClick={openSlideshow}
                  />
                )}
                {!readOnly && (
                  <ToolbarIconButton
                    icon={<PlayCircleOutlineIcon />}
                    tooltip={previewOpen ? t("screens4_20.storyboardBoard.hidePreview") : t("screens4_20.storyboardBoard.preview")}
                    onClick={togglePreview}
                    disabled={!hasPlayableShot}
                    active={previewOpen}
                    aria-pressed={previewOpen}
                  />
                )}
                {!readOnly && (
                  <ToolbarIconButton
                    icon={<TuneIcon />}
                    tooltip={briefAndStyleLabel}
                    onClick={toggleSettings}
                    active={settingsVisible}
                    aria-expanded={settingsVisible}
                    aria-controls={settingsPanelId}
                  />
                )}
                {!readOnly && (
                  <ToolbarIconButton
                    icon={<MovieOutlinedIcon />}
                    tooltip={t("screens4_20.storyboardBoard.oneTake")}
                    onClick={toggleOneTake}
                    active={oneTakeOpen}
                    aria-expanded={oneTakeOpen}
                    aria-controls={oneTakePanelId}
                  />
                )}
                {!readOnly && actionsMenu}
                {!readOnly && downloadingStatus}
              </FlexRow>
              {!readOnly && (
                <FlexRow gap={SPACING.sm}>
                  {stopGenerationButton}
                  {renderStillsButton}
                  {renderClipsButton}
                </FlexRow>
              )}
            </FlexColumn>
          )}

          {/* The board's own state, under the toolbar and above the settings
              form: what is stale and what failed. Both render null when they
              have nothing to say, so neither reserves space (PRD § 7.4). */}
          {!readOnly && (
            <FlexColumn
              gap={SPACING.sm}
              sx={{ "&:empty": { display: "none" } }}
            >
              <BoardStaleBanner boardId={boardId} disabled={!!directing} />
              <BoardRetryFailed boardId={boardId} disabled={!!directing} />
              {barMode && !compactToolbar && (
                <ScriptLinkNotices notices={scriptLink.notices} />
              )}
            </FlexColumn>
          )}

          {!readOnly && (
            <Collapse in={settingsVisible} timeout="auto" unmountOnExit>
              <Panel
                id={settingsPanelId}
                padding={SPACING.xl}
                sx={{ width: "100%" }}
              >
                <FlexColumn gap={SPACING.xl}>
                  <SectionHeader
                    title={briefAndStyleLabel}
                    size="medium"
                    action={
                      <CloseButton
                        tooltip={t(
                          "screens4_20.storyboardBoard.closeBriefAndStyle",
                          { defaultValue: "Close brief & style" }
                        )}
                        onClick={closeSettings}
                      />
                    }
                  />
                  {barMode && (
                    <FlexRow align="center" gap={SPACING.md} wrap>
                      {boardChips}
                    </FlexRow>
                  )}
                  <FormGrid stackBelow={FORM_STACK_BELOW}>
                    <FormSection label={t("screens4_20.storyboardBoard.screenplay")}>
                      {!barMode && (
                        <TextInput
                          label={t("screens4_20.storyboardBoard.titleLabel")}
                          value={title}
                          placeholder={t("screens4_20.storyboardBoard.untitledFilm")}
                          onChange={(e) => setTitle(boardId, e.target.value)}
                        />
                      )}
                      <TextArea
                        label={t("screens4_20.storyboardBoard.briefLabel")}
                        value={brief}
                        placeholder={t("screens4_20.storyboardBoard.briefPlaceholder")}
                        onChange={(value) => setBrief(boardId, value)}
                        minRows={3}
                      />
                      <TextInput
                        label={t("screens4_20.storyboardBoard.styleLabel")}
                        value={style}
                        placeholder={t("screens4_20.storyboardBoard.stylePlaceholder")}
                        onChange={(e) => setStyle(boardId, e.target.value)}
                      />
                      <FormField label={t("screens4_20.storyboardBoard.entitiesLabel")}>
                        <StoryboardEntitiesField
                          boardId={boardId}
                          entityIds={entityIds}
                          readOnly={readOnly}
                        />
                      </FormField>
                    </FormSection>

                    <FormSection label={t("screens4_20.storyboardBoard.direction")} sx={settingsRailSx}>
                      {/* The Studio shell pins the director model — a beginner
                          picks what the film looks like, not which LLM writes it. */}
                      {!inStudio && (
                        <FormField label={t("screens4_20.storyboardBoard.screenplayModel")} sx={modelFieldSx}>
                          <LanguageModelSelect
                            value={directorModel?.id ?? ""}
                            onChange={(value) =>
                              setDirectorModel(boardId, value)
                            }
                          />
                        </FormField>
                      )}
                      <SelectField
                        label={t("screens4_20.storyboardBoard.aspectRatio")}
                        value={aspectRatio}
                        onChange={(value) => setAspectRatio(boardId, value)}
                        options={ASPECT_OPTIONS}
                      />
                      <SelectField
                        label={t("screens4_20.storyboardBoard.shotsLabel")}
                        value={shotCount}
                        onChange={(value) => setShotCount(Number(value))}
                        options={SHOT_COUNT_OPTIONS.map((count) => ({
                          value: count,
                          label: t("screens4_20.storyboardBoard.shotCountOption", { count })
                        }))}
                      />
                    </FormSection>
                  </FormGrid>

                  <Divider />

                  <FlexRow
                    gap={SPACING.md}
                    align="center"
                    justify="space-between"
                    wrap
                  >
                    <Caption
                      color={
                        directError || assembleError ? "error" : "secondary"
                      }
                    >
                      {directError ??
                        assembleError ??
                        (hasShots
                          ? t("screens4_20.storyboardBoard.redirectDescription")
                          : t("screens4_20.storyboardBoard.directDescription"))}
                    </Caption>
                    <EditorButton
                      variant="contained"
                      color="primary"
                      onClick={handleDirect}
                      disabled={!onDirect || directing}
                    >
                      {directing
                        ? t("screens4_20.storyboardBoard.directing")
                        : hasShots
                          ? t("screens4_20.storyboardBoard.redirect")
                          : t("screens4_20.storyboardBoard.direct")}
                    </EditorButton>
                  </FlexRow>
                </FlexColumn>
              </Panel>
            </Collapse>
          )}

          {!readOnly && (
            <Collapse in={oneTakeOpen} timeout="auto" unmountOnExit>
              <OneTakePanel
                boardId={boardId}
                id={oneTakePanelId}
                onClose={closeOneTake}
              />
            </Collapse>
          )}

          <Dialog
            open={renderDialog?.kind === "stills"}
            onClose={() => setRenderDialog(null)}
            title={
              renderDialog?.shotIds
                ? t("screens4_20.storyboardBoard.renderSelectedStillsTitle", {
                    count: dialogStillTargets.length,
                    defaultValue:
                      dialogStillTargets.length === 1
                        ? "Render {{count}} selected still"
                        : "Render {{count}} selected stills"
                  })
                : t("screens4_20.storyboardBoard.renderStills")
            }
            onConfirm={handleGenerateAllStills}
            confirmText={`${t("screens4_20.storyboardBoard.renderStills")}${
              stillsCost.pricedRequestCount > 0 && stillsCost.cost > 0
                ? ` · ~${formatCost(stillsCost.cost)}`
                : ""
            }`}
            confirmDisabled={!stillSelection || dialogStillTargets.length === 0}
          >
            <FlexColumn gap={SPACING.md}>
              <Caption color="secondary">
                {t("screens4_20.storyboardBoard.stillBatchModelHelp")}
              </Caption>
              <FormField label={t("screens4_20.storyboardBoard.stillModel")} sx={modelFieldSx}>
                <ImageModelSelect
                  value={stillSelection?.id ?? ""}
                  provider={stillSelection?.provider}
                  task={STILL_MODEL_TASKS}
                  onChange={setStillSelection}
                />
                {entityIds.length > 0 && (
                  <EntityStillModelWarning
                    modelId={stillSelection?.id}
                    provider={stillSelection?.provider}
                  />
                )}
              </FormField>
              <RenderCostSummary estimate={stillsCost} />
              {followUpClipsCost.pricedRequestCount > 0 &&
                followUpClipsCost.cost > 0 && (
                  <Caption color="secondary">
                    {t("screens4_20.storyboardBoard.followUpClipCost", {
                      clipCost: formatCost(followUpClipsCost.cost),
                      totalCost: formatCost(stillsCost.cost + followUpClipsCost.cost)
                    })}
                  </Caption>
                )}
            </FlexColumn>
          </Dialog>

          <Dialog
            open={renderDialog?.kind === "clips"}
            onClose={() => setRenderDialog(null)}
            title={
              renderDialog?.shotIds
                ? t("screens4_20.storyboardBoard.renderSelectedClipsTitle", {
                    count: dialogClipTargets.length,
                    defaultValue:
                      dialogClipTargets.length === 1
                        ? "Render {{count}} selected clip"
                        : "Render {{count}} selected clips"
                  })
                : t("screens4_20.storyboardBoard.renderClips")
            }
            onConfirm={handleGenerateAllClips}
            confirmText={`${t("screens4_20.storyboardBoard.renderClips")}${
              clipsCost.pricedRequestCount > 0 && clipsCost.cost > 0
                ? ` · ~${formatCost(clipsCost.cost)}`
                : ""
            }`}
            confirmDisabled={
              !hasClipWork ||
              clipModelTasks.some((task) => !clipSelections[task])
            }
          >
            <FlexColumn gap={SPACING.md}>
              <Caption color="secondary">
                {t("screens4_20.storyboardBoard.clipBatchModelHelp")}
              </Caption>
              {(sceneClipBatch.render.length > 0 ||
                singleClipTargets.length > 0) && (
                <Text size="small" data-testid="clip-batch-summary">
                  {[
                    sceneClipBatch.render.length > 0 &&
                      t("sceneClipBracket.batchSceneClips", {
                        count: sceneClipBatch.render.length
                      }),
                    singleClipTargets.length > 0 &&
                      t("sceneClipBracket.batchSingleShots", {
                        count: singleClipTargets.length
                      })
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              )}
              {sceneClipBatch.blocked.length > 0 && (
                <AlertBanner
                  severity="warning"
                  data-testid="clip-batch-blocked"
                >
                  {sceneClipBatch.blocked.map(({ group, blockers }) => (
                    <Caption key={group.id} component="div">
                      {t("sceneClipBracket.batchBlocked", {
                        shots: group.shot_ids
                          .map((id) => captions.card.get(id))
                          .join(", "),
                        reason: blockers
                          .map((blocker) =>
                            sceneClipBlockerText(blocker, t, i18n.language)
                          )
                          .join(" ")
                      })}
                    </Caption>
                  ))}
                </AlertBanner>
              )}
              {(sceneClipBatch.render.length > 0 ||
                sceneClipBatch.blocked.length > 0) && (
                <FormField
                  label={t("sceneClipBracket.sceneModel")}
                  sx={modelFieldSx}
                >
                  <VideoModelSelect
                    value={sceneModelSelection?.id ?? ""}
                    provider={sceneModelSelection?.provider}
                    task="reference_to_video"
                    onChange={setSceneModelSelection}
                  />
                </FormField>
              )}
              {clipModelTasks.map((task) => (
                <FormField
                  key={task}
                  label={CLIP_TASK_LABELS[task]}
                  sx={modelFieldSx}
                >
                  <VideoModelSelect
                    value={clipSelections[task]?.id ?? ""}
                    provider={clipSelections[task]?.provider}
                    task={task}
                    onChange={(value) =>
                      setClipSelections((current) => ({
                        ...current,
                        [task]: value
                      }))
                    }
                  />
                </FormField>
              ))}
              <RenderCostSummary estimate={clipsCost} />
            </FlexColumn>
          </Dialog>

          <Dialog
            open={confirmRedirect}
            onClose={() => setConfirmRedirect(false)}
            title={t("screens4_20.storyboardBoard.redirectConfirmTitle")}
            onConfirm={handleConfirmRedirect}
            confirmText={t("screens4_20.storyboardBoard.redirect")}
            destructive
          >
            <FlexColumn gap={SPACING.xs}>
              <Text>
                {t("screens4_20.storyboardBoard.redirectConfirmBody", { count: shots.length })}
              </Text>
              <Caption color="secondary">
                {t("screens4_20.storyboardBoard.redirectConfirmNote")}
              </Caption>
            </FlexColumn>
          </Dialog>

          <Dialog
            open={assembleConfirmOpen}
            onClose={() => setAssembleConfirmOpen(false)}
            title={t("screens4_20.storyboardBoard.rebuildTimelineConfirmTitle")}
            onConfirm={handleConfirmAssemble}
            confirmText={t("screens4_20.storyboardBoard.rebuildTimeline")}
            destructive
          >
            <FlexColumn gap={SPACING.xs}>
              <Text>
                {replacedClipCount === null
                  ? t("screens4_20.storyboardBoard.replaceAllOwnedClips")
                  : t("screens4_20.storyboardBoard.replaceOwnedClips", { count: replacedClipCount })}
              </Text>
              <Caption color="secondary">
                {t("screens4_20.storyboardBoard.externalTimelinePreserved")}
                {skippedAssemblyCount > 0
                  ? ` ${t("screens4_20.storyboardBoard.skippedShots", { count: skippedAssemblyCount })}`
                  : ""}
              </Caption>
            </FlexColumn>
          </Dialog>

          <Dialog
            open={confirmBulkDelete}
            onClose={() => setConfirmBulkDelete(false)}
            title={t("screens4_20.storyboardBoard.deleteSelectedTitle", {
              count: selectedShotIds.length,
              defaultValue: "Delete {{count}} shots"
            })}
            onConfirm={handleConfirmBulkDelete}
            confirmText={t("screens4_15.storyboard.shotCard.delete")}
            destructive
          >
            <Text>
              {t("screens4_20.storyboardBoard.deleteSelectedDescription", {
                count: selectedShotIds.length,
                defaultValue:
                  "Remove the {{count}} selected shots from this storyboard? You can undo this."
              })}
            </Text>
          </Dialog>

          <Dialog
            open={downloadFallbackError !== null}
            onClose={() => setDownloadFallbackError(null)}
            title={t("screens4_20.storyboardBoard.latestChangesNotSaved")}
            onConfirm={() => {
              setDownloadFallbackError(null);
              void downloadZip(false);
            }}
            confirmText={t("screens4_20.storyboardBoard.downloadLastSaved")}
          >
            <FlexColumn gap={SPACING.md}>
              <Text>
                {t("screens4_20.storyboardBoard.downloadOlderVersionNotice")}
              </Text>
              <ErrorBanner
                report={{
                  source: "operation-failure",
                  summary: "Storyboard download fallback error",
                  errorText: downloadFallbackError ?? undefined
                }}
              >
                {downloadFallbackError}
              </ErrorBanner>
            </FlexColumn>
          </Dialog>

          {previewOpen && (
            <Box
              sx={
                cutTimelineMode
                  ? {
                      flex: 1,
                      minHeight: 0,
                      display: "flex",
                      flexDirection: "column",
                      overflow: "hidden"
                    }
                  : undefined
              }
            >
              <React.Suspense
                fallback={
                  <LoadingSpinner
                    size="small"
                    text={t("screens4_20.storyboardBoard.loadingPreview")}
                  />
                }
              >
                <LazyStoryboardPreview
                  boardId={boardId}
                  interactive={cutTimelineMode}
                  onOpenTimelineTab={
                    cutTimelineMode ? handleOpenTimeline : undefined
                  }
                />
              </React.Suspense>
            </Box>
          )}

          {beatsMode && (
            <React.Suspense
              fallback={
                <LoadingSpinner
                  size="small"
                  text={t("storyboardBeatSheet.loading", {
                    defaultValue: "Loading the beat sheet"
                  })}
                />
              }
            >
              <LazyStoryboardBeatSheetView
                boardId={boardId}
                readOnly={readOnly}
                onOpenBoard={openBoardView}
              />
            </React.Suspense>
          )}

          {textMode && (
            <React.Suspense fallback={<LoadingSpinner size="small" text={t("storyboardText.loading")} />}>
              <LazyStoryboardTextView boardId={boardId} readOnly={readOnly} />
            </React.Suspense>
          )}

          {/* On boards with fewer than 12 shots, there is no second toolbar row
              until search is expanded (or a non-bar/phone fallback needs it). */}
          {!previewMode &&
            !directing &&
            (showFullSearch ||
              Boolean(downloadingStatus && barMode) ||
              (!barMode && shots.length > 0) ||
              (compactToolbar && hasAnyClip)) && (
              <FlexRow align="center" gap={SPACING.md} wrap>
                {shots.length > 0 && showFullSearch && (
                  <>
                    <SearchInput
                      ref={searchRef}
                      value={shotQuery}
                      onChange={setShotQuery}
                      onSubmit={handleSearchSubmit}
                      placeholder={t("screens4_20.storyboardBoard.searchShotsPlaceholder")}
                      ariaLabel={t("screens4_20.storyboardBoard.searchShotsLabel")}
                      size="small"
                      sx={{ width: "100%", maxWidth: "40ch" }}
                    />
                    {searching && (
                      <Caption color="secondary" role="status">
                        {t("screens4_20.storyboardBoard.shotSearchCount", {
                          visible: visibleShotIds.length,
                          total: shots.length
                        })}
                      </Caption>
                    )}
                    {shots.length < SEARCH_AUTO_EXPAND_THRESHOLD && (
                      <CloseButton
                        tooltip={t("screens4_20.storyboardBoard.closeSearch", {
                          defaultValue: "Close search"
                        })}
                        onClick={toggleSearch}
                      />
                    )}
                  </>
                )}
                {!barMode &&
                  shots.length > 0 &&
                  shots.length < SEARCH_AUTO_EXPAND_THRESHOLD &&
                  !showFullSearch && (
                    <ToolbarIconButton
                      icon={<SearchOutlinedIcon />}
                      tooltip={t("screens4_20.storyboardBoard.searchShotsPlaceholder")}
                      ariaLabel={t("screens4_20.storyboardBoard.searchShotsLabel")}
                      onClick={toggleSearch}
                    />
                  )}
                {barMode && downloadingStatus}
                {(!barMode || compactToolbar) && hasAnyClip && (
                  <>
                    <Box sx={{ flex: 1 }} />
                    <BoardMediaToggle />
                  </>
                )}
              </FlexRow>
            )}

          {!readOnly && compactToolbar && (
            <FlexRow align="flex-start" gap={SPACING.md} wrap>
              {handoffButtons}
            </FlexRow>
          )}
          {!readOnly && assembleError && (
            <ErrorBanner
              report={{
                source: "operation-failure",
                summary: t("screens4_20.storyboardBoard.assembleErrorSummary"),
                errorText: assembleError
              }}
            >
              {assembleError}
            </ErrorBanner>
          )}

          {!previewMode &&
            !readOnly &&
            !directing &&
            selectedShotIds.length > 1 && (
              <Panel
                padding={SPACING.md}
                data-testid="shot-selection-bar"
                role="region"
                aria-label={t("screens4_20.storyboardBoard.selectionActions", {
                  defaultValue: "Selected shots"
                })}
              >
                <FlexRow align="center" gap={SPACING.sm} wrap>
                  <Text size="small">
                    {t("screens4_20.storyboardBoard.selectedShotsCount", {
                      count: selectedShotIds.length,
                      defaultValue: "{{count}} shots selected"
                    })}
                  </Text>
                  <Box sx={{ flex: 1 }} />
                  <EditorButton
                    variant="outlined"
                    startIcon={<ImageOutlinedIcon />}
                    disabled={selectedStillTargets.length === 0}
                    onClick={openSelectedStillRenderDialog}
                  >
                    {t("screens4_20.storyboardBoard.renderSelectedStills", {
                      count: selectedStillTargets.length,
                      defaultValue:
                        selectedStillTargets.length === 1
                          ? "Render {{count}} still"
                          : "Render {{count}} stills"
                    })}
                  </EditorButton>
                  <EditorButton
                    variant="outlined"
                    startIcon={<MovieOutlinedIcon />}
                    disabled={selectedClipTargets.length === 0}
                    onClick={openSelectedClipRenderDialog}
                  >
                    {t("screens4_20.storyboardBoard.renderSelectedClips", {
                      count: selectedClipTargets.length,
                      defaultValue:
                        selectedClipTargets.length === 1
                          ? "Render {{count}} clip"
                          : "Render {{count}} clips"
                    })}
                  </EditorButton>
                  <EditorButton
                    variant="outlined"
                    color="error"
                    startIcon={<DeleteOutlinedIcon />}
                    onClick={() => setConfirmBulkDelete(true)}
                  >
                    {t("screens4_15.storyboard.shotCard.delete")}
                  </EditorButton>
                  <CloseButton
                    tooltip={t("screens4_20.storyboardBoard.clearSelection", {
                      defaultValue: "Clear selection"
                    })}
                    onClick={clearMultiSelection}
                  />
                </FlexRow>
              </Panel>
            )}

          {previewMode ? null : directing ? (
            <FlexColumn gap={SPACING.md}>
              <Caption color="primary">
                {t("screens4_20.storyboardBoard.directorWriting")}
              </Caption>
              <Box sx={shotGridSx}>
                {Array.from({ length: shotCount }).map((_, i) => (
                  <Card key={i} variant="outlined" padding="none">
                    <Skeleton
                      variant="rectangular"
                      animation="wave"
                      sx={{
                        width: "100%",
                        aspectRatio: "16 / 9",
                        height: "auto",
                        borderRadius: BORDER_RADIUS.lg
                      }}
                    />
                  </Card>
                ))}
              </Box>
            </FlexColumn>
          ) : shots.length === 0 ? (
            <EmptyState
              variant="empty"
              title={t("screens4_20.storyboardBoard.noShotsTitle")}
              description={
                readOnly
                  ? t("screens4_20.storyboardBoard.noShotsReadOnly")
                  : t("screens4_20.storyboardBoard.noShotsDescription")
              }
              actionText={
                readOnly
                  ? undefined
                  : t("screens4_20.storyboardBoard.addShot")
              }
              onAction={readOnly ? undefined : handleAddShot}
            />
          ) : (
            <FlexColumn gap={SPACING.lg} sx={{ minWidth: 0 }}>
              {visibleGroups.length === 0 ? (
                <EmptyState
                  variant="empty"
                  title={t("screens4_20.storyboardBoard.noMatchingShotsTitle")}
                  description={t("screens4_20.storyboardBoard.noMatchingShotsDescription")}
                />
              ) : (
                <FlexRow
                  ref={gridRef}
                  role="group"
                  aria-label={t("screens4_20.storyboardBoard.shotsGroupLabel")}
                  onKeyDown={handleGridKeyDown}
                  align="flex-start"
                  wrap
                  gap={SPACING.xl}
                  sx={{ minWidth: 0 }}
                >
                  {visibleGroups.map((group, groupIndex) => {
                    const isLastGroup = groupIndex === visibleGroups.length - 1;
                    return (
                      // A legacy board has one group with no scene record; it gets the
                      // implicit header, and no `Scene` is written to get it.
                      <Box
                        key={group.sceneId ?? "unscened"}
                        role="group"
                        aria-label={t("screens4_20.storyboardBoard.sceneGroupLabel", { number: group.number })}
                        sx={{
                          ...shotGridSx,
                          position: "relative",
                          minWidth: 0,
                          width: "100%"
                        }}
                      >
                        <SceneHeader
                          number={group.number}
                          slugline={group.scene?.slugline || undefined}
                          actions={
                            readOnly || directing ? undefined : (
                              <SceneClipControls
                                sceneId={group.sceneId}
                                sceneShots={group.shots}
                                boardShots={shots}
                                clips={(
                                  sceneClipsByGroup.get(group.sceneId) ??
                                  NO_SCENE_CLIPS
                                ).filter(
                                  // A bracketed clip says its run and status
                                  // under the cards, and opens from its menu.
                                  (clip) =>
                                    searching ||
                                    sceneClipStatus(shots, clip) === "broken"
                                )}
                                onOpen={openSceneClip}
                              />
                            )
                          }
                        />
                        {group.shots.map((shot, index) => {
                          // A filtered or rewriting grid has gaps a bracket
                          // cannot span.
                          const bracketed = !directing && !searching;
                          const cell = bracketed
                            ? brackets.cells.get(shot.id)
                            : undefined;
                          const groupShot = bracketed
                            ? brackets.groupable.get(shot.id)
                            : undefined;
                          const column =
                            gridColumns > 0 ? index % gridColumns : -1;
                          return (
                            <Box
                              key={shot.id}
                              data-bracket-shot-id={shot.id}
                              sx={shotSlotSx}
                            >
                              <ShotCard
                                boardId={boardId}
                                shot={shot}
                                caption={captions.card.get(shot.id)}
                                durationSeconds={durations.get(shot.id)}
                                inSceneClip={cell !== undefined}
                                inRenderedSceneClip={cell?.status === "rendered"}
                                renderContext={renderContext}
                                selected={selectedShotIdSet.has(shot.id)}
                                onSelect={handleSelectShot}
                                onPlay={handlePlayShot}
                                readOnly={readOnly}
                                draggable={
                                  !readOnly && !directing && !searching
                                }
                                dropTarget={shot.id === dropTargetId}
                                onDragStart={handleDragStart}
                                onDragEnter={handleDragEnter}
                                onDragEnd={handleDragEnd}
                                onDrop={handleDrop}
                                onEdit={readOnly ? undefined : handleEditShot}
                              />
                              {cell ? (
                                <SceneClipBracket
                                  {...cell}
                                  overhang={SPACING_PX.xl / 2}
                                  continuedBefore={!cell.first && column === 0}
                                  continuedAfter={
                                    !cell.last && column === gridColumns - 1
                                  }
                                />
                              ) : groupShot ? (
                                <SceneClipGroupHint onGroup={groupShot} />
                              ) : null}
                              {!readOnly && !directing && !searching && (
                                <ShotInsertPoint
                                  afterShotId={shot.id}
                                  label={captions.search.get(shot.id) ?? ""}
                                  onInsert={handleInsertShot}
                                />
                              )}
                            </Box>
                          );
                        })}
                        {brackets.stage &&
                          group.shots.some(
                            (shot) => shot.id === brackets.stage?.currentShotId
                          ) && (
                            <SceneClipStageOverlay
                              key="scene-clip-stage"
                              shotId={brackets.stage.currentShotId}
                            >
                              <SceneClipStage {...brackets.stage} />
                            </SceneClipStageOverlay>
                          )}
                        {isLastGroup && !readOnly && !directing && !searching && (
                          <Box
                            component="button"
                            type="button"
                            data-testid="add-shot-card"
                            onClick={handleAddShot}
                            sx={addShotCardSx}
                          >
                            <AddIcon />
                            <Text size="small" color="inherit">
                              {t("screens4_20.storyboardBoard.addShot")}
                            </Text>
                          </Box>
                        )}
                      </Box>
                    );
                  })}
                </FlexRow>
              )}
            </FlexColumn>
          )}

          {slideshowStart !== undefined && (
            <StoryboardSlideshow
              boardId={boardId}
              startShotId={slideshowStart ?? activeShotId}
              onClose={closeSlideshow}
              onEditShot={readOnly ? undefined : handleEditShotFields}
            />
          )}

          <BoardStyleDialog
            boardId={boardId}
            open={styleOpen}
            onClose={closeStyle}
          />

          {sceneClipDialog && (
            <Suspense fallback={null}>
              <SceneClipDialog
                boardId={boardId}
                sceneShots={sceneClipDialog.sceneShots}
                clip={sceneClipDialog.clip}
                saved={sceneClipDialog.saved}
                onClose={closeSceneClip}
              />
            </Suspense>
          )}

          {openClip && (
            <Suspense fallback={null}>
              <ClipEditor {...openClip} onClose={closeClip} />
            </Suspense>
          )}
        </FlexColumn>
      </ScrollArea>
      {editing && (
        <Box sx={editOverlaySx}>
          <ShotEditPanel
            boardId={boardId}
            shotId={editing.shotId}
            focusDialogue={editing.focus === "dialogue"}
            readOnly={readOnly}
            onClose={closeEditing}
            onShotChange={handleEditingShotChange}
            leaveRequest={leaveRequest}
            onLeaveRequestComplete={handleLeaveRequestComplete}
          />
        </Box>
      )}
    </Box>
  );
};

export const StoryboardBoard = memo(StoryboardBoardInner);
StoryboardBoard.displayName = "StoryboardBoard";

export default StoryboardBoard;
