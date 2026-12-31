/**
 * CopyButton
 *
 * A standardized copy-to-clipboard button with visual feedback.
 * Shows a checkmark on successful copy and an error icon on failure.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <CopyButton
 *   value="Text to copy"
 *   tooltip="Copy prompt"
 * />
 */

import { useState, useCallback, useRef, useEffect, memo, forwardRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { CheckIcon, CloseOutlinedIcon, ContentCopyIcon } from "../icons.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { isString } from "../utils/typePredicates.js";

const copyText = (text: string): Promise<void> => navigator.clipboard.writeText(text);
const FEEDBACK_TIMEOUT = 2000;

export interface CopyButtonProps {
  /**
   * The value to copy to clipboard
   */
  value: unknown;
  writeClipboard?: (text: string) => Promise<unknown>;
  /**
   * Tooltip text when not copied
   * @default "Copy"
   */
  tooltip?: string;
  /**
   * Tooltip placement
   * @default "bottom"
   */
  tooltipPlacement?:
    | "top"
    | "bottom"
    | "left"
    | "right"
    | "bottom-end"
    | "bottom-start"
    | "left-end"
    | "left-start"
    | "right-end"
    | "right-start"
    | "top-end"
    | "top-start";
  /**
   * Button size
   * @default "small"
   */
  buttonSize?: "small" | "medium" | "large";
  /**
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
  /**
   * Callback when copy succeeds
   */
  onCopySuccess?: () => void;
  /**
   * Callback when copy fails
   */
  onCopyError?: (error: Error) => void;
  /**
   * Whether the button is disabled
   */
  disabled?: boolean;
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Inline styles
   */
  style?: CSSProperties;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

export const CopyButton = memo(
  forwardRef<HTMLButtonElement, CopyButtonProps>((props, ref) => {
    const {
      value,
      writeClipboard = copyText,
      tooltip,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      nodrag = true,
      onCopySuccess,
      onCopyError,
      disabled = false,
      className,
      style,
      tabIndex = 0
    } = props;

    const { t } = useTranslation();
    const defaultTooltip = t("i18n-next85.uiPrimitives.copy");
    const [state, setState] = useState<"idle" | "copied" | "error">("idle");
    const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
      return () => {
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
        }
      };
    }, []);

    const handleCopy = useCallback(() => {
      if (disabled) {
        return;
      }

      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }

      const textToCopy =
        isString(value) ? value : JSON.stringify(value, null, 2);

      if (!textToCopy || textToCopy.trim().length === 0) {
        setState("error");
        timeoutRef.current = setTimeout(() => setState("idle"), FEEDBACK_TIMEOUT);
        return;
      }

      writeClipboard(textToCopy)
        .then(() => {
          setState("copied");
          onCopySuccess?.();
          timeoutRef.current = setTimeout(
            () => setState("idle"),
            FEEDBACK_TIMEOUT
          );
        })
        .catch((_err: Error) => {
          setState("error");
          onCopyError?.(_err);
          timeoutRef.current = setTimeout(
            () => setState("idle"),
            FEEDBACK_TIMEOUT
          );
        });
    }, [value, disabled, writeClipboard, onCopySuccess, onCopyError]);

    const tooltipText =
      state === "error"
        ? t("i18n-next85.uiPrimitives.nothingToCopy")
        : state === "copied"
          ? t("i18n-next85.uiPrimitives.copied")
          : tooltip ?? defaultTooltip;

    const iconSize =
      buttonSize === "small"
        ? "sm"
        : buttonSize === "medium"
          ? "md"
          : "lg";

    return (
      <Tooltip
        title={tooltipText}
        enterDelay={TOOLTIP_ENTER_DELAY}
        enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
        placement={tooltipPlacement}
      >
        <span className="nt-action-icon-btn-wrap">
          <button
            ref={ref}
            type="button"
            tabIndex={disabled ? -1 : tabIndex}
            aria-label={tooltipText}
            className={cn(
              "nt-action-icon-btn",
              `nt-action-icon-btn--size-${buttonSize}`,
              "copy-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            style={style}
            onClick={handleCopy}
            disabled={disabled}
          >
            {state === "error" ? (
              <CloseOutlinedIcon tone="error" size={iconSize} />
            ) : state === "copied" ? (
              <CheckIcon tone="success" size={iconSize} />
            ) : (
              <ContentCopyIcon size={iconSize} />
            )}
          </button>
        </span>
      </Tooltip>
    );
  })
);

CopyButton.displayName = "CopyButton";
