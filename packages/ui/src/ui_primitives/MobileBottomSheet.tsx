/**
 * MobileBottomSheet
 *
 * A bottom-anchored sheet for mobile viewports built on `@base-ui/react/dialog`,
 * wired into `OverlayStackProvider` and `PortalContainerProvider`. Slides up
 * from the bottom edge, has rounded top corners, a drag-handle affordance with
 * touch swipe-to-dismiss, and an optional header with a close button.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { CloseButton } from "./CloseButton.js";
import type { CssVarStyle } from "./Box.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";

export interface MobileBottomSheetProps {
  /** Whether the sheet is open */
  open: boolean;
  /** Close handler — invoked when the user taps the scrim, swipes down, presses Escape, or hits the close button */
  onClose: () => void;
  /** Kept for caller compatibility; edge-swipe to open is disabled so it never conflicts with canvas gestures */
  onOpen?: () => void;
  /** Optional title shown in the header row. If omitted, no header is rendered (sheet has just the drag handle and content). */
  title?: React.ReactNode;
  /** Optional secondary row under the title (e.g. a tab rail) */
  headerExtras?: React.ReactNode;
  /** Optional actions in the title row, before the close button (e.g. a create button) */
  headerActions?: React.ReactNode;
  /** Max height of the sheet. Accepts any CSS size value. */
  maxHeight?: string;
  /** Content rendered in the scrollable body area. */
  children: React.ReactNode;
  /** Set to false to hide the drag handle at the top */
  showDragHandle?: boolean;
  /** Set to false to hide the close button in the header row */
  showClose?: boolean;
  /** Optional ARIA label applied to the sheet container for screen readers */
  ariaLabel?: string;
}

const SWIPE_CLOSE_THRESHOLD_PX = 80;

// Touches that start inside scrollable body content are left to the browser.
// Empty areas, the drag handle, and the header claim vertical swipes so
// dragging down dismisses the sheet without rubber-banding the page behind it.
const startsInScrollable = (
  target: EventTarget | null,
  boundary: HTMLElement
): boolean => {
  let element = target instanceof Element ? target : null;
  while (element && element !== boundary) {
    if (element.scrollHeight > element.clientHeight) {
      const { overflowY } = window.getComputedStyle(element);
      if (
        overflowY === "auto" ||
        overflowY === "scroll" ||
        element.classList.contains("nt-scroll-area") ||
        element.classList.contains("nt-scroll-area__viewport")
      ) {
        return true;
      }
    }
    element = element.parentElement;
  }
  return false;
};

function useBasePortalContainer():
  | HTMLElement
  | React.RefObject<HTMLElement | null>
  | undefined {
  const resolvedTarget = usePortalContainerTarget();

  const lazyRef = useMemo<React.RefObject<HTMLElement | null> | null>(() => {
    if (typeof resolvedTarget !== "function") {
      return null;
    }
    return {
      get current() {
        const node = resolvedTarget();
        return node instanceof HTMLElement ? node : null;
      }
    };
  }, [resolvedTarget]);

  if (lazyRef) {
    return lazyRef;
  }
  return resolvedTarget instanceof HTMLElement ? resolvedTarget : undefined;
}

const MobileBottomSheetInternal: React.FC<MobileBottomSheetProps> = ({
  open,
  onClose,
  onOpen: _onOpen,
  title,
  headerExtras,
  headerActions,
  maxHeight = "80vh",
  children,
  showDragHandle = true,
  showClose = true,
  ariaLabel
}) => {
  const { t } = useTranslation();
  const titleId = useId();
  const [popupEl, setPopupEl] = useState<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const parentLayer = useOverlayLayer();
  const portalContainer = useBasePortalContainer();
  const overlay = useOverlayRegistration({
    open,
    kind: "sheet",
    dismissOnEscape: true,
    onDismiss: onClose
  });
  const fallbackZIndex =
    parentLayer === undefined ? undefined : parentLayer + 1;
  const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;

  useEffect(() => {
    if (!popupEl) {
      return;
    }
    let dragging = false;
    let startY = 0;
    let deltaY = 0;

    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        return;
      }
      if (startsInScrollable(event.target, popupEl)) {
        dragging = false;
        return;
      }
      dragging = true;
      startY = event.touches[0].clientY;
      deltaY = 0;
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!dragging || event.touches.length !== 1) {
        return;
      }
      deltaY = event.touches[0].clientY - startY;
      event.preventDefault();
      if (deltaY > 0) {
        popupEl.style.transition = "none";
        popupEl.style.transform = `translateY(${deltaY}px)`;
      } else {
        popupEl.style.transform = "";
      }
    };

    const finishDrag = (event: TouchEvent) => {
      if (!dragging) {
        return;
      }
      dragging = false;
      popupEl.style.transition = "";
      popupEl.style.transform = "";
      if (event.type === "touchend" && deltaY >= SWIPE_CLOSE_THRESHOLD_PX) {
        onCloseRef.current();
      }
    };

    popupEl.addEventListener("touchstart", handleTouchStart, { passive: true });
    popupEl.addEventListener("touchmove", handleTouchMove, { passive: false });
    popupEl.addEventListener("touchend", finishDrag, { passive: true });
    popupEl.addEventListener("touchcancel", finishDrag, { passive: true });

    return () => {
      popupEl.removeEventListener("touchstart", handleTouchStart);
      popupEl.removeEventListener("touchmove", handleTouchMove);
      popupEl.removeEventListener("touchend", finishDrag);
      popupEl.removeEventListener("touchcancel", finishDrag);
    };
  }, [popupEl]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean, eventDetails: BaseDialog.Root.ChangeEventDetails) => {
      if (nextOpen) {
        return;
      }
      if (eventDetails.reason === "escape-key") {
        if (overlay.managed) {
          eventDetails.cancel();
          eventDetails.allowPropagation();
          return;
        }
        onClose();
        return;
      }
      if (eventDetails.reason === "outside-press") {
        if (overlay.managed && !overlay.isTopmost) {
          eventDetails.cancel();
          return;
        }
        onClose();
        return;
      }
      if (eventDetails.reason === "close-press") {
        onClose();
        return;
      }
      if (eventDetails.reason === "focus-out") {
        eventDetails.cancel();
      }
    },
    [overlay.managed, overlay.isTopmost, onClose]
  );

  const handleOpenChangeComplete = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        overlay.onExited();
      }
    },
    [overlay]
  );

  const modalMode = overlay.managed && !overlay.isTopmostModal ? false : true;

  const rootStyle: React.CSSProperties | undefined =
    effectiveZIndex !== undefined ? { zIndex: effectiveZIndex } : undefined;

  const popupStyle: CssVarStyle | undefined =
    maxHeight !== "80vh"
      ? { "--nt-bottom-sheet-max-height": maxHeight }
      : undefined;

  return (
    <BaseDialog.Root
      open={open}
      modal={modalMode}
      disablePointerDismissal={Boolean(overlay.managed && !overlay.isTopmost)}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={handleOpenChangeComplete}
    >
      <BaseDialog.Portal container={portalContainer} keepMounted={false}>
        <div
          className="nt-bottom-sheet"
          style={rootStyle}
          onKeyDown={overlay.onKeyDown}
        >
          <BaseDialog.Backdrop className="nt-bottom-sheet__backdrop" />
          <BaseDialog.Viewport className="nt-bottom-sheet__viewport">
            <BaseDialog.Popup
              ref={setPopupEl}
              role="dialog"
              aria-modal="true"
              aria-label={ariaLabel}
              aria-labelledby={
                ariaLabel ? undefined : title ? titleId : undefined
              }
              className="nt-bottom-sheet__popup"
              style={popupStyle}
            >
              <OverlayLayerProvider value={effectiveZIndex}>
                {showDragHandle && (
                  <div
                    className="nt-bottom-sheet__drag-handle sheet-drag-handle"
                    role="presentation"
                    aria-hidden="true"
                  />
                )}
                {title && (
                  <div className="nt-bottom-sheet__header sheet-header">
                    <BaseDialog.Title
                      id={titleId}
                      className="nt-bottom-sheet__title"
                    >
                      {title}
                    </BaseDialog.Title>
                    {headerActions}
                    {showClose && (
                      <CloseButton
                        onClick={onClose}
                        buttonSize="small"
                        tooltip={t("i18n-next87.mobileBottomSheet.close")}
                      />
                    )}
                  </div>
                )}
                {headerExtras && (
                  <div className="nt-bottom-sheet__header-extras sheet-header-extras">
                    {headerExtras}
                  </div>
                )}
                <div className="nt-bottom-sheet__body sheet-body">
                  {children}
                </div>
              </OverlayLayerProvider>
            </BaseDialog.Popup>
          </BaseDialog.Viewport>
        </div>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
};

export const MobileBottomSheet = memo(MobileBottomSheetInternal);
MobileBottomSheet.displayName = "MobileBottomSheet";
