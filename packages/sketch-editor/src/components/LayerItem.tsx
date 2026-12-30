/**
 * LayerItem
 *
 * Renders an individual layer row within the layers panel, including
 * thumbnail, isolate, name (with inline rename), visibility (right), and
 * exposed input/output indicators. Supports drag-and-drop reordering.
 * Group layers show an expand/collapse toggle and a folder icon.
 */

import { useResolvedMediaUri } from "@nodetool-ai/editor-kit/media";
import { ResponsiveImage } from "@nodetool-ai/ui";
import React, { memo, useCallback } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";

import { VisibilityIcon, VisibilityOffIcon, CenterFocusStrongIcon, LinkIcon, LockIcon, ExpandMoreIcon, ChevronRightIcon, FolderOpenOutlinedIcon, FolderOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { Layer } from "./types/index.js";
import { summarizeLayerImageReference } from "./types/index.js";
import { getLayerThumbnailLocator } from "./serialization/index.js";
import {
  FlexColumn,
  FlexRow,
  StatusIndicator,
  Text,
  Tooltip,
  Box,
  BORDER_RADIUS,
  SPACING,
  ToolbarIconButton,
  InlineEditableText,
  MagicGenerationFill,
  TreeRow
} from "@nodetool-ai/ui";
import type { LayerStatus } from "@nodetool-ai/image-editor";
import { LAYER_STATUS_MAP } from "./Inspector/layerStatusMapping.js";
import { isFunction } from "@nodetool-ai/ui/utils";
import type { LayerDropPosition } from "./hooks/useLayerDragDrop.js";

interface LayerItemProps {
  layer: Layer;
  depth?: number;
  /** Layer that receives paint and tool edits. */
  isPaintTarget: boolean;
  /** Highlight row (multi-select or single active). */
  isRowSelected: boolean;
  isMask: boolean;
  isIsolated: boolean;
  dropPosition: LayerDropPosition | null;
  /** True only for the row being renamed — keeps other rows' memo stable while typing. */
  isEditing: boolean;
  /**
   * Live rename input value; empty string for rows not being edited. The
   * draft now lives in `InlineEditableText`, which mirrors it back through
   * `onEditNameChange` — the prop remains part of the panel's contract.
   */
  editName: string;
  onLayerRowPointerDown: (e: React.PointerEvent, layerId: string) => void;
  onLayerRowClick: (e: React.MouseEvent, layerId: string) => void;
  onVisibilityButtonMouseDown: (
    e: React.PointerEvent<HTMLButtonElement>,
    layerId: string
  ) => void;
  onVisibilityButtonMouseEnter: (
    e: React.PointerEvent<HTMLButtonElement>,
    layerId: string
  ) => void;
  onVisibilityButtonClick: (
    e: React.MouseEvent<HTMLButtonElement>,
    layerId: string
  ) => void;
  onToggleIsolateLayer: (layerId: string) => void;
  onToggleExposedInput: (layerId: string) => void;
  onToggleExposedOutput: (layerId: string) => void;
  onContextMenu: (e: React.MouseEvent, layerId: string) => void;
  /**
   * Ctrl/Cmd + click on the thumbnail loads the layer alpha as a selection.
   * Adding Shift unions it with the current selection instead of replacing.
   */
  onThumbnailCtrlClick?: (layerId: string, mode: "replace" | "add") => void;
  onStartRename: (layerId: string, currentName: string) => void;
  onFinishRename: (layerId: string) => void;
  onEditNameChange: (value: string) => void;
  onCancelRename: () => void;
  onDragStart: (e: React.DragEvent, layerId: string) => void;
  onDragOver: (e: React.DragEvent, layerId: string) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onToggleGroupCollapsed?: (groupId: string) => void;
  /**
   * Generation lifecycle status for layers backed by a workflow binding.
   * Omitted (undefined) for plain painted / mask / group rows so they render
   * with no status badge.
   */
  bindingStatus?: LayerStatus;
}

const LayerItem: React.FC<LayerItemProps> = ({
  layer,
  depth = 0,
  isPaintTarget,
  isRowSelected,
  isMask,
  isIsolated,
  dropPosition,
  isEditing,
  editName: _editName,
  onLayerRowPointerDown,
  onLayerRowClick,
  onVisibilityButtonMouseDown,
  onVisibilityButtonMouseEnter,
  onVisibilityButtonClick,
  onToggleIsolateLayer,
  onToggleExposedInput: _onToggleExposedInput,
  onToggleExposedOutput: _onToggleExposedOutput,
  onContextMenu,
  onThumbnailCtrlClick,
  onStartRename,
  onFinishRename,
  onEditNameChange,
  onCancelRename,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onToggleGroupCollapsed,
  bindingStatus
}) => {
  const { t } = useTranslation();
  // The panel still owns the draft name, so mirror each keystroke up before
  // the commit reads it.
  const handleFinishRename = useCallback(() => {
    onFinishRename(layer.id);
  }, [onFinishRename, layer.id]);

  const handleEditingChange = useCallback(
    (next: boolean) => {
      if (!next) {
        onCancelRename();
      }
    },
    [onCancelRename]
  );

  const isGroup = layer.type === "group";
  // Resolve the thumbnail through this editor's media host before rendering.
  const layerImage = isGroup ? null : getLayerThumbnailLocator(layer);
  const thumbnailSrc = useResolvedMediaUri(layerImage, true) ?? null;
  const isLayerGenerating =
    bindingStatus === "queued" || bindingStatus === "generating";

  // Mockup-style sub-label under the name: blend mode + opacity (or MASK).
  const opacityPct = Math.round(layer.opacity * 100);
  const blendLabel = (layer.blendMode ?? "normal")
    .replace(/[-_]/g, " ")
    .toUpperCase();
  const layerSublabel = isMask
    ? `MASK · ${opacityPct}%`
    : `${blendLabel} · ${opacityPct}%`;
  const dropClass =
    dropPosition === "before"
      ? " nt-sketch-layer-drop--before"
      : dropPosition === "after"
        ? " nt-sketch-layer-drop--after"
        : dropPosition === "into"
          ? " nt-sketch-layer-drop--into"
          : "";
  const rowClass =
    `layer-item${isPaintTarget ? " active" : ""}` +
    `${isMask ? " mask-layer" : ""}` +
    `${isIsolated ? " isolated" : ""}` +
    `${isGroup ? " group-layer" : ""}` +
    `${layer.alphaLock ? " alpha-lock" : ""}` +
    `${layer.visible === false ? " layer-hidden" : ""}` +
    `${isRowSelected && !isPaintTarget ? " selected-secondary" : ""}` +
    dropClass;

  return (
    <Box>
      <TreeRow
        data-focus-id={`sketch-layer-${layer.id}`}
        className={rowClass}
        depth={depth}
        baseIndent={SPACING.none}
        indentStep={SPACING.xl}
        selected={isRowSelected || isPaintTarget}
        interactive
        role="button"
        tabIndex={0}
        aria-label={layer.name}
        aria-pressed={isRowSelected || isPaintTarget}
        draggable
        onContextMenu={(e) => {
          e.preventDefault();
          onContextMenu(e, layer.id);
        }}
        onDragStart={(e) => onDragStart(e, layer.id)}
        onDragOver={(e) => onDragOver(e, layer.id)}
        onDrop={onDrop}
        onDragEnd={onDragEnd}
        onPointerDown={(e) => onLayerRowPointerDown(e, layer.id)}
        onClick={(e) => onLayerRowClick(e, layer.id)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            e.currentTarget.click();
          }
        }}
      >
        {/* Group expand/collapse toggle */}
        {isGroup ? (
          <ToolbarIconButton
            icon={layer.collapsed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
            tooltip={layer.collapsed ? t("i18n-next52.sketch.layer.expandGroup") : t("i18n-next52.sketch.layer.collapseGroup")}
            onClick={(e) => {
              e.stopPropagation();
              onToggleGroupCollapsed?.(layer.id);
            }}
            nodrag={false}
            className="nt-sketch-layer-shrink"
          />
        ) : null}

        {/* Thumbnail or group folder icon */}
        {isGroup ? (
          layer.collapsed ? (
            <FolderOutlinedIcon
              size="sm"
              className={
                isPaintTarget
                  ? "nt-sketch-layer-folder-icon nt-sketch-layer-folder-icon--active"
                  : "nt-sketch-layer-folder-icon"
              }
            />
          ) : (
            <FolderOpenOutlinedIcon
              size="sm"
              className={
                isPaintTarget
                  ? "nt-sketch-layer-folder-icon nt-sketch-layer-folder-icon--open nt-sketch-layer-folder-icon--active"
                  : "nt-sketch-layer-folder-icon nt-sketch-layer-folder-icon--open"
              }
            />
          )
        ) : (
          <FlexRow className="layer-thumbnail-wrapper">
            {thumbnailSrc ? (
              <ResponsiveImage
                className="layer-thumbnail"
                src={thumbnailSrc}
                alt={layer.name}
                fit="contain"
                draggable={false}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey) {
                    e.stopPropagation();
                    onThumbnailCtrlClick?.(
                      layer.id,
                      e.shiftKey ? "add" : "replace"
                    );
                  }
                }}
              />
            ) : (
              <Box className="layer-thumbnail-empty" />
            )}
            {isLayerGenerating && (
              <MagicGenerationFill borderRadius={BORDER_RADIUS.xs} />
            )}
          </FlexRow>
        )}

        {!isGroup && (
          <ToolbarIconButton
            icon={<CenterFocusStrongIcon />}
            tooltip={isIsolated ? t("i18n-next52.sketch.layer.showAll") : t("i18n-next52.sketch.layer.solo")}
            tooltipPlacement="top"
            active={isIsolated}
            onClick={(e) => {
              e.stopPropagation();
              onToggleIsolateLayer(layer.id);
            }}
            nodrag={false}
            className="nt-sketch-layer-shrink"
          />
        )}

        {isEditing ? (
          <InlineEditableText
            ariaLabel={t("i18n-next52.sketch.layer.name")}
            value={layer.name}
            editing
            onDraftChange={onEditNameChange}
            onEditingChange={handleEditingChange}
            onCommit={handleFinishRename}
            onCancel={onCancelRename}
            className="nt-sketch-layer-rename"
          />
        ) : (
          <FlexColumn className="nt-sketch-layer-info">
            <FlexRow align="center" className="nt-sketch-layer-title-row">
              {layer.imageReference ? (
                <Tooltip
                  title={summarizeLayerImageReference(layer.imageReference)}
                  placement="left"
                >
                  <LinkIcon size="xs" className="nt-sketch-layer-link-icon" />
                </Tooltip>
              ) : null}
              {layer.alphaLock ? (
                <Tooltip
                  title={t("i18n-next52.sketch.layer.lockTransparency")}
                  placement="top"
                >
                  <LockIcon size="sm" className="nt-sketch-layer-lock-icon" />
                </Tooltip>
              ) : null}
              <Text
                className="layer-name"
                onDoubleClick={() => onStartRename(layer.id, layer.name)}
              >
                {layer.name}
              </Text>
              {bindingStatus && (
                <StatusIndicator
                  className="layer-status-badge"
                  status={LAYER_STATUS_MAP[bindingStatus].status}
                  pulse={LAYER_STATUS_MAP[bindingStatus].pulse}
                  tooltip={t(`i18n-next52.sketch.statuses.${bindingStatus}`)}
                  size="small"
                />
              )}
            </FlexRow>
            {!isGroup && (
              <Text className="layer-sublabel">
                {layerSublabel}
              </Text>
            )}
          </FlexColumn>
        )}

        {/* I/O indicator dots: visible only when input or output is hidden */}
        {!isGroup && (
          <FlexColumn
            align="center"
            justify="center"
            className="nt-sketch-layer-io-dots"
          >
            <Tooltip
              title={layer.exposedAsInput === false ? t("i18n-next52.sketch.layer.inputHidden") : ""}
              placement="left"
              disableHoverListener={layer.exposedAsInput !== false}
            >
              <Box
                className={
                  layer.exposedAsInput === false
                    ? "nt-sketch-layer-io-dot nt-sketch-layer-io-dot--input"
                    : "nt-sketch-layer-io-dot"
                }
              />
            </Tooltip>
            <Tooltip
              title={layer.exposedAsOutput === false ? t("i18n-next52.sketch.layer.outputHidden") : ""}
              placement="left"
              disableHoverListener={layer.exposedAsOutput !== false}
            >
              <Box
                className={
                  layer.exposedAsOutput === false
                    ? "nt-sketch-layer-io-dot nt-sketch-layer-io-dot--output"
                    : "nt-sketch-layer-io-dot"
                }
              />
            </Tooltip>
          </FlexColumn>
        )}

        {/* Discrete cell mirrors thumbnail column — see `.layer-visibility-cell` in panel styles */}
        <Box className="layer-visibility-cell">
          <ToolbarIconButton
            icon={layer.visible ? <VisibilityIcon /> : <VisibilityOffIcon />}
            tooltip={layer.visible ? t("i18n-next52.sketch.layer.hide") : t("i18n-next52.sketch.layer.show")}
            ariaLabel={`${layer.visible ? t("i18n-next52.sketch.layer.hide") : t("i18n-next52.sketch.layer.show")} ${layer.name}`}
            disableRipple
            nodrag={false}
            onPointerDown={(e) =>
              onVisibilityButtonMouseDown(e, layer.id)
            }
            onPointerEnter={(e) =>
              onVisibilityButtonMouseEnter(e, layer.id)
            }
            onPointerUp={(e) => {
              if (
                isFunction(e.currentTarget.hasPointerCapture) &&
                e.currentTarget.hasPointerCapture(e.pointerId)
              ) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={(e) => {
              if (
                isFunction(e.currentTarget.hasPointerCapture) &&
                e.currentTarget.hasPointerCapture(e.pointerId)
              ) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onClick={(e) => onVisibilityButtonClick(e, layer.id)}
            className="nt-sketch-layer-shrink"
          />
        </Box>
      </TreeRow>
    </Box>
  );
};

export default memo(LayerItem);
