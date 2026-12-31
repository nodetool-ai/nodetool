/**
 * ShimmerText
 *
 * Inline text whose brightness sweeps left to right — the "working on it"
 * treatment for status labels (Thinking…, a running tool call, a loading
 * list). Inherits font and color from its parent; the sweep brightens
 * `currentColor`, so it works on any palette color.
 */

import React, { memo } from "react";
import { joinClassNames } from "./Box.js";

export interface ShimmerTextProps
  extends React.HTMLAttributes<HTMLSpanElement> {
  children: React.ReactNode;
}

export const ShimmerText = memo<ShimmerTextProps>(
  ({ children, className, ...rest }) => (
    <span className={joinClassNames("nt-shimmer-text", className)} {...rest}>
      {children}
    </span>
  )
);

ShimmerText.displayName = "ShimmerText";

export default ShimmerText;
