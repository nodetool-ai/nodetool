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

import { forwardRef, memo, useEffect, useImperativeHandle, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Box as MuiBox } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { type CssVarStyle, hasEmotionClassName, joinClassNames } from "./Box.js";
import { CopyButton } from "./CopyButton.js";
import { SPACING } from "./spacing.js";
import { BORDER_RADIUS, TYPOGRAPHY } from "./tokens.js";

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
  sx?: SxProps<Theme>;
}

/** Type for one log line: mono, wrapping long messages. */
export const LOG_LINE_STYLE = {
  ...TYPOGRAPHY.mono.code,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere"
} as const;

/** Theme colour (CSS variable) for a log level. */
export const logLevelColor = (theme: Theme, level: LogLevel = "info"): string => {
  switch (level) {
    case "error":
      return theme.vars.palette.error.main;
    case "warning":
      return theme.vars.palette.warning.main;
    case "success":
      return theme.vars.palette.success.main;
    case "debug":
      return theme.vars.palette.text.disabled;
    default:
      return theme.vars.palette.text.secondary;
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
      sx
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

    const inner = (
      <>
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
      </>
    );

    if (sx !== undefined || hasEmotionClassName(className)) {
      return (
        <MuiBox
          ref={innerRef}
          role="log"
          className={className}
          sx={[
            (theme) => ({
              position: "relative",
              border: `1px solid ${theme.vars.palette.divider}`,
              borderRadius: BORDER_RADIUS.sm,
              backgroundColor: theme.vars.palette.action.hover,
              padding: theme.spacing(SPACING.md, SPACING.lg),
              maxHeight,
              overflow: "auto"
            }),
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
        >
          {inner}
        </MuiBox>
      );
    }

    const style: CssVarStyle | undefined =
      maxHeight !== "220px" ? { "--nt-log-view-max-height": maxHeight } : undefined;

    return (
      <div
        ref={innerRef}
        role="log"
        className={joinClassNames("nt-log-view", className)}
        style={style}
      >
        {inner}
      </div>
    );
  }
);

export const LogView = memo(LogViewInternal);
LogView.displayName = "LogView";
