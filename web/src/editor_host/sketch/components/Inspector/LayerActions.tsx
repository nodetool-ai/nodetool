/** @jsxImportSource @emotion/react */
/** Generated-layer inspector action toolbar. */

import React, { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useNavigate } from "react-router-dom";

import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import LockIcon from "@mui/icons-material/Lock";
import LockOpenIcon from "@mui/icons-material/LockOpen";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";

import { trpcClient } from "../../../../trpc/client";
import {
  useSketchSessionStore,
  type LayerWorkflowBinding
} from "../../stores/SketchSessionStore";
import { useSketchStore } from "../../stores/SketchInstance";
import { useGenerateLayer } from "../../hooks/useGenerateLayer";
import {
  ToolbarIconButton,
  FlexRow,
  Tooltip,
  MOTION,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  Fab,
  reducedMotion
} from "../../../../components/ui_primitives";
import { cn } from "../../../../components/editor_ui/editorUtils";
import { useAlertNotifier } from "../../../../hooks/useAlertNotifier";

const actionsRowStyles = (theme: Theme) =>
  css({
    padding: theme.spacing(0.5, 1),
    gap: theme.spacing(0.5),
    flexWrap: "wrap",
    alignItems: "center"
  });

const sectionLabelStyles = (theme: Theme) =>
  css({
    fontSize: theme.fontSizeSmaller,
    color: theme.vars.palette.text.secondary,
    userSelect: "none",
    paddingRight: theme.spacing(0.5)
  });

/**
 * Primary run button — mirrors the FloatingToolBar's primary Fab so the
 * run/stop affordance feels consistent across the app.
 *  - Idle: primary background with a soft glow.
 *  - Hover: rounds to a circle and brightens.
 *  - Running: grey background with a spinning conic-gradient ring.
 */
const runButtonStyles = (theme: Theme) =>
  css({
    width: 32,
    height: 32,
    minHeight: 32,
    position: "relative",
    overflow: "visible",
    borderRadius: BORDER_RADIUS.xxl,
    border: "none",
    boxShadow: `0 3px 12px ${theme.vars.palette.success.main}40, 0 0 14px ${theme.vars.palette.success.main}25`,
    backgroundColor: theme.vars.palette.primary.main,
    color: theme.vars.palette.primary.contrastText,
    transition: `all ${MOTION.slow}`,

    "& svg": {
      fontSize: 18
    },

    "&:hover": {
      borderRadius: BORDER_RADIUS.circle,
      backgroundColor: theme.vars.palette.primary.light,
      boxShadow: `0 4px 14px ${theme.vars.palette.primary.main}60, 0 0 20px ${theme.vars.palette.success.main}40`
    },

    "&.Mui-disabled": {
      opacity: 0.4,
      pointerEvents: "none",
      boxShadow: "none"
    },

    "&.running": {
      backgroundColor: theme.vars.palette.background.paper,
      color: theme.vars.palette.grey[100],
      borderRadius: BORDER_RADIUS.circle,
      boxShadow: `0 2px 8px ${theme.vars.palette.common.black}30`,
      "&::after": {
        content: '""',
        position: "absolute",
        inset: "-3px",
        borderRadius: "inherit",
        padding: getSpacingPx(SPACING.xs),
        background: `conic-gradient(from 0deg, transparent 40%, ${theme.vars.palette.primary.main} 95%, ${theme.vars.palette.primary.main})`,
        WebkitMask:
          "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
        WebkitMaskComposite: "xor",
        maskComposite: "exclude",
        animation: `border-spin ${MOTION.spin} infinite`,
        ...reducedMotion({ animation: "none" }),
        pointerEvents: "none",
        zIndex: -1
      }
    },

    "@keyframes border-spin": {
      "0%": { transform: "rotate(0deg)" },
      "100%": { transform: "rotate(360deg)" }
    }
  });

interface LayerActionsProps {
  layerId: string;
  binding: LayerWorkflowBinding;
}

export const LayerActions: React.FC<LayerActionsProps> = memo(
  ({ layerId, binding }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const navigate = useNavigate();

    const documentId = useSketchSessionStore((s) => s.documentId);

    const setLocked = useSketchSessionStore((s) => s.setLocked);
    const upsertBinding = useSketchSessionStore((s) => s.upsertBinding);
    const revert = useSketchSessionStore((s) => s.revert);

    const addLayer = useSketchStore((s) => s.addLayer);
    const setActiveLayer = useSketchStore((s) => s.setActiveLayer);
    const removeLayer = useSketchStore((s) => s.removeLayer);
    const sourceName = useSketchStore(
      (s) => s.document.layers.find((l) => l.id === layerId)?.name
    );

    const isLocked = binding.status === "locked";

    const { generateLayer, cancelLayerGeneration, isActive, isGenerating } =
      useGenerateLayer({
        binding: {
          documentId: documentId ?? "",
          layerId,
          workflowId: binding.workflowId ?? "",
          selectedOutputNodeId: binding.selectedOutputNodeId,
          paramOverrides: binding.paramOverrides,
          dependencyHash: binding.dependencyHash,
          locked: isLocked
        }
      });

    const duplicateBusyRef = useRef(false);
    const [duplicateBusy, setDuplicateBusy] = useState(false);
    const reportDuplicateError = useAlertNotifier("error");
    const reportGenerationError = useAlertNotifier("error");
    // Re-entrancy guard for the run button: a second click before the
    // job state propagates back from the runner would otherwise call
    // generateLayer() twice and the second call gets dropped by the
    // WorkflowRunner ("Ignoring run request while workflow is busy").
    const generatePendingRef = useRef(false);
    const [generatePending, setGeneratePending] = useState(false);

    const handleDuplicate = useCallback(async () => {
      if (!documentId || duplicateBusyRef.current) {
        return;
      }
      duplicateBusyRef.current = true;
      setDuplicateBusy(true);
      const newLayerId = addLayer(
        `${sourceName ?? t("screens4_26.sketch.layerActions.layerFallback")} (${t(
          "screens4_26.sketch.layerActions.copySuffix"
        )})`,
        "raster"
      );
      try {
        const newBinding = await trpcClient.sketch.layers.duplicate.mutate({
          id: documentId,
          layerId,
          newLayerId
        });
        upsertBinding(newBinding);
        setActiveLayer(newLayerId);
      } catch (err) {
        removeLayer(newLayerId);
        reportDuplicateError(
          err instanceof Error
            ? err.message
            : t("screens4_26.sketch.layerActions.duplicateError")
        );
      } finally {
        duplicateBusyRef.current = false;
        setDuplicateBusy(false);
      }
    }, [
      reportDuplicateError,
      addLayer,
      documentId,
      layerId,
      removeLayer,
      setActiveLayer,
      sourceName,
      upsertBinding,
      t
    ]);

    const handleToggleLock = useCallback(() => {
      setLocked(layerId, !isLocked);
    }, [isLocked, layerId, setLocked]);

    const handleRevert = useCallback(() => {
      revert(layerId);
    }, [layerId, revert]);

    const handleGenerate = useCallback(async () => {
      if (generatePendingRef.current) {
        return;
      }
      generatePendingRef.current = true;
      setGeneratePending(true);
      try {
        await generateLayer();
      } catch (err) {
        reportGenerationError(
            err instanceof Error
              ? err.message
              : t("screens4_26.sketch.layerActions.startGenerationError")
        );
      } finally {
        generatePendingRef.current = false;
        setGeneratePending(false);
      }
    }, [reportGenerationError, generateLayer, t]);

    const handleCancelGeneration = useCallback(async () => {
      try {
        await cancelLayerGeneration();
      } catch (err) {
        reportGenerationError(
          err instanceof Error
            ? err.message
            : t("screens4_26.sketch.layerActions.cancelGenerationError")
        );
      }
    }, [reportGenerationError, cancelLayerGeneration, t]);

    const handleOpenInNodeEditor = useCallback(() => {
      if (!binding.workflowId || !documentId) {
        return;
      }
      navigate(
        `/editor/${binding.workflowId}?from=sketch:${documentId}:${layerId}`
      );
    }, [binding.workflowId, documentId, layerId, navigate]);

    return (
      <>
        <FlexRow css={actionsRowStyles(theme)}>
          <span css={sectionLabelStyles(theme)}>
            {t("screens4_26.sketch.layerActions.layer")}
          </span>

          <Tooltip
            title={
              isActive
                ? t("screens4_26.sketch.layerActions.cancelGeneration")
                : generatePending
                  ? t("screens4_26.sketch.layerActions.starting")
                  : t("screens4_26.sketch.layerActions.generateDescription")
            }
            placement="top"
          >
            <span style={{ display: "inline-flex" }}>
              <Fab
                size="small"
                css={runButtonStyles(theme)}
                className={cn((isGenerating || generatePending) && "running")}
                onClick={
                  isActive
                    ? () => void handleCancelGeneration()
                    : () => void handleGenerate()
                }
                disabled={
                  !binding.workflowId ||
                  isLocked ||
                  (!isActive && generatePending)
                }
                disableRipple
                aria-label={
                  isActive
                    ? t("screens4_26.sketch.layerActions.cancelLayerGeneration")
                    : t("screens4_26.sketch.layerActions.generateLayer")
                }
                data-testid="layer-action-generate"
              >
                {isActive || generatePending ? <StopIcon /> : <PlayArrowIcon />}
              </Fab>
            </span>
          </Tooltip>

          <ToolbarIconButton
            icon={<ContentCopyIcon fontSize="small" />}
            tooltip={t("screens4_26.sketch.layerActions.duplicateTooltip")}
            onClick={() => void handleDuplicate()}
            disabled={!documentId}
            loading={duplicateBusy}
            aria-label={t("screens4_26.sketch.layerActions.duplicateLayer")}
            data-testid="layer-action-duplicate"
          />

          <ToolbarIconButton
            icon={
              isLocked ? (
                <LockIcon fontSize="small" />
              ) : (
                <LockOpenIcon fontSize="small" />
              )
            }
            tooltip={
              isLocked
                ? t("screens4_26.sketch.layerActions.lockedTooltip")
                : t("screens4_26.sketch.layerActions.unlockedTooltip")
            }
            active={isLocked}
            onClick={handleToggleLock}
            aria-label={
              isLocked
                ? t("screens4_26.sketch.layerActions.unlockLayer")
                : t("screens4_26.sketch.layerActions.lockLayer")
            }
            data-testid="layer-action-lock"
          />

          <ToolbarIconButton
            icon={<RestartAltIcon fontSize="small" />}
            tooltip={t("screens4_26.sketch.layerActions.revertTooltip")}
            onClick={handleRevert}
            disabled={!binding.lastGeneratedHash}
            aria-label={t("screens4_26.sketch.layerActions.revertLayer")}
            data-testid="layer-action-revert"
          />

          {binding.workflowId && documentId && (
            <ToolbarIconButton
              icon={<OpenInNewIcon fontSize="small" />}
              tooltip={t("screens4_26.sketch.layerActions.openInNodeEditor")}
              onClick={handleOpenInNodeEditor}
              aria-label={t(
                "screens4_26.sketch.layerActions.openWorkflowInNodeEditor"
              )}
              data-testid="layer-action-open-in-editor"
            />
          )}
        </FlexRow>
      </>
    );
  }
);

LayerActions.displayName = "LayerActions";

export default LayerActions;
