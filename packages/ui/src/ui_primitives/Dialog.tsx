/**
 * Dialog
 *
 * Modal dialog built on `@base-ui/react/dialog`, wired into
 * `OverlayStackProvider` (computed stack z-index, topmost-only Escape,
 * cooperative focus handoff) and `PortalContainerProvider`.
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
import { type CssVarStyle, joinClassNames } from "./Box.js";

export type DialogSlotRecord = {
  style?: CSSProperties;
  className?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onExited?: (node: HTMLElement) => void;
} & Record<string, unknown>;

export interface DialogSlotProps {
  root?: DialogSlotRecord;
  paper?: DialogSlotRecord;
  backdrop?: DialogSlotRecord;
  transition?: DialogSlotRecord;
}

export type DialogPortalContainer = Element | (() => Element | null) | null;

export type DialogCloseEvent =
  | React.SyntheticEvent
  | Event
  | Record<string, unknown>;

export interface DialogProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title" | "content"> {
  /** Whether the dialog is open */
  open: boolean;
  /** Callback when the dialog requests close */
  onClose?: (event: DialogCloseEvent, reason: "backdropClick" | "escapeKeyDown") => void;
  /** Dialog title text */
  title?: ReactNode;
  /** Dialog content (can also be passed as children) */
  content?: ReactNode;
  /** Whether to show action buttons @default false */
  showActions?: boolean;
  /** Callback when confirm button is clicked (enables action buttons) */
  onConfirm?: () => void;
  /** Callback when cancel button is clicked (uses onClose if not provided) */
  onCancel?: () => void;
  /** Text for the confirm button @default "Confirm" */
  confirmText?: string;
  /** Text for the cancel button @default "Cancel" */
  cancelText?: string;
  /** Whether the confirm action is loading @default false */
  isLoading?: boolean;
  /** Whether the confirm button is disabled @default false */
  confirmDisabled?: boolean;
  /** Whether the cancel button is disabled @default false */
  cancelDisabled?: boolean;
  /** Variant for destructive actions (delete, remove) @default false */
  destructive?: boolean;
  /** Additional props for DialogActionButtons */
  actionButtonsProps?: Partial<DialogActionButtonsProps>;
  /**
   * Custom action buttons rendered in a DialogActions footer.
   * Takes precedence over the built-in confirm/cancel buttons.
   */
  actions?: ReactNode;
  /** Minimum width for the dialog @default "400px" */
  minWidth?: string | number;
  /**
   * Show a close (X) button in the title bar.
   * Defaults to true when both `title` and `onClose` are provided.
   */
  showCloseButton?: boolean;
  /** Extra content rendered in the title bar next to the close button. */
  titleActions?: ReactNode;
  /**
   * `fullscreen` fills the viewport edge to edge with no radius, border or
   * minimum width, for media viewers and reading views.
   * @default "default"
   */
  variant?: "default" | "fullscreen";
  /** Maximum dialog width breakpoint, or `false` to remove max-width */
  maxWidth?: "xs" | "sm" | "md" | "lg" | "xl" | false;
  /** Stretch dialog to its maxWidth */
  fullWidth?: boolean;
  /** Fill the viewport */
  fullScreen?: boolean;
  /** Scroll container */
  scroll?: "body" | "paper";
  /** Portal container override */
  container?: DialogPortalContainer;
  keepMounted?: boolean;
  hideBackdrop?: boolean;
  disableEscapeKeyDown?: boolean;
  disableEnforceFocus?: boolean;
  disableAutoFocus?: boolean;
  disableRestoreFocus?: boolean;
  disableScrollLock?: boolean;
  /** Additional class name for the dialog surface (paper/popup) */
  paperClassName?: string;
  /** Additional class name for the dialog backdrop */
  backdropClassName?: string;
  slotProps?: DialogSlotProps;
  PaperProps?: DialogSlotRecord;
  BackdropProps?: DialogSlotRecord;
  /** Legacy compatibility props stripped before DOM */
  disablePortal?: boolean;
  closeAfterTransition?: boolean;
  transitionDuration?: number | { appear?: number; enter?: number; exit?: number };
}

const EMPTY_SLOT: DialogSlotRecord = {};

function isSlotObject(slot: unknown): slot is DialogSlotRecord {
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

/**
 * Adapts `PortalContainerProvider` and `container` props (element or lazy
 * `() => Element | null` resolver) to Base UI's `Dialog.Portal` `container`
 * prop (`HTMLElement | RefObject<HTMLElement | null>`).
 */
function useBasePortalContainer(
  explicitContainer: DialogPortalContainer | undefined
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

function stripSlotStyleProps(slot: DialogSlotRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in slot) {
    if (
      key !== "style" &&
      key !== "className" &&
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
        paperClassName,
        backdropClassName,
        showCloseButton,
        titleActions,
        slotProps,
        variant = "default",
        onKeyDown,
        style,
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
        transitionDuration: _transitionDuration,
        closeAfterTransition: _closeAfterTransition,
        disablePortal: _disablePortal,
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

      const callerRoot = isSlotObject(slotProps?.root) ? slotProps.root : EMPTY_SLOT;
      const callerBackdrop = isSlotObject(slotProps?.backdrop)
        ? slotProps.backdrop
        : isSlotObject(BackdropProps)
          ? BackdropProps
          : EMPTY_SLOT;
      const callerPaper = isSlotObject(slotProps?.paper)
        ? slotProps.paper
        : isSlotObject(PaperProps)
          ? PaperProps
          : EMPTY_SLOT;
      const callerTransition = isSlotObject(slotProps?.transition)
        ? slotProps.transition
        : EMPTY_SLOT;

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
          // when a higher registered popover, select, or modal opens).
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
      // registered overlay owns the stack.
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

      const backdropExtraProps = stripSlotStyleProps(callerBackdrop);
      const paperExtraProps = stripSlotStyleProps(callerPaper);
      const rootExtraProps = stripSlotStyleProps(callerRoot);

      return (
        <BaseDialog.Root
          open={open}
          modal={modalMode}
          disablePointerDismissal={Boolean(overlay.managed && !overlay.isTopmost)}
          onOpenChange={handleOpenChange}
          onOpenChangeComplete={handleOpenChangeComplete}
        >
          <BaseDialog.Portal container={portalContainer} keepMounted={keepMounted}>
            <div
              ref={ref}
              className={rootClassName}
              style={rootStyle}
              onKeyDown={handleRootKeyDown}
              {...domProps}
              {...rootExtraProps}
            >
              {!hideBackdrop && (
                <BaseDialog.Backdrop
                  className={joinClassNames(
                    "nt-dialog__backdrop",
                    backdropClassName,
                    callerBackdrop.className
                  )}
                  style={callerBackdrop.style}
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
                    "nt-dialog__popup",
                    fullWidth && !isFullscreen && "nt-dialog__popup--full-width",
                    maxWidthClass,
                    scroll === "body" && !isFullscreen && "nt-dialog__popup--scroll-body",
                    isFullscreen && "nt-dialog__popup--fullscreen",
                    paperClassName,
                    callerPaper.className
                  )}
                  style={popupStyle}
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
            </div>
          </BaseDialog.Portal>
        </BaseDialog.Root>
      );
    }
  )
);

Dialog.displayName = "Dialog";
