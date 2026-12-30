/**
 * AutomationMenuButton — the pop-up buttons of the automation header row: a
 * compact button that shows the current choice and opens a menu of entries,
 * grouped when they carry a group. It draws on a fill (the mode select) or in
 * a text color (the parameter select).
 */

import React, { memo, useCallback, useRef, useState } from "react";
import "../../../styles/automation.css";
import { useTheme } from "@nodetool-ai/ui/legacy";
import { UnfoldMoreIcon } from "@nodetool-ai/ui/icons";

import {
  ContextMenu,
  MenuItemPrimitive
} from "@nodetool-ai/ui";

export interface AutomationMenuEntry {
  key: string;
  label: string;
  /** Entries with the same group sit under one heading. */
  group?: string;
  /** Marks an entry that has content, such as a lane with points. */
  dot?: boolean;
  disabled?: boolean;
}

export type AutomationMenuTone =
  /** Neutral fill, disabled text. */
  | { kind: "neutral" }
  /** Filled with a theme role. */
  | { kind: "fill"; role: "success" | "warning" | "secondary" | "error" }
  /** Plain button, the label in this CSS color. */
  | { kind: "text"; color: string }
  /** Neutral button, a small dot in this CSS color before the label. */
  | { kind: "indicator"; color: string }
  /** An icon button; the label is its tooltip and accessible name. */
  | { kind: "icon"; icon: React.ReactNode };

interface Props {
  /** The text on the button. */
  label: string;
  /** The key of the current entry. */
  value: string;
  entries: readonly AutomationMenuEntry[];
  onSelect: (key: string) => void;
  tone: AutomationMenuTone;
  ariaLabel: string;
  testId: string;
  disabled?: boolean;
  /** A dot before the label, as on an entry with content. */
  dot?: boolean;
  /** Grow to fill the row. */
  grow?: boolean;
}

export const AutomationMenuButton: React.FC<Props> = memo(
  ({ label, value, entries, onSelect, tone, ariaLabel, testId, disabled, dot, grow = false }) => {
    const theme = useTheme();
    const buttonRef = useRef<HTMLButtonElement>(null);
    const [position, setPosition] = useState<{ x: number; y: number } | null>(null);

    const open = useCallback(() => {
      const rect = buttonRef.current?.getBoundingClientRect();
      setPosition({ x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
    }, []);
    const close = useCallback(() => setPosition(null), []);
    const anyDot = entries.some((entry) => entry.dot);

    const buttonStyle: React.CSSProperties | undefined =
      tone.kind === "fill"
        ? ({
            "--nt-timeline-auto-bg": theme.vars.palette[tone.role].main,
            "--nt-timeline-auto-fg": theme.vars.palette[tone.role].contrastText
          } as React.CSSProperties)
        : tone.kind === "text"
          ? ({ "--nt-timeline-auto-color": tone.color } as React.CSSProperties)
          : undefined;

    return (
      <>
        <button
          ref={buttonRef}
          type="button"
          className="nt-timeline-automation-menu-btn"
          data-tone={tone.kind}
          data-grow={grow ? "true" : undefined}
          style={buttonStyle}
          disabled={disabled}
          onClick={open}
          aria-label={ariaLabel}
          title={tone.kind === "icon" ? label : undefined}
          aria-haspopup="menu"
          aria-expanded={position !== null}
          data-testid={testId}
        >
          {tone.kind === "icon" ? (
            tone.icon
          ) : (
            <>
              {tone.kind === "indicator" ? (
                <span
                  className="nt-timeline-automation-dot"
                  data-visible="true"
                  style={{ "--nt-timeline-dot-color": tone.color } as React.CSSProperties}
                  aria-hidden="true"
                />
              ) : (
                dot && (
                  <span
                    className="nt-timeline-automation-dot"
                    data-visible="true"
                    style={
                      tone.kind === "text"
                        ? ({ "--nt-timeline-dot-color": tone.color } as React.CSSProperties)
                        : undefined
                    }
                    aria-hidden="true"
                  />
                )
              )}
              <span className="label">{label}</span>
              <UnfoldMoreIcon />
            </>
          )}
        </button>
        <ContextMenu open={position !== null} position={position} onClose={close} maxHeight="60vh">
          {entries.flatMap((entry, index) => {
            const previous = entries[index - 1];
            const heading = entry.group !== undefined && entry.group !== previous?.group;
            const item = (
              <MenuItemPrimitive
                key={entry.key}
                label={entry.label}
                icon={
                  anyDot ? (
                    <span
                      className="nt-timeline-automation-dot"
                      data-visible={entry.dot === true ? "true" : undefined}
                      aria-hidden="true"
                    />
                  ) : undefined
                }
                checkable="radio"
                checked={entry.key === value}
                disabled={entry.disabled}
                onClick={() => {
                  close();
                  onSelect(entry.key);
                }}
              />
            );
            return heading
              ? [
                  <MenuItemPrimitive
                    key={`group:${entry.group}`}
                    label={entry.group as string}
                    disabled
                    dividerBefore={index > 0}
                  />,
                  item
                ]
              : [item];
          })}
        </ContextMenu>
      </>
    );
  }
);

AutomationMenuButton.displayName = "AutomationMenuButton";
