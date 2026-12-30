/** @jsxImportSource @emotion/react */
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
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { MOTION, BORDER_RADIUS, reducedMotion } from "./tokens.js";
import { dropZoneOutline } from "./DropZone.js";

const DEFAULT_CHECKER_SIZE = 12;

const styles = (theme: Theme, checkerSize: number, isOver: boolean) =>
  css({
    position: "relative",
    width: "100%",
    height: "100%",
    minHeight: 80,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing(0.5),
    borderRadius: BORDER_RADIUS.sm,
    color: theme.vars.palette.text.secondary,
    fontFamily: theme.fontFamily1,
    fontSize: theme.fontSizeSmall,
    textAlign: "center",
    overflow: "hidden",
    // CSS-only checker pattern using two layered gradients
    backgroundColor: theme.vars.palette.c_overlay_subtle,
    backgroundImage: `
      linear-gradient(45deg, color-mix(in srgb, ${theme.vars.palette.c_overlay_subtle} 35%, transparent) 25%, transparent 25%),
      linear-gradient(-45deg, color-mix(in srgb, ${theme.vars.palette.c_overlay_subtle} 35%, transparent) 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, color-mix(in srgb, ${theme.vars.palette.c_overlay_subtle} 35%, transparent) 75%),
      linear-gradient(-45deg, transparent 75%, color-mix(in srgb, ${theme.vars.palette.c_overlay_subtle} 35%, transparent) 75%)
    `,
    backgroundSize: `${checkerSize * 2}px ${checkerSize * 2}px`,
    backgroundPosition: [
      `0 0`,
      `0 ${checkerSize}px`,
      `${checkerSize}px -${checkerSize}px`,
      `-${checkerSize}px 0px`
    ].join(", "),
    transition: `${MOTION.shadow}, ${MOTION.border}`,
    ...reducedMotion({ transition: MOTION.none }),
    ...(isOver
      ? dropZoneOutline(theme, "over")
      : { outline: "1px solid transparent", outlineOffset: 0 }),
    ".checker-icon": {
      opacity: 0.55,
      "& svg": {
        fontSize: "1.5em",
        display: "block"
      }
    },
    ".checker-message": {
      opacity: 0.85,
      userSelect: "none"
    }
  });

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
  const theme = useTheme();
  const { t } = useTranslation();
  const [isOver, setIsOver] = useState(false);

  const handleDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!onDrop) {return;}
      e.preventDefault();
      e.stopPropagation();
      setIsOver(true);
    },
    [onDrop]
  );

  const handleDragLeave = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!onDrop) {return;}
      e.preventDefault();
      e.stopPropagation();
      setIsOver(false);
    },
    [onDrop]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!onDrop) {return;}
      e.preventDefault();
      e.stopPropagation();
      setIsOver(false);
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0) {onDrop(files);}
    },
    [onDrop]
  );

  return (
    <div
      css={styles(theme, checkerSize, isOver)}
      className={`checker-dropzone ${className ?? ""}`}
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
