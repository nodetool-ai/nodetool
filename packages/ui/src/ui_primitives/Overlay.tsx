/**
 * Overlay Component
 *
 * A themed overlay/backdrop for modals, loading states, and focus views.
 * Provides consistent backdrop styling with optional blur and opacity.
 */

import React from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";

export interface OverlayProps extends BoxProps {
  /** Whether the overlay is visible */
  open?: boolean;
  /** Background opacity (0-1) */
  opacity?: number;
  /** Apply backdrop blur */
  blur?: number;
  /** Click handler (usually for closing) */
  onClose?: () => void;
  /** Center children within the overlay */
  centered?: boolean;
  /** Z-index layer */
  zIndex?: number;
}

/**
 * Overlay - A themed backdrop/overlay component
 */
export const Overlay: React.FC<OverlayProps> = ({
  open = true,
  opacity = 0.5,
  blur,
  onClose,
  centered = false,
  zIndex = 1300,
  sx,
  className,
  style,
  component,
  children,
  ...rest
}) => {
  if (!open) {
    return null;
  }

  const inner = children ? (
    <div onClick={(e) => e.stopPropagation()}>{children}</div>
  ) : null;

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return (
      <MuiBox
        {...(component ? { component } : undefined)}
        onClick={onClose}
        className={className}
        style={style}
        sx={[
          {
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: `rgba(0, 0, 0, ${opacity})`,
            backdropFilter: blur ? `blur(${blur}px)` : undefined,
            zIndex,
            display: centered ? "flex" : undefined,
            alignItems: centered ? "center" : undefined,
            justifyContent: centered ? "center" : undefined
          },
          ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
        ]}
        {...rest}
      >
        {inner}
      </MuiBox>
    );
  }

  const mergedStyle: CssVarStyle = {
    ...(opacity !== 0.5 ? { "--nt-overlay-opacity": String(opacity) } : undefined),
    ...(blur ? { "--nt-overlay-blur": `blur(${blur}px)` } : undefined),
    ...(zIndex !== 1300 ? { "--nt-overlay-z": String(zIndex) } : undefined),
    ...style
  };

  return React.createElement(
    component ?? "div",
    {
      onClick: onClose,
      className: joinClassNames(
        "nt-overlay",
        centered && "nt-overlay--centered",
        className
      ),
      style: Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
      ...rest
    },
    inner
  );
};

Overlay.displayName = "Overlay";
