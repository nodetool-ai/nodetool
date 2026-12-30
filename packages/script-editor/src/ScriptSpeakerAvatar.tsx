import { memo } from "react";
import {
  Box,

  BORDER_RADIUS,
  FONT_WEIGHT,
  TYPOGRAPHY
} from "@nodetool-ai/ui";
import type { ScriptSpeaker } from "./ScriptStore.js";

interface ScriptSpeakerAvatarProps {
  speaker: ScriptSpeaker | null;
  /** Diameter in px. */
  size: number;
}

/** The ring and fill every portrait shares; `image` replaces the initial. */
const ScriptSpeakerAvatar = ({
  speaker,
  size
}: ScriptSpeakerAvatarProps) => {
  const color = speaker?.color ?? "var(--palette-action-disabled)";
  const initial = speaker?.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <Box
      aria-hidden
      sx={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: BORDER_RADIUS.circle,
        border: "2px solid",
        borderColor: color,
        overflow: "hidden",
        display: "grid",
        placeItems: "center",
        backgroundColor: `color-mix(in srgb, ${color} 18%, transparent)`,
        color,
        ...(size >= 40 ? TYPOGRAPHY.sans.title : TYPOGRAPHY.sans.label),
        fontWeight: FONT_WEIGHT.semibold
      }}
    >
      {initial}
    </Box>
  );
};

export default memo(ScriptSpeakerAvatar);
