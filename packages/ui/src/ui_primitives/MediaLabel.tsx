/**
 * MediaLabel
 *
 * A small readout on top of an image, video or thumbnail: dimensions,
 * duration, a format tag. White mono caption on the standard scrim
 * (`c_scrim`, which stays dark in both themes, DESIGN.md "Scrims & Surface
 * Overlays"). With `corner` it pins itself to that corner of the nearest
 * positioned ancestor and ignores pointer events so the media stays usable.
 *
 * @example
 * <MediaLabel corner="bottom-right">{width} × {height}</MediaLabel>
 */

import React, { forwardRef } from "react";
import { joinClassNames, type BoxProps } from "./Box.js";

export type MediaLabelCorner =
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface MediaLabelProps extends BoxProps {
  /** Pin to a corner of the positioned parent. Without it the label flows inline. */
  corner?: MediaLabelCorner;
}

export const MediaLabel = forwardRef<HTMLSpanElement, MediaLabelProps>(
  ({ corner, className, component, children, ...props }, ref) =>
    React.createElement(
      component ?? "span",
      {
        ref,
        className: joinClassNames(
          "nt-media-label",
          corner && `nt-media-label--${corner}`,
          className
        ),
        ...props
      },
      children
    )
);

MediaLabel.displayName = "MediaLabel";
