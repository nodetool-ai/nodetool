/**
 * The contextual UI that follows a selection: a small action bar above it and
 * the prompt composer below it. Actions depend on what is selected. Nothing
 * runs until the person chooses an action that states its output count.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StageSlotContext } from "@nodetool-ai/canvas-stage";
import { useTheme } from "@mui/material/styles";
import AspectRatioIcon from "@mui/icons-material/CropOriginal";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import BlockIcon from "@mui/icons-material/Block";
import BrushIcon from "@mui/icons-material/Brush";
import CompareIcon from "@mui/icons-material/Compare";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DisplaySettingsIcon from "@mui/icons-material/DisplaySettings";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import MergeTypeIcon from "@mui/icons-material/MergeType";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import ShuffleIcon from "@mui/icons-material/Shuffle";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import VideoLibraryIcon from "@mui/icons-material/VideoLibraryOutlined";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { CanvasAgentAlerts, CanvasAgentStatus } from "./CanvasAgentOverlay";
import { CanvasViewPreview } from "./CanvasViewPreview";
import { askAgent } from "./agentView";
import { TAG_HEIGHT } from "./canvasCapture";
import { collectRemarks, resolveShotInfo } from "./canvasRemarks";
import {
  CAPTION_SPACE,
  absoluteRect,
  bestComposerPlace,
  boundsOf,
  composerPlaces,
  type Rect
} from "./layout";
import { canMakeStoryboardFromSelection } from "./beatsToShots";
import {
  compareSelection,
  containingFrame,
  groupSelection,
  makeStoryboardFromSelection,
  setDecision
} from "./commands";
import {
  isVisualGenerationInput,
  runImageGeneration,
  type GenerateImageModel
} from "./generation";
import { openLinkedItemInTab } from "./LinkedNodeView";
import { isThreadBusy } from "./useAgentActivity";
import { isInlineEditableLinked, isVisualLinked } from "./linkedEdits";
import { useMediaUrl } from "./mediaStore";
import { ensureImageAssetId, placeInShot } from "./placeInShot";
import { addClipDraft, storyShotOf, type StoryShot } from "./shotStory";
import { clipOwnerOf } from "./takes";
import { useCanvasBoard } from "./useCanvasBoard";
import { useRevealCards, useShowTakes } from "./useShowTakes";
import { UseInShotDialog } from "./UseInShotDialog";
import useMediaGenerationStore, {
  type AspectRatioOption,
  type ImageResolution
} from "../../stores/MediaGenerationStore";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { openProviderOnboarding } from "../../stores/ProviderOnboardingStore";
import {
  getCanvasStoryboardStore,
  useCanvasStoryboardStore
} from "./creativeCanvasHost";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { getErrorMessage } from "../../utils/errorHandling";
import { clipTakesOf, isModelSelected } from "@nodetool-ai/protocol";
import {
  REFERENCE_ROLES,
  type CanvasItem,
  type ImageItem,
  type LinkedItem,
  type ReferenceRole,
  type StoryboardShotItem,
  type SvgItem
} from "./types";
import { EditorButton } from "../editor_ui";
import {
  BORDER_RADIUS,
  Box,
  Divider,
  FlexColumn,
  FlexRow,
  FloatingToolbar,
  ResponsiveImage,
  SPACING,
  Text,
  ToolbarIconButton,
  Z_INDEX,
  getSpacingPx
} from "../ui_primitives";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { assetLocator } from "../../utils/mediaRef";
import type { ImageModel } from "../../stores/ApiTypes";
import useGlobalChatStore, { useThreadRuntime } from "../../stores/GlobalChatStore";
import useThreadModel from "../../hooks/chat/useThreadModel";
import { useImageModelsByProvider } from "../../hooks/useModelsByProvider";
import { useModelAvailability } from "../../hooks/useModelAvailability";
import { pickSeedModel } from "../../hooks/useSeedDefaultModels";
import { useInStudio } from "../../studio/StudioContext";
import ModelChip, { type ModelPickerHandle } from "../chat/composer/ModelChip";
import OptionChip from "../chat/composer/OptionChip";
import type { MediaOption } from "../chat/composer/MediaOptionMenu";
import { buildImageModelOptions } from "../chat/composer/imageModelOptions";
import { imageModelPatch } from "../chat/composer/modelSelection";

const DEFAULT_ROLES: ReferenceRole[] = ["subject", "style", "lighting", "composition"];

const openStoryboardItemInTab = (item: StoryboardShotItem): void => {
  const board = getCanvasStoryboardStore().getState().boards[item.storyboardId];
  useWorkspaceTabsStore.getState().openTab({
    type: "storyboard",
    ref: item.storyboardId,
    mode: "edit",
    title: board?.title || "Storyboard"
  });
};

const isUsableCanvasItem = (item: CanvasItem | undefined): item is CanvasItem =>
  Boolean(
    item &&
      (item.type === "image" ||
        item.type === "svg" ||
        item.type === "storyboard-shot" ||
        item.type === "linked" ||
        item.type === "text" ||
        item.type === "note")
  );

const usableSelection = (
  itemsById: Readonly<Record<string, CanvasItem>>,
  ids: readonly string[]
): CanvasItem[] => {
  const result: CanvasItem[] = [];
  for (const id of ids) {
    const item = itemsById[id];
    if (isUsableCanvasItem(item)) {
      result.push(item);
    }
  }
  return result;
};

const countUsableSelection = (
  itemsById: Readonly<Record<string, CanvasItem>>,
  ids: readonly string[]
): number => {
  let count = 0;
  for (const id of ids) {
    if (isUsableCanvasItem(itemsById[id])) {
      count += 1;
    }
  }
  return count;
};

const toGenerateModel = (
  model: { id?: string | null; provider?: string | null; name?: string | null } | null | undefined
): GenerateImageModel | null => {
  if (!model?.id || !model.provider) {
    return null;
  }
  const ref: GenerateImageModel = { provider: model.provider, id: model.id };
  if (model.name) {
    ref.name = model.name;
  }
  return ref;
};

const sameSavedModel = (
  listed: { id: string; provider?: string | null },
  saved: { id: string; provider?: string }
): boolean =>
  listed.id === saved.id &&
  (!saved.provider ||
    (listed.provider ?? "").toLowerCase() === saved.provider.toLowerCase());

/**
 * Seeds `MediaGenerationStore` (`image` or `imageEdit`) once from the user's
 * Settings `image_model` default when available for the task, falling back to
 * the first available provider model. Never overwrites a model already chosen.
 */
const useSeedCanvasImageModel = (
  hasVisualInputs: boolean
): { hasCatalogModels: boolean } => {
  const task = hasVisualInputs ? "image_to_image" : "text_to_image";
  const hasModel = useMediaGenerationStore((state) =>
    hasVisualInputs ? state.imageEdit.model !== null : state.image.model !== null
  );
  const imageDefault = useModelPreferencesStore((state) => state.defaults["image_model"]);
  const { models, isLoading } = useImageModelsByProvider({ task });
  const getAvailability = useModelAvailability();

  useEffect(() => {
    if (hasModel || isLoading || models.length === 0) {
      return;
    }
    const mediaState = useMediaGenerationStore.getState();
    const current = hasVisualInputs ? mediaState.imageEdit : mediaState.image;
    if (current.model) {
      return;
    }
    const isAvailable = (candidate: ImageModel): boolean =>
      getAvailability(candidate).available;
    const fromDefault = imageDefault?.id
      ? models.find(
          (candidate) =>
            sameSavedModel(candidate, imageDefault) &&
            (!hasVisualInputs || isAvailable(candidate))
        )
      : undefined;
    const pick = fromDefault ?? pickSeedModel(models, isAvailable);
    if (!pick) {
      return;
    }
    if (hasVisualInputs) {
      mediaState.setImageEditParams(imageModelPatch(pick, mediaState.imageEdit));
    } else {
      mediaState.setImageParams(imageModelPatch(pick, mediaState.image));
    }
  }, [hasModel, isLoading, models, imageDefault, getAvailability, hasVisualInputs]);

  return { hasCatalogModels: models.length > 0 };
};

interface CanvasImageSettings {
  task: "image_to_image" | "text_to_image";
  model: GenerateImageModel | null;
  modelLabel: string;
  aspectRatio: string;
  resolution: ImageResolution;
  aspectOptions: AspectRatioOption[];
  resolutionOptions: MediaOption<ImageResolution>[];
  hasCatalogModels: boolean;
  setModel: (picked: ImageModel) => void;
  setAspectRatio: (aspectRatio: string) => void;
  setResolution: (resolution: ImageResolution) => void;
}

/**
 * Shared image-model state for canvas direct generation, synced with
 * `MediaGenerationStore`.
 */
const useCanvasImageSettings = (hasVisualInputs: boolean): CanvasImageSettings => {
  const task = hasVisualInputs ? "image_to_image" : "text_to_image";
  const { hasCatalogModels } = useSeedCanvasImageModel(hasVisualInputs);

  const params = useMediaGenerationStore((state) =>
    hasVisualInputs ? state.imageEdit : state.image
  );

  const setModel = useCallback(
    (picked: ImageModel) => {
      const mediaState = useMediaGenerationStore.getState();
      if (hasVisualInputs) {
        mediaState.setImageEditParams(imageModelPatch(picked, mediaState.imageEdit));
      } else {
        mediaState.setImageParams(imageModelPatch(picked, mediaState.image));
      }
    },
    [hasVisualInputs]
  );

  const setAspectRatio = useCallback(
    (aspectRatio: string) => {
      const mediaState = useMediaGenerationStore.getState();
      if (hasVisualInputs) {
        mediaState.setImageEditParams({ aspectRatio });
      } else {
        mediaState.setImageParams({ aspectRatio });
      }
    },
    [hasVisualInputs]
  );

  const setResolution = useCallback(
    (resolution: ImageResolution) => {
      const mediaState = useMediaGenerationStore.getState();
      if (hasVisualInputs) {
        mediaState.setImageEditParams({ resolution });
      } else {
        mediaState.setImageParams({ resolution });
      }
    },
    [hasVisualInputs]
  );

  const { aspectOptions, resolutionOptions } = useMemo(
    () => buildImageModelOptions(params.model),
    [params.model]
  );

  return {
    task,
    model: toGenerateModel(params.model),
    modelLabel: params.model?.name || params.model?.id || (hasVisualInputs ? "Edit model" : "Image model"),
    aspectRatio: params.aspectRatio,
    resolution: params.resolution,
    aspectOptions,
    resolutionOptions,
    hasCatalogModels,
    setModel,
    setAspectRatio,
    setResolution
  };
};

/** Mounted only when a selection action needs a default image model seeded. */
const CanvasImageModelSeeder = ({ hasVisualInputs }: { hasVisualInputs: boolean }): null => {
  useSeedCanvasImageModel(hasVisualInputs);
  return null;
};

/* ----------------------------------------------------------- action bar */

interface SelectionBarProps {
  onOpenComposer: (prefill?: { prompt: string; count: number }) => void;
  slot?: StageSlotContext;
}

const ActiveSelectionBar = ({
  selectedIds,
  onOpenComposer,
  onUseInShot,
  slot
}: SelectionBarProps & {
  selectedIds: string[];
  onUseInShot: (image: ImageItem) => void;
}): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const items = useCreativeCanvas((state) => state.items);
  const itemsById = useCreativeCanvas((state) => state.itemsById);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const storeViewport = useCreativeCanvas((state) => state.viewport);
  const frame = useCreativeCanvas((state) => state.frame);
  const hasImageModel = useMediaGenerationStore((state) => state.image.model !== null);
  const hasEditModel = useMediaGenerationStore((state) => state.imageEdit.model !== null);
  const [makingStoryboard, setMakingStoryboard] = useState(false);

  const selected = useMemo(() => {
    const result: CanvasItem[] = [];
    for (const id of selectedIds) {
      const item = itemsById[id];
      if (item) {
        result.push(item);
      }
    }
    return result;
  }, [itemsById, selectedIds]);
  const single = selected.length === 1 ? selected[0] : undefined;
  const canMakeStoryboard = useMemo(
    () =>
      (selected.length > 1 || single?.type === "frame") &&
      canMakeStoryboardFromSelection({ items, relationships }, selectedIds),
    [selected.length, single?.type, items, relationships, selectedIds]
  );
  const storyShot = useMemo(
    () =>
      single?.type === "image"
        ? storyShotOf({ items, relationships }, single.id)
        : null,
    [single, items, relationships]
  );
  // A take carries its own controls.
  const visibleIds = selected
    .filter((item) => item.type !== "ink" && item.type !== "take")
    .map((item) => item.id);
  if (visibleIds.length === 0) {
    return null;
  }

  const visualItems = selected.filter(
    (item): item is ImageItem | StoryboardShotItem =>
      item.type === "image" || item.type === "storyboard-shot"
  );
  const comparableItems = selected.filter(
    (item): item is ImageItem => item.type === "image"
  );
  const deletableIds = selected
    .filter((item) => item.type !== "storyboard-shot")
    .map((item) => item.id);
  const decidable = selected.filter(
    (item): item is ImageItem | LinkedItem | SvgItem =>
      item.type === "image" || item.type === "linked" || item.type === "svg"
  );
  const texts = selected.filter((item) => item.type === "text" || item.type === "note");
  const allVisual = visualItems.length === selected.length;
  const allComparable = comparableItems.length === selected.length;
  const allDecidable = decidable.length === selected.length;
  const picked =
    decidable.length > 0 && decidable.every((item) => item.status === "picked");
  const setAside =
    decidable.length > 0 && decidable.every((item) => item.status === "set_aside");

  const handleMakeStoryboard = (): void => {
    if (makingStoryboard) {
      return;
    }
    setMakingStoryboard(true);
    void makeStoryboardFromSelection(store)
      .catch((err: unknown) => {
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: getErrorMessage(err, "Could not create storyboard")
        });
      })
      .finally(() => {
        setMakingStoryboard(false);
      });
  };

  const vary = (): void => {
    if (!single) {
      return;
    }
    const prompt = "Create a variation keeping the subject consistent";
    const editParams = useMediaGenerationStore.getState().imageEdit;
    const model = toGenerateModel(editParams.model);
    if (isVisualGenerationInput(single) && model) {
      runImageGeneration(store, {
        prompt,
        inputs: [{ itemId: single.id, role: "subject" }],
        count: 3,
        model,
        aspectRatio: editParams.aspectRatio,
        resolution: editParams.resolution
      });
      return;
    }
    onOpenComposer({ prompt, count: 3 });
  };
  const illustrate = (): void => {
    const sourceText = texts[0];
    if (!sourceText || (sourceText.type !== "text" && sourceText.type !== "note")) {
      return;
    }
    const prompt = sourceText.content.trim() || "Illustrate this beat";
    const imageParams = useMediaGenerationStore.getState().image;
    const model = toGenerateModel(imageParams.model);
    if (model) {
      runImageGeneration(store, {
        prompt,
        inputs: [{ itemId: sourceText.id, role: "reference" }],
        count: 3,
        model,
        aspectRatio: imageParams.aspectRatio,
        resolution: imageParams.resolution
      });
      return;
    }
    onOpenComposer({ prompt, count: 3 });
  };

  const canSeedVary =
    !hasEditModel &&
    Boolean(
      single &&
        (single.type === "image" ||
          single.type === "storyboard-shot" ||
          (single.type === "linked" && isVisualLinked(single)))
    );
  const canSeedIllustrate =
    !hasImageModel && Boolean(single && (single.type === "text" || single.type === "note"));

  const camera = slot?.camera ?? storeViewport;
  const viewWidth = slot && slot.size.width > 0 ? slot.size.width : frame.width;
  const selectionBounds = boundsOf(
    visibleIds
      .map((id) => {
        const fromSlot = slot?.absoluteRects.get(id);
        if (fromSlot) {
          return fromSlot;
        }
        const item = itemsById[id];
        return item ? absoluteRect(item, items) : undefined;
      })
      .filter((rect): rect is Rect => rect !== undefined)
  );

  const barLeft = selectionBounds
    ? (selectionBounds.x + selectionBounds.width / 2) * camera.zoom + camera.x
    : viewWidth / 2;
  const barTop = selectionBounds
    ? Math.max(56, selectionBounds.y * camera.zoom + camera.y - (TAG_HEIGHT + 8))
    : 72;

  return (
    <>
      {canSeedVary && <CanvasImageModelSeeder hasVisualInputs />}
      {canSeedIllustrate && <CanvasImageModelSeeder hasVisualInputs={false} />}
      <Box
        data-stage-interactive="drag select wheel keys"
        sx={{
          position: "absolute",
          top: 0,
          left: 0,
          transform: `translate(${Math.round(barLeft)}px, ${Math.round(barTop)}px) translate(-50%, -100%)`,
          pointerEvents: "auto",
          zIndex: Z_INDEX.sticky
        }}
      >
      <FloatingToolbar aria-label="Selection actions">
        <ToolbarIconButton
          icon={<AutoAwesomeIcon />}
          tooltip="Generate image"
          shortcut={["Enter"]}
          variant="primary"
          onClick={() => onOpenComposer()}
        />
        {single?.type === "linked" && (
          <>
            <ToolbarIconButton
              icon={<EditOutlinedIcon />}
              tooltip={isInlineEditableLinked(single) ? "Edit inline" : "Edit with AI"}
              onClick={() => {
                if (isInlineEditableLinked(single)) {
                  store.getState().setEditing(single.id);
                } else {
                  onOpenComposer({
                    prompt: `Edit this ${single.kind} (${single.title ?? single.refId}): `,
                    count: 1
                  });
                }
              }}
            />
            {isVisualLinked(single) && (
              <ToolbarIconButton icon={<ShuffleIcon />} tooltip="Vary · 3 stills" onClick={vary} />
            )}
            <ToolbarIconButton
              icon={<BrushIcon />}
              tooltip="Mark up"
              shortcut={["P"]}
              onClick={() => store.getState().setTool("pen")}
            />
            <ToolbarIconButton
              icon={<OpenInNewIcon />}
              tooltip="Open in tab"
              onClick={() => openLinkedItemInTab(single)}
            />
          </>
        )}
        {(single?.type === "image" || single?.type === "storyboard-shot") && (
          <ToolbarIconButton icon={<ShuffleIcon />} tooltip="Vary · 3 stills" onClick={vary} />
        )}
        {single && (single.type === "text" || single.type === "note") && (
          <>
            <ToolbarIconButton
              icon={<ImageOutlinedIcon />}
              tooltip="Illustrate · 3 stills"
              onClick={illustrate}
            />
            <ToolbarIconButton
              icon={<EditOutlinedIcon />}
              tooltip="Edit text"
              onClick={() => store.getState().setEditing(single.id)}
            />
          </>
        )}
        {visualItems.length >= 2 && allVisual && (
          <>
            <ToolbarIconButton
              icon={<MergeTypeIcon />}
              tooltip="Combine · 1 still"
              onClick={() => onOpenComposer({ prompt: "Combine these", count: 1 })}
            />
            {comparableItems.length >= 2 && allComparable && (
              <ToolbarIconButton
                icon={<CompareIcon />}
                tooltip="Compare side by side"
                onClick={() => compareSelection(store)}
              />
            )}
          </>
        )}
        {decidable.length > 0 && allDecidable && (
          <>
            <Divider orientation="vertical" flexItem />
            <ToolbarIconButton
              icon={<CheckCircleOutlineIcon />}
              tooltip={picked ? "Unpick" : "Pick this take"}
              active={picked}
              shortcut={["K"]}
              onClick={() => setDecision(store, decidable.map((item) => item.id), "picked")}
            />
            <ToolbarIconButton
              icon={<BlockIcon />}
              tooltip={setAside ? "Bring back" : "Set aside"}
              active={setAside}
              shortcut={["X"]}
              onClick={() => setDecision(store, decidable.map((item) => item.id), "set_aside")}
            />
          </>
        )}
        {single?.type === "image" && (
          <>
            <ToolbarIconButton
              icon={<BrushIcon />}
              tooltip="Mark up"
              shortcut={["P"]}
              onClick={() => store.getState().setTool("pen")}
            />
            <ToolbarIconButton
              icon={<MovieOutlinedIcon />}
              tooltip={storyShot ? "Use in another shot" : "Use in shot"}
              disabled={!single.assetId && !single.mediaKey}
              onClick={() => onUseInShot(single)}
            />
            {storyShot && (
              <StoryActions
                item={single}
                story={storyShot}
                onNewStill={() => {
                  // The words of the notes name the step that they cause.
                  const { notes, strokes } = collectRemarks(
                    store.getState(),
                    [single.id]
                  );
                  onOpenComposer({
                    prompt: [
                      ...notes.map((note) => note.content),
                      ...strokes.map((stroke) => stroke.text ?? "")
                    ]
                      .map((words) => words.trim())
                      .filter(Boolean)
                      .join(". "),
                    count: 1
                  });
                }}
              />
            )}
          </>
        )}
        {single?.type === "svg" && (
          <ToolbarIconButton
            icon={<BrushIcon />}
            tooltip="Mark up"
            shortcut={["P"]}
            onClick={() => store.getState().setTool("pen")}
          />
        )}
        {single?.type === "storyboard-shot" && (
          <>
            <ToolbarIconButton
              icon={<BrushIcon />}
              tooltip="Mark up"
              shortcut={["P"]}
              onClick={() => store.getState().setTool("pen")}
            />
            <ToolbarIconButton
              icon={<OpenInNewIcon />}
              tooltip="Open in storyboard"
              onClick={() => openStoryboardItemInTab(single)}
            />
            <ShowTakesButton item={single} />
          </>
        )}
        {(canMakeStoryboard || selected.length > 1 || deletableIds.length > 0) && (
          <Divider orientation="vertical" flexItem />
        )}
        {canMakeStoryboard && (
          <ToolbarIconButton
            icon={<MovieOutlinedIcon />}
            tooltip={makingStoryboard ? "Making storyboard…" : "Make storyboard"}
            disabled={makingStoryboard}
            onClick={handleMakeStoryboard}
          />
        )}
        {selected.length > 1 && (
          <ToolbarIconButton
            icon={<SelectAllIcon />}
            tooltip="Group"
            shortcut={["G"]}
            onClick={() => groupSelection(store)}
          />
        )}
        {deletableIds.length > 0 && (
          <ToolbarIconButton
            icon={<DeleteOutlineIcon />}
            tooltip="Delete"
            shortcut={["Delete"]}
            onClick={() => {
              deletableIds.forEach(store.getState().slotJobs.cancel);
              store.getState().removeItems(deletableIds);
            }}
          />
        )}
      </FloatingToolbar>
      {(single?.type === "image" || single?.type === "svg") &&
        single.status === "picked" && <ReasonField item={single} />}
      </Box>
    </>
  );
};

export const SelectionBar = memo(({ onOpenComposer, slot }: SelectionBarProps): React.ReactElement | null => {
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const tool = useCreativeCanvas((state) => state.tool);
  const editingId = useCreativeCanvas((state) => state.editingId);
  const [useInShotImage, setUseInShotImage] = useState<ImageItem | null>(null);
  const active = selectedIds.length > 0 && tool === "select" && !editingId;

  return (
    <>
      {active && (
        <ActiveSelectionBar
          selectedIds={selectedIds}
          onOpenComposer={onOpenComposer}
          onUseInShot={setUseInShotImage}
          slot={slot}
        />
      )}
      {useInShotImage && (
        <UseInShotDialog
          open
          image={useInShotImage}
          onClose={() => setUseInShotImage(null)}
        />
      )}
    </>
  );
});
SelectionBar.displayName = "SelectionBar";

/** The next steps of a still that belongs to the story of a shot. */
const StoryActions = ({
  item,
  story,
  onNewStill
}: {
  item: ImageItem;
  story: StoryShot;
  onNewStill: () => void;
}): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const reveal = useRevealCards();
  const [busy, setBusy] = useState(false);
  const { board } = useCanvasBoard(story.storyboardId);
  const shot = board?.shots.find((candidate) => candidate.id === story.shotId);
  if (!shot) {
    return null;
  }
  const run = (task: () => Promise<void>, failure: string): void => {
    setBusy(true);
    void task()
      .catch((error: unknown) =>
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: getErrorMessage(error, failure)
        })
      )
      .finally(() => setBusy(false));
  };
  const projectId = store.getState().projectId;
  const inShot =
    Boolean(item.assetId) && shot.keyframe?.asset_id === item.assetId;
  return (
    <>
      <Divider orientation="vertical" flexItem />
      <EditorButton
        size="small"
        disabled={busy || inShot}
        onClick={() =>
          run(async () => {
            await placeInShot({
              ...story,
              source: { kind: "image-item", item },
              projectId,
              canvasStore: store,
              notify: false
            });
          }, "Could not use this still.")
        }
      >
        {inShot ? `In shot ${shot.index + 1}` : `Use for shot ${shot.index + 1}`}
      </EditorButton>
      <EditorButton
        size="small"
        variant="outlined"
        onClick={() => {
          // A still of a shot has the format of its film.
          useMediaGenerationStore.getState().setImageEditParams({
            aspectRatio: board?.aspectRatio ?? "16:9"
          });
          onNewStill();
        }}
      >
        New still
      </EditorButton>
      <EditorButton
        size="small"
        variant="contained"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const assetId = await ensureImageAssetId(item, projectId);
            const id = addClipDraft(store, item, assetId, story);
            store.getState().setSelection([]);
            reveal([item.id, id]);
          }, "Could not make a clip from this still.")
        }
      >
        Make clip
      </EditorButton>
    </>
  );
};

/** Shown when the shot plays from a rendered clip. */
const ShowTakesButton = ({
  item
}: {
  item: StoryboardShotItem;
}): React.ReactElement | null => {
  const showTakes = useShowTakes();
  const hasTakes = useCanvasStoryboardStore((state) => {
    const owner = clipOwnerOf(state.boards[item.storyboardId]?.shots ?? [], item.shotId);
    return owner !== undefined && clipTakesOf(owner).length > 0;
  });
  return hasTakes ? (
    <ToolbarIconButton
      icon={<VideoLibraryIcon />}
      tooltip="Show the takes of this clip"
      onClick={() => showTakes(item.storyboardId, item.shotId)}
    />
  ) : null;
};

const ReasonField = ({
  item
}: {
  item: ImageItem | SvgItem;
}): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const theme = useTheme();
  const [draft, setDraft] = useState(item.reason ?? "");
  useEffect(() => setDraft(item.reason ?? ""), [item.reason]);
  const commit = (): void => {
    if (draft !== (item.reason ?? "")) {
      store.getState().updateItem(item.id, { reason: draft || undefined } as Partial<CanvasItem>);
    }
  };
  return (
    <Box
      component="input"
      data-stage-interactive="drag select keys"
      value={draft}
      placeholder="Why this one? (optional)"
      onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event: React.KeyboardEvent) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          commit();
          (event.target as HTMLInputElement).blur();
        }
      }}
      sx={{
        display: "block",
        mt: SPACING.xs,
        width: "100%",
        boxSizing: "border-box",
        px: SPACING.md,
        py: SPACING.sm,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        bgcolor: theme.vars.palette.background.paper,
        color: theme.vars.palette.text.primary,
        font: "inherit",
        fontSize: "var(--fontSizeSmall)",
        outline: "none"
      }}
    />
  );
};

/* ------------------------------------------------------------- composer */

const InputChip = ({
  item,
  role,
  onCycle
}: {
  item: CanvasItem;
  role: ReferenceRole;
  onCycle: () => void;
}): React.ReactElement => {
  const theme = useTheme();
  // The same number as on the canvas, so both name one picture one way.
  const tag = useCreativeCanvas((state) => state.tags[item.id]);
  const url = useMediaUrl(item.type === "image" ? item.mediaKey : undefined);
  const storyboardBoard = useCanvasStoryboardStore((state) =>
    item.type === "storyboard-shot" ? state.boards[item.storyboardId] : undefined
  );
  const shotInfo = useMemo(
    () => (item.type === "storyboard-shot" ? resolveShotInfo(storyboardBoard, item) : null),
    [storyboardBoard, item]
  );
  const isLinkedImage =
    item.type === "linked" &&
    item.kind === "asset" &&
    Boolean(item.contentType?.startsWith("image/"));
  const hasVisualFill = item.type === "image" || isLinkedImage || Boolean(shotInfo?.locator);
  return (
    <FlexColumn sx={{ alignItems: "center", gap: SPACING.xs, width: 64 }}>
      <Box
        title={shotInfo?.label}
        sx={{
          position: "relative",
          width: 56,
          height: 56,
          borderRadius: BORDER_RADIUS.sm,
          overflow: "hidden",
          bgcolor: theme.vars.palette.background.default,
          p: hasVisualFill ? 0 : SPACING.xs,
          pt: hasVisualFill ? 0 : SPACING.xl,
          boxSizing: "border-box"
        }}
      >
        {url ? (
          <ResponsiveImage src={asResolvedMediaUrl(url) ?? ""} alt="" fit="cover" sx={{ width: "100%", height: "100%" }} />
        ) : item.type === "image" && item.assetId ? (
          <ResponsiveImage locator={assetLocator(item.assetId)} alt="" fit="cover" sx={{ width: "100%", height: "100%" }} />
        ) : isLinkedImage && item.type === "linked" ? (
          <ResponsiveImage locator={assetLocator(item.refId)} alt="" fit="cover" sx={{ width: "100%", height: "100%" }} />
        ) : shotInfo?.locator ? (
          <ResponsiveImage
            locator={shotInfo.locator}
            preferThumbnail
            alt={shotInfo.label}
            fit="cover"
            sx={{ width: "100%", height: "100%" }}
          />
        ) : (
          <Text size="smaller" lineClamp={3}>
            {shotInfo
              ? shotInfo.label
              : item.type === "svg"
                ? (item.title?.trim() || "Vector")
                : "content" in item
                  ? item.content
                  : item.type === "linked"
                    ? (item.title ?? item.kind)
                    : ""}
          </Text>
        )}
        <Box
          sx={{
            position: "absolute",
            top: SPACING.micro,
            left: SPACING.micro,
            minWidth: 16,
            px: SPACING.micro,
            borderRadius: BORDER_RADIUS.sm,
            bgcolor: theme.vars.palette.background.default,
            textAlign: "center"
          }}
        >
          <Text size="smaller" weight={600}>
            {tag}
          </Text>
        </Box>
      </Box>
      <Box
        component="button"
        type="button"
        onClick={onCycle}
        title="Click to change what this input contributes"
        sx={{
          border: `1px solid ${theme.vars.palette.divider}`,
          borderRadius: BORDER_RADIUS.pill,
          bgcolor: "transparent",
          color: theme.vars.palette.primary.main,
          px: SPACING.sm,
          py: SPACING.none,
          cursor: "pointer",
          font: "inherit",
          fontSize: "var(--fontSizeSmaller)"
        }}
      >
        {role}
      </Box>
    </FlexColumn>
  );
};

interface ComposerProps {
  prefill: { prompt: string; count: number } | null;
  onClose: () => void;
  slot?: StageSlotContext;
}

const ComposerBody = ({ prefill, onClose, selection }: ComposerProps & { selection: CanvasItem[] }): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const theme = useTheme();
  const [prompt, setPrompt] = useState(prefill?.prompt ?? "");
  const [count, setCount] = useState(prefill?.count ?? 3);
  const [roles, setRoles] = useState<ReferenceRole[]>(() =>
    selection.map((item, index) =>
      isVisualGenerationInput(item)
        ? DEFAULT_ROLES[index % DEFAULT_ROLES.length]
        : "reference"
    )
  );
  const ref = useRef<HTMLTextAreaElement>(null);
  const modelPickerRef = useRef<ModelPickerHandle>(null);
  const requests = useCreativeCanvas((state) => state.requests);
  const frame = useCreativeCanvas((state) =>
    selection.length > 0 ? containingFrame(state, selection[0].id) : undefined
  );
  const thread = frame ? requests.filter((request) => request.frameId === frame.id) : [];

  const hasVisualInputs = useMemo(
    () => selection.some((item) => isVisualGenerationInput(item)),
    [selection]
  );
  const imageSettings = useCanvasImageSettings(hasVisualInputs);

  useEffect(() => {
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
    });
  }, []);

  const submit = (): void => {
    const text = prompt.trim();
    if (!text) {
      return;
    }
    if (!imageSettings.model) {
      if (imageSettings.hasCatalogModels) {
        modelPickerRef.current?.open();
      } else {
        openProviderOnboarding({
          capability: "text_to_image",
          stepCapabilities: hasVisualInputs ? ["image_to_image"] : undefined,
          reason: "Connect an image provider to generate stills on the canvas."
        });
      }
      return;
    }
    runImageGeneration(store, {
      prompt: text,
      inputs: selection.map((item, index) => ({
        itemId: item.id,
        role: roles[index] ?? "reference"
      })),
      count,
      model: imageSettings.model,
      aspectRatio: imageSettings.aspectRatio,
      resolution: imageSettings.resolution
    });
    onClose();
  };

  return (
    <FlexColumn
      data-stage-interactive="drag select wheel keys"
      sx={{
        width: 460,
        gap: SPACING.md,
        p: SPACING.lg,
        borderRadius: BORDER_RADIUS.lg,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        boxShadow: theme.shadows[8]
      }}
      onKeyDown={(event: React.KeyboardEvent) => event.stopPropagation()}
    >
      {thread.length > 0 && (
        <FlexColumn sx={{ gap: SPACING.xs }}>
          <Text size="smaller" color="secondary">
            Earlier in this group
          </Text>
          {thread.map((request) => (
            <Text key={request.id} size="small" color="secondary" lineClamp={2}>
              {`“${request.prompt}” · ${request.count} still${request.count > 1 ? "s" : ""}`}
            </Text>
          ))}
        </FlexColumn>
      )}
      {selection.length > 0 && (
        <FlexRow sx={{ gap: SPACING.md, flexWrap: "wrap" }}>
          {selection.map((item, index) => (
            <InputChip
              key={item.id}
              item={item}
              role={roles[index]}
              onCycle={() =>
                setRoles((current) =>
                  current.map((role, i) =>
                    i === index
                      ? REFERENCE_ROLES[(REFERENCE_ROLES.indexOf(role) + 1) % REFERENCE_ROLES.length]
                      : role
                  )
                )
              }
            />
          ))}
        </FlexRow>
      )}
      <Box
        component="textarea"
        ref={ref}
        value={prompt}
        rows={2}
        placeholder={
          hasVisualInputs
            ? "Describe what to change or generate from these references…"
            : "Describe the image to generate…"
        }
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setPrompt(event.target.value)}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
          if (event.key === "Escape") {
            onClose();
          }
        }}
        sx={{
          resize: "none",
          border: "none",
          outline: "none",
          background: "transparent",
          color: theme.vars.palette.text.primary,
          font: "inherit",
          fontSize: "var(--fontSizeNormal)",
          lineHeight: 1.45
        }}
      />
      <FlexRow sx={{ alignItems: "center", gap: SPACING.xs, flexWrap: "wrap" }}>
        <ModelChip
          icon={<ImageOutlinedIcon fontSize="small" />}
          label={imageSettings.modelLabel}
          title={hasVisualInputs ? "Edit model" : "Image model"}
          picker={{
            kind: "image",
            task: imageSettings.task,
            onPick: imageSettings.setModel
          }}
          openRef={modelPickerRef}
        />
        <OptionChip
          menu="aspect"
          icon={<AspectRatioIcon fontSize="small" />}
          label={imageSettings.aspectRatio}
          title="Aspect ratio"
          value={imageSettings.aspectRatio}
          options={imageSettings.aspectOptions}
          onChange={imageSettings.setAspectRatio}
        />
        <OptionChip
          menu="option"
          header="Image Resolution"
          icon={<DisplaySettingsIcon fontSize="small" />}
          label={imageSettings.resolution}
          title="Resolution"
          value={imageSettings.resolution}
          options={imageSettings.resolutionOptions}
          onChange={imageSettings.setResolution}
        />
      </FlexRow>
      <FlexRow sx={{ alignItems: "center", gap: SPACING.md }}>
        <FlexRow sx={{ gap: SPACING.micro }}>
          {[1, 2, 3, 4].map((n) => (
            <Box
              key={n}
              component="button"
              type="button"
              aria-label={`${n} still${n > 1 ? "s" : ""}`}
              aria-pressed={n === count}
              onClick={() => setCount(n)}
              sx={{
                width: 28,
                height: 28,
                borderRadius: BORDER_RADIUS.md,
                border: `1px solid ${n === count ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
                bgcolor: n === count ? `rgb(${theme.vars.palette.primary.mainChannel} / 0.16)` : "transparent",
                color: theme.vars.palette.text.primary,
                cursor: "pointer",
                font: "inherit",
                fontSize: "var(--fontSizeSmall)",
                "&:hover": { borderColor: theme.vars.palette.primary.main }
              }}
            >
              {n}
            </Box>
          ))}
        </FlexRow>
        <Text size="smaller" color="secondary" sx={{ flex: 1 }}>
          {count > 1 ? "stills" : "still"}
        </Text>
        <ToolbarIconButton
          icon={<AutoAwesomeIcon />}
          tooltip={`Generate ${count} still${count > 1 ? "s" : ""}`}
          shortcut={["Enter"]}
          variant="primary"
          disabled={!prompt.trim()}
          onClick={submit}
        />
      </FlexRow>
    </FlexColumn>
  );
};

/**
 * Puts the composer beside the selection, where it hides none of the notes
 * that go with the request. The side is chosen once and then kept, so the
 * composer follows the canvas without a jump.
 */
const AnchoredComposer = ({
  selection,
  slot,
  children
}: {
  selection: CanvasItem[];
  slot?: StageSlotContext;
  children: React.ReactNode;
}): React.ReactElement => {
  const items = useCreativeCanvas((state) => state.items);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tags = useCreativeCanvas((state) => state.tags);
  const frame = useCreativeCanvas((state) => state.frame);
  const storeViewport = useCreativeCanvas((state) => state.viewport);
  const { x, y, zoom } = slot?.camera ?? storeViewport;
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [place, setPlace] = useState<number | null>(null);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) {
      return;
    }
    const measure = (): void => setSize({ width: box.offsetWidth, height: box.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const toScreen = (item: CanvasItem): Rect => {
    const rect = slot?.absoluteRects.get(item.id) ?? absoluteRect(item, items);
    const caption = "caption" in item && item.caption ? CAPTION_SPACE : 0;
    return {
      x: rect.x * zoom + x,
      y: rect.y * zoom + y,
      width: rect.width * zoom,
      height: (rect.height + caption) * zoom
    };
  };
  const ids = selection.map((item) => item.id);
  const notes = collectRemarks({ items, relationships, tags }, ids).notes;
  const target = boundsOf(selection.map(toScreen));
  const space =
    size && target ? { target, remarks: notes.map(toScreen), size, frame } : null;

  // Chosen while rendering, once the size is known, so the composer is never
  // painted in a place it then leaves.
  if (place === null && space) {
    const known = new Set([...ids, ...notes.map((note) => note.id)]);
    const others = items
      .filter((item) => !known.has(item.id) && item.type !== "ink" && item.type !== "frame")
      .map(toScreen);
    setPlace(bestComposerPlace({ ...space, others }));
  }

  const at = space && place !== null ? composerPlaces(space)[place] : null;
  return (
    <Box
      ref={ref}
      data-stage-interactive="drag select wheel keys"
      sx={{
        position: "absolute",
        top: 0,
        left: 0,
        zIndex: Z_INDEX.sticky,
        pointerEvents: "auto",
        opacity: at ? 1 : 0
      }}
      style={{ transform: at ? `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)` : undefined }}
    >
      {children}
    </Box>
  );
};

const OpenPromptComposer = ({ prefill, onClose, slot }: ComposerProps): React.ReactElement => {
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const itemsById = useCreativeCanvas((state) => state.itemsById);
  const selection = useMemo(() => usableSelection(itemsById, selectedIds), [itemsById, selectedIds]);
  const key = `${selectedIds.join(",")}:${prefill?.prompt ?? ""}`;
  if (selection.length === 0) {
    return (
      <Box
        data-stage-interactive="drag select wheel keys"
        sx={{
          position: "absolute",
          left: "50%",
          bottom: 32,
          transform: "translateX(-50%)",
          zIndex: Z_INDEX.sticky,
          pointerEvents: "auto"
        }}
      >
        <ComposerBody key={key} prefill={prefill} onClose={onClose} selection={[]} />
      </Box>
    );
  }
  return (
    <AnchoredComposer key={key} selection={selection} slot={slot}>
      <ComposerBody prefill={prefill} onClose={onClose} selection={selection} />
    </AnchoredComposer>
  );
};

/** Composer beside the selection, or docked when nothing is selected. */
export const PromptComposer = memo(({ prefill, onClose, slot }: ComposerProps): React.ReactElement | null => {
  const open = useCreativeCanvas((state) => state.composerOpen);
  if (!open) {
    return null;
  }
  return <OpenPromptComposer prefill={prefill} onClose={onClose} slot={slot} />;
});
PromptComposer.displayName = "PromptComposer";

const BOTTOM_EDGE = getSpacingPx(SPACING.xl);

/** Compact floating bottom composer bar anchored at bottom-center. */
export const CanvasBottomComposer = memo((): React.ReactElement | null => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const composerOpen = useCreativeCanvas((state) => state.composerOpen);
  const agentOpen = useCreativeCanvas((state) => state.agentOpen);
  const threadId = useCreativeCanvas((state) => state.agentThreadId);
  const selectionCount = useCreativeCanvas((state) =>
    countUsableSelection(state.itemsById, state.selectedIds)
  );
  const hideModelPicker = useInStudio();
  const { model, setModel } = useThreadModel(threadId);
  const draft = useCreativeCanvas((state) => state.agentDraft);
  const setDraft = store.getState().setAgentDraft;
  const focused = useCreativeCanvas((state) => state.composerFocused);
  const { status } = useThreadRuntime(threadId);
  const busy = isThreadBusy(status);
  const working = useCreativeCanvas((state) => state.agentTurn !== null) || busy;
  const stopGeneration = useGlobalChatStore((state) => state.stopGeneration);

  const modelLabel = useMemo(() => {
    if (!model || !isModelSelected(model)) {
      return "Select model";
    }
    return model.name || model.id;
  }, [model]);

  // With no selection the prompt composer docks here and takes this place.
  if (composerOpen && selectionCount === 0) {
    return null;
  }

  const submit = (): void => {
    const text = draft.trim();
    if (!text) {
      return;
    }
    setDraft("");
    askAgent(store, text);
  };

  return (
    <FlexColumn
      data-stage-interactive="drag select wheel keys"
      sx={{
        position: "absolute",
        left: "50%",
        bottom: BOTTOM_EDGE,
        transform: "translateX(-50%)",
        zIndex: Z_INDEX.sticky,
        width: 620,
        maxWidth: "calc(100% - 140px)",
        gap: SPACING.sm
      }}
      onKeyDown={(event: React.KeyboardEvent) => event.stopPropagation()}
      onFocus={() => store.getState().setComposerFocused(true)}
      onBlur={(event: React.FocusEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          store.getState().setComposerFocused(false);
        }
      }}
    >
      <CanvasAgentAlerts />
      {/* One surface: the agent's status line above the input it answers to. */}
      <FlexColumn
        sx={{
          overflow: "hidden",
          borderRadius: BORDER_RADIUS.xl,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${theme.vars.palette.divider}`,
          boxShadow: theme.shadows[8],
          "&:empty": { display: "none" }
        }}
      >
      <CanvasAgentStatus />
      {!composerOpen && (focused || draft.trim() !== "") && (
        <Box sx={{ pl: SPACING.lg, pr: SPACING.md, pt: SPACING.sm }}>
          <CanvasViewPreview />
        </Box>
      )}
      {!composerOpen && <FlexRow
        sx={{ alignItems: "center", gap: SPACING.sm, pl: SPACING.lg, pr: SPACING.md, py: SPACING.sm }}
      >
        {selectionCount > 0 && (
          <Box
            sx={{
              px: SPACING.sm,
              py: SPACING.micro,
              borderRadius: BORDER_RADIUS.pill,
              bgcolor: `rgb(${theme.vars.palette.primary.mainChannel} / 0.16)`,
              color: theme.vars.palette.primary.main,
              flexShrink: 0
            }}
          >
            <Text size="smaller" weight={500} color="inherit">
              {`${selectionCount} selected`}
            </Text>
          </Box>
        )}
        <Box
          component="input"
          type="text"
          value={draft}
          placeholder={
            selectionCount > 0
              ? "Ask about the selection…"
              : "Ask the agent to work on this board…"
          }
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
          onKeyDown={(event: React.KeyboardEvent) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              (event.target as HTMLInputElement).blur();
            }
          }}
          sx={{
            flex: 1,
            minWidth: 0,
            border: "none",
            outline: "none",
            background: "transparent",
            color: theme.vars.palette.text.primary,
            font: "inherit",
            fontSize: "var(--fontSizeNormal)"
          }}
        />
        {!hideModelPicker && (
          <FlexRow
            className="nodrag nopan"
            align="center"
            sx={{
              minWidth: 0,
              maxWidth: 160,
              flexShrink: 1
            }}
          >
            <ModelChip
              icon={null}
              label={modelLabel}
              title={modelLabel}
              picker={{
                kind: "language",
                selected: model,
                requireToolSupport: true,
                onPick: setModel
              }}
            />
          </FlexRow>
        )}
        <ToolbarIconButton
          icon={<ForumOutlinedIcon />}
          tooltip={agentOpen ? "Hide agent thread" : "Show agent thread"}
          shortcut={["Mod", "J"]}
          active={agentOpen}
          onClick={() => store.getState().setAgentOpen(!agentOpen)}
        />
        {working && (
          <ToolbarIconButton
            icon={<StopRoundedIcon />}
            tooltip="Stop"
            disabled={!busy || status === "stopping"}
            onClick={() => {
              store.getState().recallAgentQueue();
              stopGeneration(threadId ?? undefined);
            }}
          />
        )}
        {/* While the agent works, Send appears once there is something to queue. */}
        {(!working || draft.trim()) && <ToolbarIconButton
          icon={<ArrowUpwardIcon />}
          tooltip={working ? "Send next" : "Send to agent"}
          shortcut={["Enter"]}
          variant="primary"
          disabled={!draft.trim()}
          onClick={submit}
        />}
      </FlexRow>}
      </FlexColumn>
    </FlexColumn>
  );
});
CanvasBottomComposer.displayName = "CanvasBottomComposer";
