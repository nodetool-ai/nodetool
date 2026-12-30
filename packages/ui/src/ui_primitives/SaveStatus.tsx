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

import { cn } from "../editor_ui/editorUtils.js";
import { EditorButton } from "../editor_ui/EditorButton.js";
import { SaveState } from "./StatusBar.js";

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
      <span className={cn("nt-save-status--readonly", className)}>
        {t("i18n-next103.saveStatus.readOnly")}
      </span>
    );
  }

  return (
    <div className={cn("nt-save-status", className)} role="status">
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
        <div className="nt-save-status__grid">
          <div className="nt-save-status__cell">
            <SaveState state={state} />
          </div>
          {STEADY_STATES.map((value) => (
            // The text comes from CSS `content`, so it takes up width without
            // being read or matched as a second copy of the status.
            <div
              key={value}
              aria-hidden="true"
              data-save-placeholder={value}
              className="nt-save-status__placeholder"
              data-label={steadyLabels[value]}
            />
          ))}
        </div>
      )}
      {state === "error" && onRetry && (
        <EditorButton density="compact" variant="text" onClick={onRetry}>
          {t("i18n-next103.saveStatus.retry")}
        </EditorButton>
      )}
    </div>
  );
};

export const SaveStatus = memo(SaveStatusInternal);
SaveStatus.displayName = "SaveStatus";
