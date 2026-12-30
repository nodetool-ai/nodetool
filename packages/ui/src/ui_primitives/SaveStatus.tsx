/**
 * SaveStatus
 *
 * The save readout of a document bar, with one vocabulary for every document
 * type: "Saved", "Saving…", "Unsaved changes", "Not saved" (with Retry) and
 * "Read only". It draws `SaveState`, so the dot colours match the status bars.
 *
 * @example
 * <SaveStatus state={saving ? "saving" : dirty ? "dirty" : "saved"} />
 * <SaveStatus state="error" onRetry={save} />
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";

import { Box } from "./Box.js";
import { EditorButton } from "../editor_ui/EditorButton.js";
import { SaveState } from "./StatusBar.js";
import { getSpacingPx, SPACING } from "./spacing.js";
import { TYPOGRAPHY } from "./tokens.js";

export type SaveStatusValue =
  | "saved"
  | "saving"
  | "dirty"
  | "error"
  | "readOnly";

export interface SaveStatusProps {
  state: SaveStatusValue;
  /** Shown as a Retry button beside "Not saved". */
  onRetry?: () => void;
  /**
   * Keep only the dot, labelled for screen readers. The document bar sets
   * this when it runs out of width.
   */
  compact?: boolean;
  className?: string;
}

/** The states a document passes through on every edit. */
const STEADY_STATES = ["dirty", "saving", "saved"] as const;

const SaveStatusInternal: React.FC<SaveStatusProps> = ({
  state,
  onRetry,
  compact = false,
  className
}) => {
  const { t } = useTranslation();
  const steadyLabels: Record<(typeof STEADY_STATES)[number], string> = {
    dirty: t("i18n-next103.saveState.dirty"),
    saving: t("i18n-next103.saveState.saving"),
    saved: t("i18n-next103.saveState.saved")
  };

  if (state === "readOnly") {
    return (
      <Box
        component="span"
        className={className}
        sx={{
          ...TYPOGRAPHY.sans.caption,
          color: "text.secondary",
          whiteSpace: "nowrap",
          flexShrink: 0
        }}
      >
        {t("i18n-next103.saveStatus.readOnly")}
      </Box>
    );
  }

  return (
    <Box
      className={className}
      role="status"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: SPACING.sm,
        minWidth: 0,
        flexShrink: 0
      }}
    >
      {compact || state === "error" ? (
        <SaveState
          state={state}
          showLabel={!compact}
          labels={{ error: t("i18n-next103.saveStatus.notSaved") }}
        />
      ) : (
        // The label changes width as a document saves ("Unsaved changes",
        // "Saving…", "Saved"), which moved every control after it under the
        // pointer (study 26). Hidden copies of all three share the label's
        // grid cell, so the cell keeps the widest one's width.
        <Box sx={{ display: "inline-grid", flexShrink: 0 }}>
          <Box sx={{ gridArea: "1 / 1" }}>
            <SaveState state={state} />
          </Box>
          {STEADY_STATES.map((value) => (
            // The text comes from CSS `content`, so it takes up width without
            // being read or matched as a second copy of the status.
            <Box
              key={value}
              aria-hidden
              data-save-placeholder={value}
              sx={{
                gridArea: "1 / 1",
                visibility: "hidden",
                display: "inline-flex",
                alignItems: "center",
                gap: SPACING.xs,
                "&::before": {
                  content: '""',
                  width: getSpacingPx(SPACING.md),
                  flexShrink: 0
                },
                "&::after": {
                  content: "attr(data-label)",
                  ...TYPOGRAPHY.sans.caption,
                  whiteSpace: "nowrap"
                }
              }}
              data-label={steadyLabels[value]}
            />
          ))}
        </Box>
      )}
      {state === "error" && onRetry && (
        <EditorButton density="compact" variant="text" onClick={onRetry}>
          {t("i18n-next103.saveStatus.retry")}
        </EditorButton>
      )}
    </Box>
  );
};

export const SaveStatus = memo(SaveStatusInternal);
SaveStatus.displayName = "SaveStatus";
