/**
 * CheckerDropzone
 *
 * Empty-state preview surface with a transparent-checker background.
 * Used by ContentCardBody and editing-node bodies as the "no content yet"
 * state for image / mask / 3d / video previews.
 *
 * Optional drop handling — when `onDrop` is set, the surface highlights
 * on drag-over and emits the dropped files.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { type CssVarStyle, joinClassNames } from "./Box.js";

const DEFAULT_CHECKER_SIZE = 12;

export interface CheckerDropzoneProps {
  /** Optional message rendered below the icon */
  message?: string;
  /** Optional icon rendered above the message */
  icon?: React.ReactNode;
  /** Size of each checker square in px */
  checkerSize?: number;
  /** Called when files are dropped — when set, the surface accepts drops */
  onDrop?: (files: File[]) => void;
  /** Additional content rendered in place of the default icon + message */
  children?: React.ReactNode;
  className?: string;
}

const CheckerDropzoneInner: React.FC<CheckerDropzoneProps> = ({
  message,
  icon,
  checkerSize = DEFAULT_CHECKER_SIZE,
  onDrop,
  children,
  className
}) => {
  const { t } = useTranslation();
  const [isOver, setIsOver] = useState(false);

  const handleDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!onDrop) { return; }
      e.preventDefault();
      e.stopPropagation();
      setIsOver(true);
    },
    [onDrop]
  );

  const handleDragLeave = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!onDrop) { return; }
      e.preventDefault();
      e.stopPropagation();
      setIsOver(false);
    },
    [onDrop]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!onDrop) { return; }
      e.preventDefault();
      e.stopPropagation();
      setIsOver(false);
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0) { onDrop(files); }
    },
    [onDrop]
  );

  const style: CssVarStyle | undefined =
    checkerSize !== DEFAULT_CHECKER_SIZE
      ? { "--nt-checker-size": `${checkerSize}px` }
      : undefined;

  return (
    <div
      className={joinClassNames(
        "nt-checker-dropzone",
        isOver && "nt-checker-dropzone--over",
        "checker-dropzone",
        className
      )}
      style={style}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      role={onDrop ? "button" : undefined}
      aria-label={
        onDrop
          ? message ?? t("i18n-next87.checkerDropzone.dropFilesHere")
          : undefined
      }
    >
      {children ?? (
        <>
          {icon && <span className="checker-icon">{icon}</span>}
          {message && <span className="checker-message">{message}</span>}
        </>
      )}
    </div>
  );
};

export const CheckerDropzone = memo(CheckerDropzoneInner);
CheckerDropzone.displayName = "CheckerDropzone";

export default CheckerDropzone;
