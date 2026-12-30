/**
 * LogView
 *
 * Monospace log lines with a colour per level, an optional copy button and an
 * optional follow-the-tail scroll. One look for install consoles, run logs and
 * script output. Lines are plain strings (level `info`) or `{ text, level }`.
 *
 * Virtualised consoles that need their own row layout can take the line style
 * from `logLevelColor` and `LOG_LINE_STYLE` instead of rendering `LogView`.
 */

import { forwardRef, memo, useEffect, useImperativeHandle, useRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { type CssVarStyle, joinClassNames } from "./Box.js";
import { CopyButton } from "./CopyButton.js";
import { TYPOGRAPHY } from "./tokens.js";

export type LogLevel = "debug" | "info" | "success" | "warning" | "error";

export interface LogLine {
  text: string;
  level?: LogLevel;
}

export interface LogViewProps {
  lines: ReadonlyArray<string | LogLine>;
  /** Shown instead of the lines when there are none. */
  emptyText?: string;
  /** Adds a copy button (all lines, one per row) in the top right corner. */
  copyable?: boolean;
  /** Keep the view scrolled to the newest line as lines arrive. */
  autoScroll?: boolean;
  /** Scroll past this height. Any CSS length. */
  maxHeight?: string;
  className?: string;
  style?: CSSProperties;
}

/** Type for one log line: mono, wrapping long messages. */
export const LOG_LINE_STYLE = {
  ...TYPOGRAPHY.mono.code,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere"
} as const;

/** Theme colour (CSS variable) for a log level. */
export const logLevelColor = (_theme?: unknown, level: LogLevel = "info"): string => {
  switch (level) {
    case "error":
      return "var(--nt-color-error)";
    case "warning":
      return "var(--nt-color-warning)";
    case "success":
      return "var(--nt-color-success)";
    case "debug":
      return "var(--nt-color-text-disabled)";
    default:
      return "var(--nt-color-text-secondary)";
  }
};

const LogViewInternal = forwardRef<HTMLDivElement, LogViewProps>(
  function LogView(
    {
      lines,
      emptyText,
      copyable = false,
      autoScroll = false,
      maxHeight = "220px",
      className,
      style: callerStyle
    },
    ref
  ) {
    const { t } = useTranslation();
    const innerRef = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => innerRef.current as HTMLDivElement);

    useEffect(() => {
      const el = innerRef.current;
      if (autoScroll && el) {
        el.scrollTop = el.scrollHeight;
      }
    }, [autoScroll, lines]);

    const normalized = lines.map((line) =>
      typeof line === "string" ? { text: line } : line
    );
    const resolvedEmptyText =
      emptyText ?? t("i18n-next96.uiPrimitives.logView.noOutputYet");

    const style: CssVarStyle | undefined =
      maxHeight !== "220px" || callerStyle
        ? {
            ...(maxHeight !== "220px" ? { "--nt-log-view-max-height": maxHeight } : undefined),
            ...callerStyle
          }
        : undefined;

    return (
      <div
        ref={innerRef}
        role="log"
        className={joinClassNames("nt-log-view", className)}
        style={style}
      >
        {copyable && normalized.length > 0 && (
          <div className="nt-log-view__copy">
            <CopyButton
              value={normalized.map((line) => line.text).join("\n")}
            />
          </div>
        )}
        {normalized.length === 0 ? (
          <div className="nt-log-view__line nt-log-view__line--debug">
            {resolvedEmptyText}
          </div>
        ) : (
          normalized.map((line, index) => {
            const level = line.level ?? "info";
            return (
              <div
                key={index}
                data-level={level}
                className={joinClassNames(
                  "nt-log-view__line",
                  `nt-log-view__line--${level}`
                )}
              >
                {line.text}
              </div>
            );
          })
        )}
      </div>
    );
  }
);

export const LogView = memo(LogViewInternal);
LogView.displayName = "LogView";
