/**
 * UploadButton
 *
 * A standardized upload button with file input handling.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <UploadButton onFileSelect={handleFiles} tooltip="Upload files" />
 */

import React, { memo, forwardRef, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { CloudUploadIcon, FileUploadIcon, UploadIcon } from "../icons.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface UploadButtonProps {
  /**
   * Callback when files are selected
   */
  onFileSelect: (files: File[]) => void;
  /**
   * Tooltip text
   * @default "Upload"
   */
  tooltip?: string;
  /**
   * Button label (renders as text button when provided)
   */
  label?: string;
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
   * Icon variant
   * @default "upload"
   */
  iconVariant?: "upload" | "file" | "cloud";
  /**
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
  /**
   * Whether the button is disabled
   */
  disabled?: boolean;
  /**
   * Whether to allow multiple file selection
   * @default true
   */
  multiple?: boolean;
  /**
   * Accepted file types (e.g., "image/*", ".pdf")
   */
  accept?: string;
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Inline style overrides
   */
  style?: React.CSSProperties;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

export const UploadButton = memo(
  forwardRef<HTMLButtonElement, UploadButtonProps>(
    (
      {
        onFileSelect,
        tooltip,
        label,
        tooltipPlacement = "bottom",
        buttonSize = "small",
        iconVariant = "upload",
        nodrag = true,
        disabled = false,
        multiple = true,
        accept,
        className,
        style,
        tabIndex = 0
      },
      ref
    ) => {
      const { t } = useTranslation();
      const fileInputRef = useRef<HTMLInputElement>(null);
      const tooltipText = tooltip ?? t("i18n-next87.uploadButton.upload");

      const handleClick = useCallback(() => {
        fileInputRef.current?.click();
      }, []);

      const handleFileChange = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) {
            onFileSelect(files);
          }
          // Reset input so same file can be selected again
          if (fileInputRef.current) {
            fileInputRef.current.value = "";
          }
        },
        [onFileSelect]
      );

      const Icon =
        iconVariant === "file"
          ? FileUploadIcon
          : iconVariant === "cloud"
            ? CloudUploadIcon
            : UploadIcon;

      const iconSize =
        buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";
      const content = <Icon size={iconSize} />;

      const fileInput = (
        <input
          ref={fileInputRef}
          type="file"
          hidden
          multiple={multiple}
          accept={accept}
          onChange={handleFileChange}
        />
      );

      return (
        <>
          {fileInput}
          {label ? (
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
                  className={cn(
                    "nt-action-text-btn",
                    `nt-action-text-btn--size-${buttonSize}`,
                    "upload-button",
                    nodrag && editorClassNames.nodrag,
                    className
                  )}
                  style={style}
                  onClick={handleClick}
                  disabled={disabled}
                >
                  <span className="nt-action-text-btn-icon">{content}</span>
                  {label}
                </button>
              </span>
            </Tooltip>
          ) : (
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
                  className={cn(
                    "nt-action-icon-btn",
                    `nt-action-icon-btn--size-${buttonSize}`,
                    "nt-action-icon-btn--primary-hover",
                    "upload-button",
                    nodrag && editorClassNames.nodrag,
                    className
                  )}
                  style={style}
                  onClick={handleClick}
                  disabled={disabled}
                  aria-label={tooltipText}
                >
                  {content}
                </button>
              </span>
            </Tooltip>
          )}
        </>
      );
    }
  )
);

UploadButton.displayName = "UploadButton";
