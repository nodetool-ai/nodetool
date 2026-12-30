/**
 * SelectionActionBar — floating contextual toolbar anchored to the active
 * selection (Photoshop-style). Appears below (or above, when near the bottom
 * edge) the selection's bounding box and surfaces the selection-driven
 * actions: an Edit/Inpaint mode toggle with an inline form (prompt + model +
 * run) — Edit runs image-to-image on the whole frame, Inpaint regenerates only
 * the selected region using the selection as a mask — plus Remove (clear masked
 * pixels) and Refine edge (the existing RefineSelectionPopover). The model
 * picker filters to the chosen mode's models (inpainting vs image-to-image).
 *
 * Mounted inside SketchCanvasPresentation next to the TransformGizmo so it
 * shares the canvas container and stays viewport-aware (zoom / pan). Like the
 * gizmo, it subscribes to the store directly rather than taking props.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject
} from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import TuneIcon from "@mui/icons-material/Tune";

import {
  BORDER_RADIUS,
  CloseButton,
  EditorButton,
  FlexRow,
  FloatingToolbar,
  MagicGenerationFill,
  MOTION,
  reducedMotion,
  TextInput,
  Tooltip,
  Box
} from "../../../components/ui_primitives";
import ImageModelSelect from "../../../components/properties/ImageModelSelect";
import type { ImageModelValue } from "../../../stores/ApiTypes";
import { useSketchStore, useSketchInstance, type SketchInstance } from "../stores/SketchInstance";
import { useSketchSessionStore } from "../stores/SketchSessionStore";
import { getRememberedModel } from "../../../stores/lastModelStore";
import { useSketchCanvasRefStore } from "../stores/SketchInstance";
import {
  useInpaintHere,
  type SelectionGenMode
} from "../hooks/useInpaintHere";
import { useDirectGenJob } from "../hooks/useDirectGenJob";
import { getSelectionBounds } from "@nodetool-ai/sketch-editor/model";
import type { Point } from "@nodetool-ai/sketch-editor/model";
import { SKETCH_Z_INDEX } from "@nodetool-ai/sketch-editor/controls";
import { RefineSelectionPopover } from "@nodetool-ai/sketch-editor/controls";
import { useAlertNotifier } from "../../../hooks/useAlertNotifier";

/** Gap in CSS px between the selection edge and the bar. */
const BAR_GAP = 12;
/** Keep the bar this far inside the container edges. */
const EDGE_MARGIN = 8;

/**
 * Calm breathing pulse for the in-progress "generating" treatment, shared by
 * the action bar and the selection region so both read with the same motion
 * while a generation is in flight.
 */
const generatingPulse = keyframes`
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
`;

interface SelectionActionBarProps {
  containerRef: RefObject<HTMLDivElement | null>;
}

/** Most recent direct-gen binding's model, to seed the inpaint picker. */
function seedModelFromBindings(session: SketchInstance["session"]) {
  const bindings = Object.values(session.getState().bindings);
  const last = bindings
    .filter(
      (b) =>
        b.kind === "text-to-image" ||
        b.kind === "image-to-image" ||
        b.kind === "inpaint"
    )
    .pop();
  // Fall back to the cross-session remembered image model.
  const remembered = getRememberedModel("image");
  return {
    model: last?.model ?? remembered?.model ?? "",
    provider: last?.provider ?? remembered?.provider ?? ""
  };
}

/** Document-space point → container CSS px (mirrors TransformGizmo.docToCss). */
function docToCss(
  docX: number,
  docY: number,
  docW: number,
  docH: number,
  zoom: number,
  pan: Point,
  containerW: number,
  containerH: number
): Point {
  return {
    x: (docX - docW / 2) * zoom + containerW / 2 + pan.x,
    y: (docY - docH / 2) * zoom + containerH / 2 + pan.y
  };
}

const SelectionActionBarInner: React.FC<SelectionActionBarProps> = ({
  containerRef
}) => {
  const theme = useTheme();
  const { t } = useTranslation();

  const selection = useSketchStore((s) => s.selection);
  const hasActiveSelection = useSketchStore((s) => s.hasActiveSelection);
  const isDrawing = useSketchStore((s) => s.isDrawing);
  const activeTool = useSketchStore((s) => s.activeTool);
  const setSelection = useSketchStore((s) => s.setSelection);
  const zoom = useSketchStore((s) => s.zoom);
  const pan = useSketchStore((s) => s.pan);
  const docW = useSketchStore((s) => s.document.canvas.width);
  const docH = useSketchStore((s) => s.document.canvas.height);

  const selectSettings = useSketchStore((s) => s.toolSettings.select);
  const setSelectSettings = useSketchStore((s) => s.setSelectSettings);
  const featherCurrentSelection = useSketchStore(
    (s) => s.featherCurrentSelection
  );
  const smoothCurrentSelectionBorders = useSketchStore(
    (s) => s.smoothCurrentSelectionBorders
  );
  const convertSelectionToBorderOutline = useSketchStore(
    (s) => s.convertSelectionToBorderOutline
  );

  // Only a bound editor session (which sets documentId and registers the
  // clearActiveLayer getter) can run the AI/remove actions. Gate on it so the
  // bar never shows in node/preview contexts without a backing document.
  const documentId = useSketchSessionStore((s) => s.documentId);
  const clearActiveLayer = useSketchCanvasRefStore((s) => s.clearActiveLayer);

  const { inpaintHere, isBusy: inpaintBusy } = useInpaintHere();
  const { start } = useDirectGenJob();

  const [mode, setMode] = useState<SelectionGenMode>("inpaint");
  const [prompt, setPrompt] = useState("");
  const { session } = useSketchInstance();
  const [seed] = useState(() => seedModelFromBindings(session));
  const [model, setModel] = useState(seed.model);
  const [provider, setProvider] = useState(seed.provider);
  const [generating, setGenerating] = useState(false);
  const reportError = useAlertNotifier("warning");

  // start() resolves as soon as the RPC is sent — the actual generation runs
  // for seconds afterwards and only surfaces through the binding status. Track
  // the kicked-off layer so the in-progress treatment lasts the whole job.
  const [jobLayerId, setJobLayerId] = useState<string | null>(null);
  const jobStatus = useSketchSessionStore((s) =>
    jobLayerId ? s.bindings[jobLayerId]?.status : undefined
  );
  const jobRunning = jobStatus === "queued" || jobStatus === "generating";

  const [refineOpen, setRefineOpen] = useState(false);
  const refineAnchorRef = useRef<HTMLButtonElement | null>(null);

  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    setContainerSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }
      setContainerSize({
        w: entry.contentRect.width,
        h: entry.contentRect.height
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  const handleModelChange = useCallback((v: ImageModelValue) => {
    setModel(v.id);
    setProvider(v.provider);
  }, []);

  // Switching mode changes which models qualify (inpainting vs image-to-image),
  // so drop the current pick and let the user choose one valid for the new mode.
  const handleModeChange = useCallback(
    (next: SelectionGenMode) => {
      if (next === mode) return;
      setMode(next);
      setModel("");
      setProvider("");
      // Mask refinement only applies to inpaint; close it when leaving.
      if (next !== "inpaint") setRefineOpen(false);
    },
    [mode]
  );

  const handleGenerate = useCallback(async () => {
    setGenerating(true);
    try {
      const result = await inpaintHere({
        prompt: prompt.trim(),
        provider,
        model,
        mode
      });
      if (!result.ok) {
        setJobLayerId(null);
        switch (result.reason) {
          case "no-selection":
            reportError(t("i18n-next52.sketch.selection.makeSelection"));
            break;
          case "no-document":
            reportError(t("i18n-next52.sketch.selection.noDocument"));
            break;
          case "no-canvas":
            reportError(t("i18n-next52.sketch.selection.canvasNotReady"));
            break;
          case "error":
            reportError(result.message ?? t("i18n-next52.sketch.selection.generationFailed"));
            break;
        }
        return;
      }
      setJobLayerId(result.layerId);
      await start(result.layerId);
      setPrompt("");
    } catch (e) {
      reportError(e instanceof Error ? e.message : t("i18n-next52.sketch.selection.generationFailed"));
    } finally {
      setGenerating(false);
    }
  }, [inpaintHere, start, prompt, provider, model, mode, reportError, t]);

  const handleRemove = useCallback(() => {
    if (clearActiveLayer) {
      clearActiveLayer();
    }
  }, [clearActiveLayer]);

  const handleClose = useCallback(() => {
    setSelection(null);
  }, [setSelection]);

  // inpaintBusy: composite/mask upload. generating: the start() await window.
  // jobRunning: the backend job, the long part. Any of them = in progress.
  const isBusy = inpaintBusy || generating || jobRunning;
  const generateDisabled = isBusy || !prompt.trim() || !model;

  // ── Visibility gate ──────────────────────────────────────────────────────
  const bounds =
    selection && hasActiveSelection ? getSelectionBounds(selection) : null;
  const ready =
    !!documentId &&
    hasActiveSelection &&
    !isDrawing &&
    activeTool !== "transform" &&
    containerSize.w > 0 &&
    containerSize.h > 0 &&
    !!bounds;

  // The refine popover keeps the selection live; don't unmount the bar (and
  // thus the anchor) while it's open even if a refine op momentarily empties
  // the mask. Bail only when there's genuinely nothing to show.
  if (!ready && !refineOpen) {
    return null;
  }

  // Anchor at the bottom-center of the selection bbox; flip above when the
  // selection sits low in the viewport so the bar stays on-screen.
  let leftCss = containerSize.w / 2;
  let topCss = containerSize.h / 2;
  let placeAbove = false;
  if (bounds) {
    const bottomMid = docToCss(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height,
      docW,
      docH,
      zoom,
      pan,
      containerSize.w,
      containerSize.h
    );
    const topMid = docToCss(
      bounds.x + bounds.width / 2,
      bounds.y,
      docW,
      docH,
      zoom,
      pan,
      containerSize.w,
      containerSize.h
    );
    placeAbove = bottomMid.y > containerSize.h - 64;
    leftCss = Math.min(
      Math.max(bottomMid.x, EDGE_MARGIN),
      containerSize.w - EDGE_MARGIN
    );
    topCss = placeAbove ? topMid.y - BAR_GAP : bottomMid.y + BAR_GAP;
  }

  // Bounding box of the selection in container CSS px, used to anchor the
  // in-progress glow over the region being generated.
  let regionStyle: { left: number; top: number; width: number; height: number } | null =
    null;
  if (bounds) {
    const topLeft = docToCss(
      bounds.x,
      bounds.y,
      docW,
      docH,
      zoom,
      pan,
      containerSize.w,
      containerSize.h
    );
    regionStyle = {
      left: topLeft.x,
      top: topLeft.y,
      width: bounds.width * zoom,
      height: bounds.height * zoom
    };
  }

  // Gently pulsing glow ring around the action bar while a generation is in
  // flight. The selection region itself draws the shared generation fill. Reduced motion holds it at a steady glow.
  const ch = theme.vars.palette.primary.mainChannel;
  const generatingRing = {
    content: '""',
    position: "absolute" as const,
    inset: "-2px",
    borderRadius: "inherit",
    border: `1.5px solid rgba(${ch} / 0.9)`,
    boxShadow: `0 0 12px rgba(${ch} / 0.5)`,
    animation: `${generatingPulse} ${MOTION.pulse} infinite`,
    pointerEvents: "none",
    ...reducedMotion({ animation: "none", opacity: 0.7 })
  };

  return (
    <>
      {/* Generation fill over the region being generated. Sits above the
          marching-ants overlay (which still outlines the exact selection) and
          just below the action bar. */}
      {isBusy && regionStyle && (
        <Box
          aria-hidden
          className="sketch-selection-processing"
          data-testid="sketch-selection-processing"
          sx={{
            position: "absolute",
            left: regionStyle.left,
            top: regionStyle.top,
            width: regionStyle.width,
            height: regionStyle.height,
            minWidth: 8,
            minHeight: 8,
            pointerEvents: "none",
            zIndex: SKETCH_Z_INDEX.overlay + 4,
            borderRadius: BORDER_RADIUS.sm
          }}
        >
          <MagicGenerationFill framed borderRadius={BORDER_RADIUS.sm} />
        </Box>
      )}
      <FloatingToolbar
        className="sketch-selection-action-bar"
        data-testid="sketch-selection-action-bar"
        sx={{
          position: "absolute",
          left: leftCss,
          top: topCss,
          transform: `translate(-50%, ${placeAbove ? "-100%" : "0"})`,
          zIndex: SKETCH_Z_INDEX.overlay + 5,
          pointerEvents: "auto",
          whiteSpace: "nowrap",
          // Glowing rotating border while a generation is running. zIndex -1
          // keeps it behind the opaque bar so only the outset frame shows.
          ...(isBusy && {
            "&::after": { ...generatingRing, zIndex: -1 }
          })
        }}
        // Stop pointer-down from reaching the canvas so clicking the bar never
        // starts a stroke / new selection on the tool underneath.
        onPointerDown={(e: React.PointerEvent) => e.stopPropagation()}
      >
        {/* Mode toggle: Edit (image-to-image, no mask) vs Inpaint (selection
            as a mask). The picked mode drives the model filter and the run. */}
        <FlexRow gap={0} sx={{ flexShrink: 0, mr: 0.5 }}>
          <Tooltip
            title={t("i18n-next52.sketch.selection.editTip")}
            placement={placeAbove ? "top" : "bottom"}
          >
            <EditorButton
              variant={mode === "edit" ? "contained" : "outlined"}
              size="small"
              onClick={() => handleModeChange("edit")}
              data-testid="sketch-selection-mode-edit"
            >
              {t("i18n-next52.sketch.selection.edit")}
            </EditorButton>
          </Tooltip>
          <Tooltip
            title={t("i18n-next52.sketch.selection.inpaintTip")}
            placement={placeAbove ? "top" : "bottom"}
          >
            <EditorButton
              variant={mode === "inpaint" ? "contained" : "outlined"}
              size="small"
              onClick={() => handleModeChange("inpaint")}
              data-testid="sketch-selection-mode-inpaint"
            >
              {t("i18n-next52.sketch.selection.inpaint")}
            </EditorButton>
          </Tooltip>
        </FlexRow>

        {/* Inline prompt + model + run for the selected mode. */}
        <TextInput
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            mode === "inpaint"
              ? t("i18n-next52.sketch.selection.replaceSelection")
              : t("i18n-next52.sketch.selection.describeEdit")
          }
          compact
          aria-label={mode === "inpaint" ? t("i18n-next52.sketch.selection.inpaintPrompt") : t("i18n-next52.sketch.selection.editPrompt")}
          data-testid="sketch-selection-inpaint-prompt"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !generateDisabled) {
              e.preventDefault();
              void handleGenerate();
            }
          }}
          slotProps={{
            input: {
              startAdornment: (
                <AutoAwesomeIcon
                  fontSize="small"
                  sx={{ mr: 0.5, color: theme.vars.palette.primary.main }}
                />
              )
            }
          }}
          sx={{ width: 280 }}
        />

        <Box sx={{ width: 120, flexShrink: 0 }}>
          <ImageModelSelect
            value={model}
            provider={provider}
            task={mode === "inpaint" ? "inpainting" : "image_to_image"}
            onChange={handleModelChange}
          />
        </Box>

        <Tooltip
          title={
            mode === "inpaint"
              ? t("i18n-next52.sketch.selection.runInpaintTip")
              : t("i18n-next52.sketch.selection.runEditTip")
          }
          placement={placeAbove ? "top" : "bottom"}
        >
          <span>
            <EditorButton
              variant="contained"
              size="small"
              onClick={() => void handleGenerate()}
              disabled={generateDisabled}
              loading={isBusy}
              startIcon={<AutoAwesomeIcon />}
              data-testid="sketch-selection-generate"
            >
              {mode === "inpaint" ? t("i18n-next52.sketch.selection.inpaint") : t("i18n-next52.sketch.selection.edit")}
            </EditorButton>
          </span>
        </Tooltip>

        <Tooltip
          title={t("i18n-next52.sketch.selection.removeTip")}
          placement={placeAbove ? "top" : "bottom"}
        >
          <span>
            <EditorButton
              variant="outlined"
              size="small"
              onClick={handleRemove}
              disabled={!clearActiveLayer}
              startIcon={<DeleteOutlineIcon />}
              data-testid="sketch-selection-remove"
            >
              {t("i18n-next52.sketch.selection.remove")}
            </EditorButton>
          </span>
        </Tooltip>

        {/* Mask options: shaping the selection only affects inpainting (the
            selection is the mask). Edit mode runs on the whole frame, so hide
            them there. */}
        {mode === "inpaint" && (
          <Tooltip
            title={t("i18n-next52.sketch.selection.refineTip")}
            placement={placeAbove ? "top" : "bottom"}
          >
            <EditorButton
              ref={refineAnchorRef}
              variant="outlined"
              size="small"
              onClick={() => setRefineOpen((v) => !v)}
              startIcon={<TuneIcon />}
              data-testid="sketch-selection-refine-edge"
            >
              {t("i18n-next52.sketch.selection.refineMask")}
            </EditorButton>
          </Tooltip>
        )}

        <CloseButton
          tooltip={t("i18n-next52.sketch.selection.dismiss")}
          tooltipPlacement={placeAbove ? "top" : "bottom"}
          onClick={handleClose}
          buttonSize="small"
          className="sketch-selection-close"
        />
      </FloatingToolbar>

      {mode === "inpaint" && (
        <RefineSelectionPopover
          open={refineOpen}
          anchorEl={refineAnchorRef.current}
          onClose={() => setRefineOpen(false)}
          settings={selectSettings}
          onChange={setSelectSettings}
          onFeatherSelection={() => void featherCurrentSelection()}
          onSmoothSelectionBorders={() => void smoothCurrentSelectionBorders()}
          onConvertSelectionToBorder={convertSelectionToBorderOutline}
        />
      )}
    </>
  );
};

export const SelectionActionBar = memo(SelectionActionBarInner);
SelectionActionBar.displayName = "SelectionActionBar";

export default SelectionActionBar;
