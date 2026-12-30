/**
 * MobileBottomSheet
 *
 * A bottom-anchored sheet for mobile viewports. Slides up from the bottom
 * edge, has rounded top corners, a drag-handle affordance, and an optional
 * header with a close button. Used to replace fixed side panels on small
 * screens where horizontal space is at a premium.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { SwipeableDrawer } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import type { SxProps, Theme } from "@mui/material/styles";
import { CloseButton } from "./CloseButton.js";
import { Text } from "./Text.js";
import { FlexRow } from "./FlexRow.js";
import { BORDER_RADIUS, shadowColor } from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";


export interface MobileBottomSheetProps {
  /** Whether the sheet is open */
  open: boolean;
  /** Close handler — invoked when the user taps the scrim, swipes down, or hits the close button */
  onClose: () => void;
  /** Open handler — required by SwipeableDrawer for swipe-to-open; we disable discovery swipe below, so this is effectively a no-op */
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

const getSx = (theme: Theme, maxHeight: string): SxProps<Theme> => ({
  "& .MuiDrawer-paper": {
    maxHeight,
    height: "auto",
    borderTopLeftRadius: BORDER_RADIUS.xxl,
    borderTopRightRadius: BORDER_RADIUS.xxl,
    backgroundColor: theme.vars.palette.background.default,
    backgroundImage: "none",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    boxShadow: `0 -8px 32px ${shadowColor(theme, 0.25)}`
  },
  "& .sheet-drag-handle": {
    display: "flex",
    justifyContent: "center",
    padding: `${getSpacingPx(SPACING.md)} 0 ${getSpacingPx(SPACING.xs)} 0`,
    flexShrink: 0,
    "&::after": {
      content: '""',
      display: "block",
      width: "40px",
      height: "4px",
      borderRadius: theme.rounded.xs,
      backgroundColor: theme.vars.palette.grey[600]
    }
  },
  "& .sheet-header": {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: getSpacingPx(SPACING.md),
    padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`,
    borderBottom: `1px solid ${theme.vars.palette.divider}`,
    flexShrink: 0
  },
  "& .sheet-header-extras": {
    flexShrink: 0,
    borderBottom: `1px solid ${theme.vars.palette.divider}`
  },
  // A column, so content that sets a height and minHeight: 0 shrinks to the
  // space the header leaves instead of running past the sheet's bottom edge.
  "& .sheet-body": {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "auto",
    WebkitOverflowScrolling: "touch"
  }
});

type MuiTouchEvent = TouchEvent & { defaultMuiPrevented?: boolean };

// SwipeableDrawer only lets a touch scroll natively when it finds a scrollable
// ancestor, and it skips every element with `overflow-x: hidden` (which
// ScrollArea sets). Content in such a container could not scroll: the drawer
// claimed the gesture and prevented the default. Touches that start inside
// scrollable body content are left to the browser. Empty areas, the handle and
// the header still swipe the sheet closed.
const startsInScrollable = (target: EventTarget, boundary: HTMLElement) => {
  let element = target instanceof Element ? target : null;
  while (element && element !== boundary.parentElement) {
    const { overflowY } = window.getComputedStyle(element);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      element.scrollHeight > element.clientHeight
    ) {
      return true;
    }
    element = element.parentElement;
  }
  return false;
};

const handleBodyTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
  if (startsInScrollable(event.target, event.currentTarget)) {
    (event.nativeEvent as MuiTouchEvent).defaultMuiPrevented = true;
  }
};

const MobileBottomSheetInternal: React.FC<MobileBottomSheetProps> = ({
  open,
  onClose,
  onOpen,
  title,
  headerExtras,
  headerActions,
  maxHeight = "80vh",
  children,
  showDragHandle = true,
  showClose = true,
  ariaLabel
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const parentLayer = useOverlayLayer();
  const portalContainer = usePortalContainerTarget();
  const overlay = useOverlayRegistration({
    open,
    kind: "sheet",
    dismissOnEscape: true,
    onDismiss: onClose
  });
  const fallbackZIndex =
    parentLayer === undefined ? undefined : parentLayer + 1;
  const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;

  const handleOpen = React.useCallback(() => {
    onOpen?.();
  }, [onOpen]);


  return (
    <OverlayLayerProvider value={effectiveZIndex}>
      <SwipeableDrawer
        anchor="bottom"
        open={open}
        onClose={onClose}
        onOpen={handleOpen}
        // Disable edge-swipe to open so it doesn't conflict with canvas gestures.
        disableSwipeToOpen
        disableDiscovery
        ModalProps={{
          keepMounted: false,
          container: portalContainer,
          disableEscapeKeyDown: overlay.managed,
          disableEnforceFocus: overlay.managed && !overlay.isTopmostModal
        }}
        SlideProps={{
          onExited: overlay.onExited
        }}
        slotProps={{
          root: {
            style:
              effectiveZIndex !== undefined
                ? { zIndex: effectiveZIndex }
                : undefined,
            onKeyDown: overlay.onKeyDown
          }
        }}
        sx={getSx(theme, maxHeight)}
        aria-label={ariaLabel}
      >
      {showDragHandle && (
        <div
          className="sheet-drag-handle"
          role="presentation"
          aria-hidden="true"
        />
      )}
      {title && (
        <FlexRow className="sheet-header" align="center">
          <Text size="big" weight={600} sx={{ lineHeight: 1.2, flex: 1, minWidth: 0 }}>
            {title}
          </Text>
          {headerActions}
          {showClose && (
            <CloseButton
              onClick={onClose}
              buttonSize="small"
              tooltip={t("i18n-next87.mobileBottomSheet.close")}
            />
          )}
        </FlexRow>
      )}
      {headerExtras && <div className="sheet-header-extras">{headerExtras}</div>}
      <div className="sheet-body" onTouchStart={handleBodyTouchStart}>
        {children}
      </div>
      </SwipeableDrawer>
    </OverlayLayerProvider>
  );
};

export const MobileBottomSheet = memo(MobileBottomSheetInternal);
