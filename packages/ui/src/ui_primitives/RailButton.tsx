/**
 * RailButton
 *
 * A destination in a vertical navigation rail: an icon above a short visible
 * label. The label is the button's name, so it needs no tooltip and nobody
 * hovers icon by icon to find a destination. A rail keeps one item selected.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <RailButton
 *   icon={<ForumOutlinedIcon />}
 *   label="Chats"
 *   active={view === "chats"}
 *   onClick={() => open("chats")}
 * />
 */

import React, { forwardRef, memo } from "react";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface RailButtonProps {
  /** The destination's icon. */
  icon: React.ReactNode;
  /** Short visible label under the icon. It is also the accessible name. */
  label: string;
  /** The destination is the one in view. Sets `aria-pressed`. */
  active?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** @default 0 */
  tabIndex?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const RailButton = memo(
  forwardRef<HTMLButtonElement, RailButtonProps>(
    (
      {
        icon,
        label,
        active = false,
        onClick,
        tabIndex = 0,
        className,
        style
      },
      ref
    ) => (
      <button
        ref={ref}
        type="button"
        // Equal to the visible label; selectors and study scripts read it.
        aria-label={label}
        aria-pressed={active}
        tabIndex={tabIndex}
        onClick={onClick}
        style={style}
        className={cn(
          "nt-rail-btn",
          active && "nt-rail-btn--active",
          "rail-button",
          editorClassNames.nodrag,
          active && "active",
          className
        )}
      >
        <span className="nt-rail-btn-icon rail-button-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="nt-rail-btn-label rail-button-label">
          {label}
        </span>
      </button>
    )
  )
);

RailButton.displayName = "RailButton";
