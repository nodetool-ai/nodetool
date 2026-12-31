/**
 * SimpleSketchSidebar — Simple mode's right column: the layer list and the
 * active layer's prompt card. Expert mode's Layers, Properties, Color,
 * History and Canvas size panels stay out of view until the user switches.
 */

import { ResponsiveImage } from "@nodetool-ai/editor-kit/media";
import React, { memo, useCallback, useMemo } from "react";
import { useSketchTranslation as useTranslation } from "../../i18n.js";
import { AddOutlinedIcon as AddIcon, AutoAwesomeIcon, DragIndicatorIcon, RefreshIcon, VisibilityOutlinedIcon as VisibilityIcon, VisibilityOffOutlinedIcon as VisibilityOffIcon } from "@nodetool-ai/ui/icons";
import type { LayerWorkflowBinding } from "@nodetool-ai/image-editor";

import {
  BORDER_RADIUS,
  Box,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  MagicGenerationFill,
  SPACING,
  ScrollArea,
  SelectableListItem,
  Text,
  TextArea,
  ToolbarIconButton
} from "@nodetool-ai/ui";
import { useSketchStore } from "../state/useSketchStore.js";
import { useSketchSessionStore } from "../../stores/SketchSessionStore.js";
import { useSketchSlots } from "../../slots.js";
import { getDirectGenBlocker } from "../../lib/directGenValidation.js";
import { useLayerDragDrop, type LayerDropPosition } from "../hooks/useLayerDragDrop.js";
import { getLayerThumbnailLocator } from "../serialization/index.js";
import type { Layer } from "../types/index.js";

/** Width of the column beside the canvas, in px. */
export const SIMPLE_SIDEBAR_WIDTH = 300;

const isRunning = (binding: LayerWorkflowBinding | undefined): boolean =>
  binding?.status === "queued" || binding?.status === "generating";

interface SimpleLayerRowProps {
  layer: Layer;
  active: boolean;
  generated: boolean;
  generating: boolean;
  dropPosition: LayerDropPosition | null;
  onSelect: (layerId: string) => void;
  onToggleVisibility: (layerId: string) => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>, layerId: string) => void;
  onDragOver: (event: React.DragEvent<HTMLDivElement>, layerId: string) => void;
  onDragEnd: () => void;
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
  onTouchDrag: (event: React.PointerEvent<Element>, layerId: string) => void;
}

const SimpleLayerRow = memo(function SimpleLayerRow({
  layer,
  active,
  generated,
  generating,
  dropPosition,
  onSelect,
  onToggleVisibility,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
  onTouchDrag
}: SimpleLayerRowProps) {
  const { t } = useTranslation();
  const image = getLayerThumbnailLocator(layer);
  const hidden = layer.visible === false;
  const visibilityLabel = hidden
    ? t("i18n-next4.sketch.simple.showLayer", { name: layer.name })
    : t("i18n-next4.sketch.simple.hideLayer", { name: layer.name });

  const rowClass = [
    "sketch-simple__layer",
    "nt-sketch-simple-layer",
    active ? "nt-sketch-simple-layer--active" : "",
    dropPosition === "before" ? "nt-sketch-simple-layer--drop-before" : "",
    dropPosition === "after" ? "nt-sketch-simple-layer--drop-after" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <SelectableListItem
      className={rowClass}
      data-testid="sketch-simple-layer"
      data-sketch-layer-id={layer.id}
      selected={active}
      aria-label={layer.name}
      onClick={() => onSelect(layer.id)}
      draggable
      onDragStart={(event) => onDragStart(event, layer.id)}
      onDragOver={(event) => onDragOver(event, layer.id)}
      onDragEnd={onDragEnd}
      onDrop={onDrop}
      paddingX={SPACING.sm}
      paddingY={SPACING.sm}
      gap={SPACING.md}
    >
      <Box
        component="span"
        className="nt-sketch-simple-layer__grip"
        onPointerDown={(event) => onTouchDrag(event, layer.id)}
        onPointerMove={(event) => onTouchDrag(event, layer.id)}
        onPointerUp={(event) => onTouchDrag(event, layer.id)}
        onPointerCancel={(event) => onTouchDrag(event, layer.id)}
        onLostPointerCapture={(event) => onTouchDrag(event, layer.id)}
      >
        <DragIndicatorIcon size="sm" tone="muted" />
      </Box>
      <Box
        className={
          hidden
            ? "nt-sketch-simple-layer__thumb nt-sketch-simple-layer__thumb--hidden"
            : "nt-sketch-simple-layer__thumb"
        }
      >
        {image && (
          <ResponsiveImage
            locator={image}
            thumbnail
            alt=""
            fit="contain"
            draggable={false}
            className="nt-sketch-simple-layer__thumb-img"
          />
        )}
        {generating && <MagicGenerationFill borderRadius={BORDER_RADIUS.md} />}
      </Box>
      <Text
        size="normal"
        weight={500}
        truncate
        color={hidden ? "secondary" : undefined}
        className="nt-sketch-simple-layer__name"
      >
        {layer.name}
      </Text>
      {generated && (
        <AutoAwesomeIcon
          aria-label={t("i18n-next4.sketch.simple.generatedLayer")}
          size="sm"
          className="nt-sketch-simple-layer__gen-icon"
        />
      )}
      <ToolbarIconButton
        icon={hidden ? <VisibilityOffIcon /> : <VisibilityIcon />}
        tooltip={visibilityLabel}
        ariaLabel={visibilityLabel}
        nodrag={false}
        onClick={(event: React.MouseEvent) => {
          event.stopPropagation();
          onToggleVisibility(layer.id);
        }}
      />
    </SelectableListItem>
  );
});

interface LayerPromptCardProps {
  layer: Layer;
  binding: LayerWorkflowBinding;
  /** Omitted where Expert mode is unavailable (the mobile layout). */
  onOpenExpert?: () => void;
}

/** The active layer's prompt with one button to generate it again. */
const LayerPromptCard = memo(function LayerPromptCard({
  layer,
  binding,
  onOpenExpert
}: LayerPromptCardProps) {
  const { t } = useTranslation();
  const patchBinding = useSketchSessionStore((s) => s.patchBinding);
  const { directGeneration } = useSketchSlots();
  const workflowBound = !binding.kind || binding.kind === "workflow";
  const running = isRunning(binding);
  const prompt = binding.prompt ?? "";

  const blocker = getDirectGenBlocker(binding);

  return (
    <FlexColumn
      className="sketch-simple__prompt nt-sketch-simple-prompt"
      data-testid="sketch-simple-prompt"
      gap={SPACING.md}
    >
      <FlexRow align="center" gap={SPACING.xs} className="nt-sketch-simple-prompt__header">
        <AutoAwesomeIcon size="sm" />
        <Text size="small" weight={600} color="inherit">
          {t("i18n-next4.sketch.simple.layerPrompt")}
        </Text>
      </FlexRow>
      {workflowBound ? (
        <>
          <Caption color="secondary">
            {t("i18n-next4.sketch.simple.workflowLayer", { name: layer.name })}
          </Caption>
          {onOpenExpert && (
            <EditorButton size="small" variant="outlined" onClick={onOpenExpert}>
              {t("i18n-next4.sketch.simple.openInExpert")}
            </EditorButton>
          )}
        </>
      ) : (
        <>
          <TextArea
            value={prompt}
            onChange={(value) => patchBinding(layer.id, { prompt: value })}
            placeholder={t("screens4_25.sketch.directGen.promptPlaceholder")}
            aria-label={t("screens4_25.sketch.directGen.promptLabel")}
            minRows={2}
            maxRows={8}
          />
          {running ? (
            <EditorButton
              size="small"
              variant="text"
              color="inherit"
              onClick={() => directGeneration?.cancel(layer.id)}
            >
              {t("screens4_25.sketch.directGen.cancel")}
            </EditorButton>
          ) : (
            <EditorButton
              size="small"
              variant="contained"
              startIcon={<RefreshIcon />}
              disabled={!directGeneration || blocker !== null}
              disabledReason={blocker ? t(blocker.labelKey) : undefined}
              onClick={() => void directGeneration?.start(layer.id)}
              data-testid="sketch-simple-regenerate"
            >
              {binding.currentAssetId
                ? t("i18n-next4.sketch.simple.regenerateLayer")
                : t("i18n-next4.sketch.simple.generateLayer")}
            </EditorButton>
          )}
          {binding.status === "failed" && (
            <Caption color="error">
              {t("screens4_25.sketch.directGen.generationFailed")}
            </Caption>
          )}
        </>
      )}
    </FlexColumn>
  );
});

export interface SimpleSketchSidebarProps {
  onToggleVisibility: (layerId: string) => void;
  onReorderLayers: (fromIndex: number, toIndex: number) => void;
  onAddLayer: () => void;
  /** Opens Expert mode. Omit it where Expert mode is unavailable. */
  onOpenExpert?: () => void;
  /** Fill a bottom sheet instead of drawing a fixed-width column. */
  sheet?: boolean;
}

export const SimpleSketchSidebar = memo(function SimpleSketchSidebar({
  onToggleVisibility,
  onReorderLayers,
  onAddLayer,
  onOpenExpert,
  sheet = false
}: SimpleSketchSidebarProps) {
  const { t } = useTranslation();
  const layers = useSketchStore((s) => s.document.layers);
  const activeLayerId = useSketchStore((s) => s.document.activeLayerId);
  const setActiveLayer = useSketchStore((s) => s.setActiveLayer);
  const panelsHidden = useSketchStore((s) => s.panelsHidden);
  const bindings = useSketchSessionStore((s) => s.bindings);
  const { dropTarget, layerListRef, onDragStart, onDragOver, onDragEnd, onDrop, onTouchDrag } =
    useLayerDragDrop(layers, onReorderLayers);

  // Topmost first, as the canvas stacks them. Groups are Expert-mode
  // structure, so their children list flat here.
  const rows = useMemo(
    () => layers.filter((layer) => layer.type !== "group").reverse(),
    [layers]
  );
  const activeLayer = rows.find((layer) => layer.id === activeLayerId);
  const activeBinding = activeLayerId ? bindings[activeLayerId] : undefined;
  const handleSelect = useCallback(
    (layerId: string) => setActiveLayer(layerId),
    [setActiveLayer]
  );
  if (panelsHidden && !sheet) {
    return null;
  }

  return (
    <FlexColumn
      className={
        sheet
          ? "sketch-simple__sidebar nt-sketch-simple-sidebar nt-sketch-simple-sidebar--sheet"
          : "sketch-simple__sidebar nt-sketch-simple-sidebar"
      }
      data-testid="sketch-simple-sidebar"
      gap={0}
    >
      <ScrollArea className="nt-sketch-simple-sidebar__scroll">
        <FlexColumn gap={SPACING.lg} className="nt-sketch-simple-sidebar__content">
          <FlexRow align="center" justify="space-between">
            <Text size="small" weight={600} color="secondary" className="nt-sketch-simple-sidebar__eyebrow">
              {t("i18n-next4.sketch.layers")}
            </Text>
            <ToolbarIconButton
              icon={<AddIcon />}
              tooltip={t("i18n-next4.sketch.simple.newLayer")}
              ariaLabel={t("i18n-next4.sketch.simple.newLayer")}
              nodrag={false}
              onClick={onAddLayer}
              data-testid="sketch-simple-add-layer"
            />
          </FlexRow>
          <FlexColumn
            ref={layerListRef}
            gap={SPACING.md}
            role="list"
            aria-label={t("i18n-next4.sketch.layers")}
          >
            {rows.map((layer) => (
              <Box key={layer.id} role="listitem">
                <SimpleLayerRow
                  layer={layer}
                  active={layer.id === activeLayerId}
                  generated={bindings[layer.id] !== undefined}
                  generating={isRunning(bindings[layer.id])}
                  dropPosition={dropTarget?.layerId === layer.id ? dropTarget.position : null}
                  onSelect={handleSelect}
                  onToggleVisibility={onToggleVisibility}
                  onDragStart={onDragStart}
                  onDragOver={onDragOver}
                  onDragEnd={onDragEnd}
                  onDrop={onDrop}
                  onTouchDrag={onTouchDrag}
                />
              </Box>
            ))}
          </FlexColumn>
          {activeLayer && activeBinding && (
            <LayerPromptCard
              layer={activeLayer}
              binding={activeBinding}
              onOpenExpert={onOpenExpert}
            />
          )}
        </FlexColumn>
      </ScrollArea>
    </FlexColumn>
  );
});
