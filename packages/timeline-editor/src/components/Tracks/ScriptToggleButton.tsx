/**
 * ScriptToggleButton
 *
 * Compact toolbar affordance that turns the optional "script" feature on or
 * off. The script feature is the transcript lane (ScriptLane + header) plus the
 * TranscriptPanel sidebar, gated on the sequence-level `scriptEnabled` flag.
 *
 * - script off → "Add script" → setScriptEnabled(true)
 * - script on  → "Remove script" → setScriptEnabled(false)
 *
 * Removing is HIDE-ONLY and non-destructive: it only flips the flag and never
 * touches any clips. Mirrors AddTrackButton's styling/structure.
 */

import React, { memo, useCallback } from "react";
import "../../styles/tracksOverlays.css";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon as AddIcon, GraphicEqIcon, SubtitlesOutlinedIcon } from "@nodetool-ai/ui/icons";

import { useHasScript } from "../../hooks/useHasScript.js";
import { useTimelineStore } from "../../stores/TimelineStore.js";
import { Tooltip } from "@nodetool-ai/ui";

interface ScriptToggleButtonProps {
  /** Phone toolbar: icon only, with the label carried by the tooltip / a11y name. */
  compact?: boolean;
}

export const ScriptToggleButton: React.FC<ScriptToggleButtonProps> = memo(({ compact = false }) => {
  const hasScript = useHasScript();
  const setScriptEnabled = useTimelineStore((s) => s.setScriptEnabled);

  const handleClick = useCallback(() => {
    setScriptEnabled(!hasScript);
  }, [setScriptEnabled, hasScript]);

  const { t } = useTranslation();
  const label = t(hasScript ? "i18n-next59.script.remove" : "i18n-next59.script.add");

  return (
    <Tooltip title={label} describeChild>
      <button
        type="button"
        className="nt-timeline-toolbar-label-btn"
        data-compact={compact ? "true" : undefined}
        onClick={handleClick}
        aria-label={label}
        data-testid="script-toggle-button"
      >
        {/* Without its label a bare "+" reads as a second Add-track button, so
            the icon-only variant names the feature instead of the action. */}
        {compact ? (
          <SubtitlesOutlinedIcon
            sx={{ color: hasScript ? "primary.main" : undefined }}
          />
        ) : (
          <>
            {hasScript ? <GraphicEqIcon /> : <AddIcon />}
            <span>{label}</span>
          </>
        )}
      </button>
    </Tooltip>
  );
});

ScriptToggleButton.displayName = "ScriptToggleButton";
