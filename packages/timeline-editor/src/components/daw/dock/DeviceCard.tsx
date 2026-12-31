/**
 * One device in the DAW device chain: a title bar (reorder grip, enable
 * switch, collapse, remove) over the device's own surface. Collapsed, the card
 * narrows to a strip with the title running vertically, the way a DAW folds a
 * device it is not editing.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DeleteOutlineIcon,
  DragIndicatorIcon,
  ExpandLessIcon,
  ExpandMoreIcon,
  PowerSettingsNewIcon
} from "@nodetool-ai/ui/icons";

import {
  ToolbarIconButton,
  Tooltip,
  TruncatedText
} from "@nodetool-ai/ui";
import "../../../styles/dawWorkspace.css";

/** Drag payload of a device being reordered: its index in the chain. */
export const DEVICE_DRAG_MIME = "application/x-nodetool-device-index";

export interface DeviceCardProps {
  title: string;
  /** Short kind label under the title, e.g. "Instrument" or "Audio effect". */
  kind?: string;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Omit for a device that cannot be switched off (the instrument). */
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  onRemove?: () => void;
  /** Position among the reorderable devices; omit for a fixed device. */
  index?: number;
  onMove?: (from: number, to: number) => void;
  /** Width of the expanded card: px, or any CSS width. */
  width?: number | string;
  /**
   * `row` (the default) sits in a horizontal rack at the rack's height and
   * scrolls its body. `stack` fills the width of a vertical rack at the
   * device's natural height, and folds to its header when collapsed.
   */
  layout?: "row" | "stack";
  testId?: string;
  children: React.ReactNode;
}

export const DeviceCard: React.FC<DeviceCardProps> = memo(
  ({
    title,
    kind,
    collapsed,
    onToggleCollapsed,
    enabled,
    onEnabledChange,
    onRemove,
    index,
    onMove,
    width = "max-content",
    layout = "row",
    testId,
    children
  }) => {
    const { t } = useTranslation();
    const [dragOver, setDragOver] = useState<"left" | "right" | null>(null);
    const [dragging, setDragging] = useState(false);
    const reorderable = index !== undefined && onMove !== undefined;

    const handleDragStart = useCallback(
      (e: React.DragEvent<HTMLDivElement>) => {
        if (index === undefined) return;
        e.dataTransfer.setData(DEVICE_DRAG_MIME, String(index));
        e.dataTransfer.effectAllowed = "move";
        setDragging(true);
      },
      [index]
    );
    const handleDragEnd = useCallback(() => {
      setDragging(false);
      setDragOver(null);
    }, []);
    const handleDragOver = useCallback(
      (e: React.DragEvent<HTMLDivElement>) => {
        if (!reorderable || !e.dataTransfer.types.includes(DEVICE_DRAG_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const rect = e.currentTarget.getBoundingClientRect();
        setDragOver(e.clientX - rect.left < rect.width / 2 ? "left" : "right");
      },
      [reorderable]
    );
    const handleDragLeave = useCallback(() => setDragOver(null), []);
    const handleDrop = useCallback(
      (e: React.DragEvent<HTMLDivElement>) => {
        setDragOver(null);
        if (index === undefined || !onMove) return;
        const raw = e.dataTransfer.getData(DEVICE_DRAG_MIME);
        if (!raw) return;
        e.preventDefault();
        const from = Number.parseInt(raw, 10);
        if (Number.isNaN(from) || from === index) return;
        const rect = e.currentTarget.getBoundingClientRect();
        let to = e.clientX - rect.left < rect.width / 2 ? index : index + 1;
        if (from < to) to -= 1;
        if (to !== from) onMove(from, to);
      },
      [index, onMove]
    );
    const handleGripKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (index === undefined || !onMove || !e.altKey) return;
        const delta = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (delta === 0) return;
        e.preventDefault();
        onMove(index, index + delta);
      },
      [index, onMove]
    );

    const disabled = enabled === false;
    const stacked = layout === "stack";
    const cssWidth = typeof width === "number" ? `${width}px` : width;
    const cardStyle =
      stacked || collapsed
        ? undefined
        : ({ "--nt-timeline-device-card-width": cssWidth } as React.CSSProperties);

    const grip = reorderable ? (
      <Tooltip title={t("i18n-next77.deviceCard.reorderTooltip")}>
        <div
          className="device-card__grip"
          draggable
          role="button"
          tabIndex={0}
          aria-label={t("i18n-next77.deviceCard.reorderAria", { title })}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onKeyDown={handleGripKeyDown}
        >
          <DragIndicatorIcon fontSize="small" />
        </div>
      </Tooltip>
    ) : null;

    const power =
      enabled !== undefined && onEnabledChange ? (
        <ToolbarIconButton
          icon={<PowerSettingsNewIcon fontSize="small" />}
          tooltip={enabled ? t("i18n-next77.deviceCard.turnOff", { title }) : t("i18n-next77.deviceCard.turnOn", { title })}
          aria-label={t("i18n-next77.deviceCard.turnOn", { title })}
          aria-pressed={enabled}
          active={enabled}
          onClick={() => onEnabledChange(!enabled)}
          size="small"
        />
      ) : null;

    const collapse = (
      <ToolbarIconButton
        icon={
          stacked ? (
            collapsed ? <ExpandMoreIcon fontSize="small" /> : <ExpandLessIcon fontSize="small" />
          ) : collapsed ? (
            <ChevronRightIcon fontSize="small" />
          ) : (
            <ChevronLeftIcon fontSize="small" />
          )
        }
        tooltip={collapsed ? t("i18n-next77.deviceCard.expand", { title }) : t("i18n-next77.deviceCard.collapse", { title })}
        aria-label={collapsed ? t("i18n-next77.deviceCard.expand", { title }) : t("i18n-next77.deviceCard.collapse", { title })}
        aria-expanded={!collapsed}
        onClick={onToggleCollapsed}
        size="small"
      />
    );

    return (
      <div
        className="nt-timeline-device-card"
        style={cardStyle}
        data-testid={testId}
        data-collapsed={collapsed}
        data-layout={layout}
        data-disabled={disabled ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        data-drag-over={dragOver ?? undefined}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {collapsed && !stacked ? (
          <div className="device-card__header">
            {collapse}
            {power}
            <button type="button" className="device-card__vertical-title" onClick={onToggleCollapsed}>
              {title}
            </button>
            {grip}
          </div>
        ) : (
          <>
            <div className="device-card__header">
              {grip}
              {power}
              <div className="device-card__label">
                <TruncatedText className="device-card__title">{title}</TruncatedText>
                {kind && <span className="device-card__kind">{kind}</span>}
              </div>
              <span className="device-card__spacer" />
              {onRemove && (
                <ToolbarIconButton
                  icon={<DeleteOutlineIcon fontSize="small" />}
                  tooltip={t("i18n-next77.deviceCard.remove", { title })}
                  aria-label={t("i18n-next77.deviceCard.remove", { title })}
                  onClick={onRemove}
                  size="small"
                />
              )}
              {collapse}
            </div>
            {!collapsed && <div className="device-card__body">{children}</div>}
          </>
        )}
      </div>
    );
  }
);

DeviceCard.displayName = "DeviceCard";
