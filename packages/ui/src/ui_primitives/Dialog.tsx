/**
 * Dialog
 *
 * Modal dialog built on `@base-ui/react/dialog`, wired into
 * `OverlayStackProvider` (computed stack z-index, topmost-only Escape,
 * cooperative focus handoff) and `PortalContainerProvider`.
 *
 * @example
 * // Basic dialog
 * <Dialog
 *   open={open}
 *   onClose={handleClose}
 *   title="Dialog Title"
 * >
 *   Your content here
 * </Dialog>
 *
 * @example
 * // Dialog with action buttons
 * <Dialog
 *   open={open}
 *   onClose={handleClose}
 *   title="Confirm Action"
 *   onConfirm={handleConfirm}
 *   confirmText="Save"
 *   cancelText="Cancel"
 * >
 *   Are you sure you want to continue?
 * </Dialog>
 */

import React, {
  type CSSProperties,
  forwardRef,
  memo,
  type ReactNode,
  useCallback,
  useId,
  useMemo,
  useRef
} from "react";
import { useTranslation } from "react-i18next";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Box as MuiBox, type DialogProps as MuiDialogProps } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import {
  DialogActionButtons,
  type DialogActionButtonsProps
} from "./DialogActionButtons.js";
import { CloseButton } from "./CloseButton.js";
import { FlexRow } from "./FlexRow.js";
import { Text } from "./Text.js";
import { SPACING } from "./spacing.js";
import { isString } from "../utils/typePredicates.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";
import {
  type CssVarStyle,
  hasEmotionClassName,
  joinClassNames
} from "./Box.js";

export interface DialogProps extends Omit<MuiDialogProps, "title" | "content"> {
  /**
   * Dialog title text
   */
  title?: ReactNode;
  /**
   * Dialog content (can also be passed as children)
   */
  content?: ReactNode;
  /**
   * Whether to show action buttons
   * @default false
   */
  showActions?: boolean;
  /**
   * Callback when confirm button is clicked (enables action buttons)
   */
  onConfirm?: () => void;
  /**
   * Callback when cancel button is clicked (uses onClose if not provided)
   */
  onCancel?: () => void;
  /**
   * Text for the confirm button
   * @default "Confirm"
   */
  confirmText?: string;
  /**
   * Text for the cancel button
   * @default "Cancel"
   */
  cancelText?: string;
  /**
   * Whether the confirm action is loading
   * @default false
   */
  isLoading?: boolean;
  /**
   * Whether the confirm button is disabled
   * @default false
   */
  confirmDisabled?: boolean;
  /**
   * Whether the cancel button is disabled
   * @default false
   */
  cancelDisabled?: boolean;
  /**
   * Variant for destructive actions (delete, remove)
   * @default false
   */
  destructive?: boolean;
  /**
   * Additional props for DialogActionButtons
   */
  actionButtonsProps?: Partial<DialogActionButtonsProps>;
  /**
   * Custom action buttons rendered in a DialogActions footer.
   * Takes precedence over the built-in confirm/cancel buttons.
   */
  actions?: ReactNode;
  /**
   * Minimum width for the dialog
   * @default "400px"
   */
  minWidth?: string | number;
  /**
   * Show a close (X) button in the title bar.
   * Defaults to true when both `title` and `onClose` are provided.
   */
  showCloseButton?: boolean;
  /**
   * Extra content rendered in the title bar next to the close button.
   */
  titleActions?: ReactNode;
  /**
   * `fullscreen` fills the viewport edge to edge with no radius, border or
   * minimum width, for media viewers and reading views.
   * @default "default"
   */
  variant?: "default" | "fullscreen";
}

type SlotRecord = {
  style?: CSSProperties;
  className?: string;
  sx?: SxProps<Theme>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onExited?: (node: HTMLElement) => void;
} & Record<string, unknown>;

function isSlotObject(slot: unknown): slot is SlotRecord {
  return typeof slot === "object" && slot !== null;
}

const MAX_WIDTH_CLASS: Record<string, string> = {
  xs: "nt-dialog__popup--max-xs",
  sm: "nt-dialog__popup--max-sm",
  md: "nt-dialog__popup--max-md",
  lg: "nt-dialog__popup--max-lg",
  xl: "nt-dialog__popup--max-xl"
};

const DIALOG_CSS_VARS: CssVarStyle = {
  "--nt-dialog-backdrop-bg":
    "var(--palette-glass-backgroundDialog, var(--nt-color-action-disabled-bg))",
  "--nt-dialog-backdrop-blur": "var(--palette-glass-blur, blur(12px))"
};

type PortalContainerProp = MuiDialogProps["container"];

/**
 * Adapts `PortalContainerProvider` and MUI-style `container` props (element or
 * lazy `() => HTMLElement | null` resolver) to Base UI's `Dialog.Portal`
 * `container` prop (`HTMLElement | RefObject<HTMLElement | null>`).
 */
function useBasePortalContainer(
  explicitContainer: PortalContainerProp
): HTMLElement | React.RefObject<HTMLElement | null> | undefined {
  const contextTarget = usePortalContainerTarget();
  const resolvedTarget = explicitContainer ?? contextTarget;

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

function stripSlotStyleProps(slot: SlotRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in slot) {
    if (
      key !== "style" &&
      key !== "className" &&
      key !== "sx" &&
      key !== "onKeyDown" &&
      key !== "onExited"
    ) {
      out[key] = slot[key];
    }
  }
  return out;
}

/**
 * Standardized modal dialog component with consistent styling, optional action
 * buttons, unified overlay stacking, and portal container ownership.
 */
export const Dialog = memo(
  forwardRef<HTMLDivElement, DialogProps>(
    (
      {
        open,
        onClose,
        title,
        content,
        children,
        actions,
        showActions,
        onConfirm,
        onCancel,
        confirmText,
        cancelText,
        isLoading,
        confirmDisabled,
        cancelDisabled,
        destructive,
        actionButtonsProps,
        minWidth,
        className,
        showCloseButton,
        titleActions,
        slotProps,
        variant = "default",
        onKeyDown,
        style,
        sx,
        maxWidth = "sm",
        fullWidth = false,
        fullScreen = false,
        scroll = "paper",
        container,
        keepMounted = false,
        hideBackdrop = false,
        disableEscapeKeyDown = false,
        disableEnforceFocus = false,
        disableAutoFocus = false,
        disableRestoreFocus = false,
        disableScrollLock = false,
        PaperProps,
        BackdropProps,
        "aria-label": ariaLabel,
        "aria-labelledby": ariaLabelledBy,
        "aria-describedby": ariaDescribedBy,
        // Extract MUI-only modal/transition props so they do not leak onto DOM nodes.
        PaperComponent: _paperComponent,
        BackdropComponent: _backdropComponent,
        TransitionComponent: _transitionComponent,
        TransitionProps: _transitionProps,
        transitionDuration: _transitionDuration,
        closeAfterTransition: _closeAfterTransition,
        disablePortal: _disablePortal,
        slots: _slots,
        classes: _classes,
        onTransitionEnter: _onTransitionEnter,
        onTransitionExited: _onTransitionExited,
        ...domProps
      },
      ref
    ) => {
      const { t } = useTranslation();
      const titleId = useId();
      const popupRef = useRef<HTMLDivElement | null>(null);

      const parentLayer = useOverlayLayer();
      const portalContainer = useBasePortalContainer(container);

      const overlay = useOverlayRegistration({
        open,
        kind: "dialog",
        dismissOnEscape: !disableEscapeKeyDown && Boolean(onClose),
        onDismiss: onClose ? () => onClose({}, "escapeKeyDown") : undefined
      });

      const fallbackZIndex =
        parentLayer === undefined ? undefined : parentLayer + 1;
      const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;

      const shouldShowActions = showActions || Boolean(onConfirm);

      const handleCancel = useCallback(() => {
        if (onCancel) {
          onCancel();
        } else if (onClose) {
          onClose({}, "escapeKeyDown");
        }
      }, [onCancel, onClose]);

      const callerRoot = isSlotObject(slotProps?.root) ? slotProps.root : {};
      const callerBackdrop = isSlotObject(slotProps?.backdrop)
        ? slotProps.backdrop
        : isSlotObject(BackdropProps)
          ? BackdropProps
          : {};
      const callerPaper = isSlotObject(slotProps?.paper)
        ? slotProps.paper
        : isSlotObject(PaperProps)
          ? PaperProps
          : {};
      const callerTransition = isSlotObject(slotProps?.transition)
        ? slotProps.transition
        : {};

      const handleOpenChange = useCallback(
        (nextOpen: boolean, eventDetails: BaseDialog.Root.ChangeEventDetails) => {
          if (nextOpen) {
            return;
          }
          if (eventDetails.reason === "escape-key") {
            if (overlay.managed || disableEscapeKeyDown) {
              eventDetails.cancel();
              eventDetails.allowPropagation();
              return;
            }
            onClose?.(eventDetails.event, "escapeKeyDown");
            return;
          }
          if (eventDetails.reason === "outside-press") {
            if (overlay.managed && !overlay.isTopmost) {
              eventDetails.cancel();
              return;
            }
            onClose?.(eventDetails.event, "backdropClick");
            return;
          }
          if (eventDetails.reason === "close-press") {
            onClose?.(eventDetails.event, "escapeKeyDown");
            return;
          }
          // Modal dialogs never close on focus-out (e.g. cooperative focus handoff
          // when a higher registered popover, select, or MUI modal opens).
          if (eventDetails.reason === "focus-out") {
            eventDetails.cancel();
          }
        },
        [overlay.managed, overlay.isTopmost, disableEscapeKeyDown, onClose]
      );

      const handleOpenChangeComplete = useCallback(
        (nextOpen: boolean) => {
          if (!nextOpen) {
            if (typeof callerTransition.onExited === "function" && popupRef.current) {
              callerTransition.onExited(popupRef.current);
            }
            overlay.onExited();
          }
        },
        [callerTransition, overlay]
      );

      const handleRootKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLDivElement>) => {
          onKeyDown?.(event);
          if (typeof callerRoot.onKeyDown === "function") {
            callerRoot.onKeyDown(event);
          }
          overlay.onKeyDown(event);
        },
        [onKeyDown, callerRoot, overlay]
      );

      const dialogContent = content ?? children;
      const shouldShowCloseButton =
        showCloseButton ?? (Boolean(title) && Boolean(onClose));
      const closeAction =
        shouldShowCloseButton && onClose ? (
          <CloseButton
            onClick={() => onClose({}, "escapeKeyDown")}
            tooltip={t("i18n-next91.dialog.close")}
          />
        ) : null;
      const headerActions =
        titleActions || closeAction ? (
          <>
            {titleActions}
            {closeAction}
          </>
        ) : null;
      const titleIsString = isString(title);
      const isFullscreen = variant === "fullscreen" || fullScreen === true;

      // Cooperative focus handoff: release Base UI's focus trap while a higher
      // registered overlay (Base UI popover/select or MUI modal) owns the stack.
      const modalMode: boolean | "trap-focus" =
        (overlay.managed && !overlay.isTopmostModal) || disableEnforceFocus
          ? false
          : disableScrollLock
            ? "trap-focus"
            : true;

      const rootStyle: CssVarStyle = {
        ...DIALOG_CSS_VARS,
        ...style,
        ...callerRoot.style,
        ...(effectiveZIndex !== undefined ? { zIndex: effectiveZIndex } : undefined)
      };

      const minWidthValue =
        minWidth === undefined
          ? undefined
          : typeof minWidth === "number"
            ? `${minWidth}px`
            : minWidth;

      const popupStyle: CssVarStyle = {
        outline: "none",
        ...callerPaper.style
      };
      if (!isFullscreen && minWidthValue !== undefined) {
        popupStyle["--nt-dialog-min-width"] = minWidthValue;
      }

      const maxWidthClass = isFullscreen
        ? undefined
        : maxWidth === false
          ? "nt-dialog__popup--max-none"
          : (MAX_WIDTH_CLASS[maxWidth] ?? MAX_WIDTH_CLASS.sm);

      const rootClassName = joinClassNames(
        "nt-dialog",
        isFullscreen && "nt-dialog--fullscreen",
        "dialog",
        isFullscreen && "dialog--fullscreen",
        className,
        callerRoot.className
      );

      const rootSx = sx ?? callerRoot.sx;
      const backdropSx = callerBackdrop.sx;
      const paperSx = callerPaper.sx;

      const backdropExtraProps = stripSlotStyleProps(callerBackdrop);
      const paperExtraProps = stripSlotStyleProps(callerPaper);
      const rootExtraProps = stripSlotStyleProps(callerRoot);

      const popupUsesMui =
        paperSx !== undefined || hasEmotionClassName(callerPaper.className);
      const backdropUsesMui =
        backdropSx !== undefined || hasEmotionClassName(callerBackdrop.className);

      const dialogBody = (
        <>
          {!hideBackdrop && (
            <BaseDialog.Backdrop
              className={joinClassNames(
                !backdropUsesMui && "nt-dialog__backdrop",
                callerBackdrop.className
              )}
              style={callerBackdrop.style}
              render={
                backdropUsesMui ? (
                  <MuiBox
                    sx={[
                      {
                        position: "fixed",
                        inset: 0,
                        backgroundColor:
                          "var(--nt-dialog-backdrop-bg, var(--nt-color-action-disabled-bg))",
                        backdropFilter: "var(--nt-dialog-backdrop-blur, blur(12px))"
                      },
                      ...(Array.isArray(backdropSx)
                        ? backdropSx
                        : backdropSx
                          ? [backdropSx]
                          : [])
                    ]}
                  />
                ) : undefined
              }
              {...backdropExtraProps}
            />
          )}
          <BaseDialog.Viewport
            className={joinClassNames(
              "nt-dialog__viewport",
              scroll === "body" && "nt-dialog__viewport--scroll-body",
              isFullscreen && "nt-dialog__viewport--fullscreen"
            )}
          >
            <BaseDialog.Popup
              ref={popupRef}
              aria-modal="true"
              aria-label={ariaLabel}
              aria-labelledby={ariaLabelledBy ?? (title ? titleId : undefined)}
              aria-describedby={ariaDescribedBy}
              initialFocus={disableAutoFocus ? false : undefined}
              finalFocus={disableRestoreFocus ? false : undefined}
              className={joinClassNames(
                !popupUsesMui && "nt-dialog__popup",
                fullWidth && !isFullscreen && "nt-dialog__popup--full-width",
                maxWidthClass,
                scroll === "body" && !isFullscreen && "nt-dialog__popup--scroll-body",
                isFullscreen && "nt-dialog__popup--fullscreen",
                callerPaper.className
              )}
              style={popupStyle}
              render={
                popupUsesMui ? (
                  <MuiBox
                    sx={[
                      {
                        position: "relative",
                        display: "flex",
                        flexDirection: "column",
                        overflow: "hidden",
                        backgroundColor: "var(--nt-color-surface)",
                        color: "var(--nt-color-text)",
                        borderRadius: isFullscreen ? 0 : "var(--nt-radius-dialog)",
                        border: isFullscreen ? "none" : "1px solid var(--nt-color-divider)",
                        boxShadow: isFullscreen ? "none" : "var(--nt-shadow-xl)",
                        outline: "none",
                        ...(fullWidth && !isFullscreen ? { width: "100%" } : undefined),
                        ...(isFullscreen
                          ? { width: "100%", height: "100%" }
                          : { maxHeight: "100%" })
                      },
                      ...(Array.isArray(paperSx)
                        ? paperSx
                        : paperSx
                          ? [paperSx]
                          : [])
                    ]}
                  />
                ) : undefined
              }
              {...paperExtraProps}
            >
              <OverlayLayerProvider value={effectiveZIndex}>
                {title && (
                  <div className="nt-dialog__title dialog-title">
                    <FlexRow
                      className="dialog-title-row"
                      align="center"
                      justify="space-between"
                      gap={SPACING.md}
                      fullWidth
                    >
                      <BaseDialog.Title
                        id={titleId}
                        className="nt-dialog__title-heading"
                      >
                        {titleIsString ? (
                          <Text
                            size="big"
                            component="span"
                            className="dialog-title-text"
                          >
                            {title}
                          </Text>
                        ) : (
                          title
                        )}
                      </BaseDialog.Title>
                      {headerActions && (
                        <FlexRow align="center" gap={SPACING.micro}>
                          {headerActions}
                        </FlexRow>
                      )}
                    </FlexRow>
                  </div>
                )}
                {dialogContent && (
                  <div className="nt-dialog__content dialog-content">
                    {dialogContent}
                  </div>
                )}
                {actions && (
                  <div className="nt-dialog__actions dialog-actions">
                    {actions}
                  </div>
                )}
                {!actions && shouldShowActions && onConfirm && (
                  <DialogActionButtons
                    onConfirm={onConfirm}
                    onCancel={handleCancel}
                    confirmText={confirmText ?? t("i18n-next91.dialog.confirm")}
                    cancelText={cancelText ?? t("i18n-next91.dialog.cancel")}
                    isLoading={isLoading}
                    confirmDisabled={confirmDisabled}
                    cancelDisabled={cancelDisabled}
                    destructive={destructive}
                    {...actionButtonsProps}
                  />
                )}
              </OverlayLayerProvider>
            </BaseDialog.Popup>
          </BaseDialog.Viewport>
        </>
      );

      return (
        <BaseDialog.Root
          open={open}
          modal={modalMode}
          disablePointerDismissal={Boolean(overlay.managed && !overlay.isTopmost)}
          onOpenChange={handleOpenChange}
          onOpenChangeComplete={handleOpenChangeComplete}
        >
          <BaseDialog.Portal container={portalContainer} keepMounted={keepMounted}>
            {rootSx !== undefined ? (
              <MuiBox
                ref={ref}
                className={rootClassName}
                style={rootStyle}
                sx={rootSx}
                onKeyDown={handleRootKeyDown}
                {...domProps}
                {...rootExtraProps}
              >
                {dialogBody}
              </MuiBox>
            ) : (
              <div
                ref={ref}
                className={rootClassName}
                style={rootStyle}
                onKeyDown={handleRootKeyDown}
                {...domProps}
                {...rootExtraProps}
              >
                {dialogBody}
              </div>
            )}
          </BaseDialog.Portal>
        </BaseDialog.Root>
      );
    }
  )
);

Dialog.displayName = "Dialog";
