import { memo, type CSSProperties } from "react";
import { Box, cn } from "@nodetool-ai/ui";
import type { ScriptSpeaker } from "./ScriptStore.js";

export interface ScriptSpeakerAvatarProps {
  speaker: ScriptSpeaker | null;
  /** Diameter in px. */
  size: number;
}

/** The ring and fill every portrait shares; `image` replaces the initial. */
const ScriptSpeakerAvatarInner = ({
  speaker,
  size
}: ScriptSpeakerAvatarProps) => {
  const color = speaker?.color ?? "var(--nt-color-action-disabled)";
  const initial = speaker?.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <Box
      aria-hidden
      className={cn(
        "nt-script-speaker-avatar",
        size >= 40 && "nt-script-speaker-avatar--lg"
      )}
      style={
        {
          width: size,
          height: size,
          "--nt-script-avatar-color": color
        } as CSSProperties
      }
    >
      {initial}
    </Box>
  );
};

export const ScriptSpeakerAvatar = memo(ScriptSpeakerAvatarInner);

export default ScriptSpeakerAvatar;
