/**
 * Opt-in canvas keyboard bindings and roving tabStop management.
 */

import {
  type FocusEvent,
  type KeyboardEvent,
  useCallback,
  useMemo,
  useState
} from "react";
import { sortPaintOrder } from "@nodetool-ai/canvas-core/layout";
import {
  buildStageMoveItems,
  computeResizeRect,
  computeStageDragPositions,
  exceedsMaxCommitItems,
  planStageDrag,
  resolveItemResizeConfig,
  resolveVisibleItems,
  StageLimitError
} from "./geometry.js";
import {
  asElement,
  hasInteractiveOptOut,
  isActivatableNativeControl,
  isInsideViewport
} from "./interactive.js";
import type {
  ItemResizeConfig,
  StageItem,
  StageKeyboardOptions
} from "./types.js";

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

export function useStageKeyboard(options: StageKeyboardOptions): {
  readonly tabStop: string | undefined;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  focusItem(id: string): void;
} {
  const {
    port,
    stage,
    specs: explicitSpecs,
    bindings,
    onDeleteSelection,
    onHistory,
    onEscapeIdle,
    onActivateItem
  } = options;

  const [roving, setRoving] = useState<string | undefined>(undefined);

  const orderedItems = useMemo(
    () => sortPaintOrder(resolveVisibleItems(port.items)),
    [port.items]
  );

  const tabStop = useMemo(() => {
    if (orderedItems.length === 0) {
      return undefined;
    }
    if (roving && orderedItems.some((item) => item.id === roving)) {
      return roving;
    }
    return orderedItems[0]?.id;
  }, [orderedItems, roving]);

  const focusItem = useCallback(
    (id: string) => {
      setRoving(id);
      stage.current?.focusItem(id);
    },
    [stage]
  );

  const onFocus = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const container = event.currentTarget;
      if (!isInsideViewport(container, event.target)) {
        return;
      }
      const el = asElement(event.target);
      const tile = el?.closest<HTMLElement>("[data-stage-item-id]");
      if (!tile || !container.contains(tile)) {
        return;
      }
      const id = tile.dataset.stageItemId;
      if (id) {
        setRoving(id);
      }
    },
    []
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) {
        return;
      }
      const container = event.currentTarget;
      if (!isInsideViewport(container, event.target)) {
        return;
      }
      if (hasInteractiveOptOut(event.target, "keys", container)) {
        return;
      }

      const key = event.key;

      if (key === "Escape") {
        if (bindings.escape) {
          consume(event);
          onEscapeIdle?.();
        }
        return;
      }

      // Suppress mutating/navigation keyboard actions while a pointer or pinch
      // gesture is active so keyboard commits cannot race with an active gesture.
      if (stage.current?.isGestureActive?.()) {
        if (
          bindings.nudgeAndResize &&
          (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")
        ) {
          consume(event);
        }
        return;
      }

      if (
        bindings.history &&
        port.editable &&
        (event.metaKey || event.ctrlKey) &&
        key.toLowerCase() === "z"
      ) {
        consume(event);
        if (!port.busy) {
          onHistory?.(event.shiftKey ? "redo" : "undo");
        }
        return;
      }

      if (event.ctrlKey || event.metaKey) {
        return;
      }

      if (isActivatableNativeControl(event.target, container)) {
        return;
      }

      const targetEl = asElement(event.target);
      const tileEl = targetEl?.closest<HTMLElement>("[data-stage-item-id]");
      const focusedItemId =
        tileEl && container.contains(tileEl) ? tileEl.dataset.stageItemId : undefined;
      const focusedIndex = focusedItemId
        ? orderedItems.findIndex((item) => item.id === focusedItemId)
        : -1;

      if (
        bindings.focusNavigation &&
        orderedItems.length > 0 &&
        (key === "Home" || key === "End" || key === "PageUp" || key === "PageDown")
      ) {
        consume(event);
        const from =
          focusedIndex >= 0
            ? focusedIndex
            : orderedItems.findIndex((item) => item.id === tabStop);
        const safeFrom = from >= 0 ? from : 0;
        const nextIndex =
          key === "Home"
            ? 0
            : key === "End"
              ? orderedItems.length - 1
              : key === "PageUp"
                ? Math.max(0, safeFrom - 1)
                : Math.min(orderedItems.length - 1, safeFrom + 1);
        const target = orderedItems[nextIndex];
        if (target) {
          focusItem(target.id);
        }
        return;
      }

      if (bindings.toggleSelection && port.editable && key === " " && focusedItemId) {
        consume(event);
        if (!port.busy) {
          const next = port.selectedIds.includes(focusedItemId)
            ? port.selectedIds.filter((id) => id !== focusedItemId)
            : [...port.selectedIds, focusedItemId];
          port.onSelectionChange(next);
        }
        return;
      }

      if (
        bindings.deleteSelection &&
        port.editable &&
        (key === "Backspace" || key === "Delete") &&
        port.selectedIds.length > 0
      ) {
        consume(event);
        if (!port.busy) {
          onDeleteSelection?.();
        }
        return;
      }

      if (bindings.activate && key === "Enter") {
        const singleSelected =
          port.selectedIds.length === 1
            ? orderedItems.find((item) => item.id === port.selectedIds[0])
            : undefined;
        const target = (focusedIndex >= 0 ? orderedItems[focusedIndex] : undefined) ?? singleSelected;
        if (target) {
          consume(event);
          if (!port.busy) {
            onActivateItem?.(target.id);
          }
        }
        return;
      }

      if (
        bindings.nudgeAndResize &&
        (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")
      ) {
        consume(event);
        const unit = event.shiftKey ? 10 : 1;
        const dx = key === "ArrowLeft" ? -unit : key === "ArrowRight" ? unit : 0;
        const dy = key === "ArrowUp" ? -unit : key === "ArrowDown" ? unit : 0;

        if (!port.editable || port.selectedIds.length === 0) {
          const handle = stage.current;
          if (handle) {
            const cam = handle.getCamera();
            handle.setCamera({
              ...cam,
              x: cam.x - dx * 32,
              y: cam.y - dy * 32
            });
          }
          return;
        }

        if (port.busy) {
          return;
        }

        const activeSpecs = explicitSpecs ?? stage.current?.getSpecs?.();
        const itemsById = new Map<string, StageItem>(
          orderedItems.map((item) => [item.id, item])
        );

        if (event.altKey && port.selectedIds.length === 1) {
          const single = itemsById.get(port.selectedIds[0]);
          if (single && !single.locked && port.onCommitResize) {
            let resizeConfig: ItemResizeConfig | null;
            if (activeSpecs) {
              resizeConfig = resolveItemResizeConfig(activeSpecs.get(single.type), single);
              if (!resizeConfig || resizeConfig.handles.length === 0) {
                return;
              }
              const axis = resizeConfig.axis ?? "both";
              const allowX =
                (axis === "both" || axis === "x") &&
                resizeConfig.handles.some((h) => h.includes("e") || h.includes("w"));
              const allowY =
                (axis === "both" || axis === "y") &&
                resizeConfig.handles.some((h) => h.includes("n") || h.includes("s"));
              if ((dx !== 0 && !allowX) || (dy !== 0 && !allowY)) {
                return;
              }
            } else {
              resizeConfig = { handles: ["se"] };
            }

            const nextRect = computeResizeRect(
              single,
              "se",
              dx,
              dy,
              resizeConfig,
              event.shiftKey,
              port.limits
            );
            const unchanged =
              nextRect.x === single.x &&
              nextRect.y === single.y &&
              nextRect.width === single.width &&
              nextRect.height === single.height;
            if (!unchanged) {
              if (exceedsMaxCommitItems(1, port.limits)) {
                port.onCommitError?.(new StageLimitError(1, port.limits!.maxCommitItems!));
                return;
              }
              try {
                const res = port.onCommitResize({
                  base: single,
                  x: nextRect.x,
                  y: nextRect.y,
                  width: nextRect.width,
                  height: nextRect.height,
                  source: "keyboard"
                });
                if (res && typeof (res as PromiseLike<unknown>).then === "function") {
                  void (res as PromiseLike<unknown>).then(undefined, (err) => {
                    port.onCommitError?.(err);
                  });
                }
              } catch (err) {
                port.onCommitError?.(err);
              }
            }
          }
          return;
        }

        if (!port.onCommitMove) {
          return;
        }
        const { drag, movingIds, bases } = planStageDrag(
          orderedItems,
          port.selectedIds,
          activeSpecs
        );
        if (movingIds.length === 0) {
          return;
        }
        const positions = computeStageDragPositions(
          drag,
          movingIds,
          { x: dx, y: dy },
          port.limits
        );
        const moves = buildStageMoveItems(movingIds, bases, positions);
        if (moves.length === 0) {
          return;
        }
        if (exceedsMaxCommitItems(moves.length, port.limits)) {
          port.onCommitError?.(new StageLimitError(moves.length, port.limits!.maxCommitItems!));
          return;
        }
        try {
          const res = port.onCommitMove({
            moves,
            source: "keyboard"
          });
          if (res && typeof (res as PromiseLike<unknown>).then === "function") {
            void (res as PromiseLike<unknown>).then(undefined, (err) => {
              port.onCommitError?.(err);
            });
          }
        } catch (err) {
          port.onCommitError?.(err);
        }
      }
    },
    [
      bindings,
      explicitSpecs,
      focusItem,
      onActivateItem,
      onDeleteSelection,
      onEscapeIdle,
      onHistory,
      orderedItems,
      port,
      stage,
      tabStop
    ]
  );

  return { tabStop, onKeyDown, onFocus, focusItem };
}
