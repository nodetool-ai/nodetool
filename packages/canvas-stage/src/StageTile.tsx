/**
 * Memoized item tile renderer with autoHeight registration and resize handles.
 */

import { type CSSProperties, type ReactElement, memo, useCallback } from "react";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import type { ItemResizeConfig, ItemSpec, StageItem, StageLabels } from "./types.js";
import { extractDataColor } from "./stageGestureTypes.js";

export interface StageTileProps {
  readonly item: StageItem;
  readonly absoluteRect: Rect;
  readonly spec: ItemSpec<never> | undefined;
  readonly selected: boolean;
  readonly focused: boolean;
  readonly editable: boolean;
  readonly showResizeHandles: boolean;
  readonly resizeConfig: ItemResizeConfig | null;
  readonly isPreviewing: boolean;
  readonly isTabStop: boolean;
  readonly zoom: number;
  readonly labels: StageLabels;
  readonly registerAutoHeight: (id: string, el: HTMLElement | null) => void;
}

export const StageTile = memo(function StageTile(props: StageTileProps): ReactElement {
  const {
    item,
    absoluteRect,
    spec,
    selected,
    focused,
    editable,
    showResizeHandles,
    resizeConfig,
    isPreviewing,
    isTabStop,
    zoom,
    labels,
    registerAutoHeight
  } = props;

  const autoHeight = Boolean(spec?.autoHeight);
  const refCallback = useCallback(
    (el: HTMLElement | null) => {
      if (autoHeight) {
        registerAutoHeight(item.id, el);
      } else {
        registerAutoHeight(item.id, null);
      }
    },
    [autoHeight, item.id, registerAutoHeight]
  );

  const style: CSSProperties = autoHeight
    ? {
        transform: `translate(${absoluteRect.x}px, ${absoluteRect.y}px)`,
        width: absoluteRect.width,
        height: "auto",
        minHeight: spec?.minHeight ?? resizeConfig?.min?.height
      }
    : {
        transform: `translate(${absoluteRect.x}px, ${absoluteRect.y}px)`,
        width: absoluteRect.width,
        height: absoluteRect.height
      };

  const accessibleLabel = spec?.getAccessibleLabel
    ? spec.getAccessibleLabel(item as StageItem<never>, labels)
    : labels.itemKinds[item.type] ?? undefined;

  const dataColor = extractDataColor(item.data);

  return (
    <article
      ref={refCallback}
      className="nt-stage-tile"
      data-stage-item-id={item.id}
      data-kind={item.type}
      data-selected={selected || undefined}
      data-locked={item.locked || undefined}
      data-color={dataColor}
      style={style}
      tabIndex={isTabStop ? 0 : -1}
      aria-label={accessibleLabel || undefined}
      aria-description={selected ? labels.selected : undefined}
    >
      {spec?.render({
        item: item as StageItem<never>,
        absoluteRect,
        selected,
        focused,
        editable,
        isPreviewing,
        zoom
      })}
      {showResizeHandles &&
        resizeConfig &&
        resizeConfig.handles.map((handle) => (
          <span
            key={handle}
            className={`nt-stage-handle nt-stage-handle-${handle}`}
            data-stage-resize-handle={handle}
            data-resize={handle}
            title={labels.resize}
            aria-label={`${labels.resize} ${handle}`}
          />
        ))}
    </article>
  );
});
