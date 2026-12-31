import { memo, type CSSProperties } from "react";
import {
  Box,
  ResponsiveImage
} from "../../components/ui_primitives";
import type { ScriptSpeaker } from "./ScriptStore";
import { useEntities } from "../../serverState/useEntities";
import type { MediaLocator } from "../../hooks/useResolvedMediaUri";
import "./ScriptSpeakerAvatar.css";

interface ScriptSpeakerAvatarProps {
  speaker: ScriptSpeaker | null;
  /** Diameter in px. */
  size: number;
}

/** The ring and fill every portrait shares; `image` replaces the initial. */
const AvatarFrame = ({
  speaker,
  size,
  image
}: ScriptSpeakerAvatarProps & { image?: MediaLocator }) => {
  const color = speaker?.color ?? "var(--nt-color-action-disabled)";
  const initial = speaker?.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <Box
      aria-hidden
      data-size={size >= 40 ? "large" : "small"}
      className="nt-web-script-speaker-avatar-frame"
      style={
        {
          "--nt-avatar-size": `${size}px`,
          "--nt-avatar-color": color
        } as CSSProperties
      }
    >
      {image ? (
        <ResponsiveImage
          locator={image}
          preferThumbnail
          alt=""
          fit="cover"
          loading="lazy"
          className="nt-web-script-speaker-avatar-c4ab3a-sx-1"
        />
      ) : (
        initial
      )}
    </Box>
  );
};

/** A speaker linked to an entity wears the entity's first reference image. */
const EntityAvatar = ({ speaker, size }: ScriptSpeakerAvatarProps) => {
  const { data: entities } = useEntities();
  const entity = entities?.find((e) => e.id === speaker?.entityId) ?? null;
  return (
    <AvatarFrame
      speaker={speaker}
      size={size}
      image={entity?.reference_images?.[0]}
    />
  );
};

/**
 * A speaker's round portrait, ringed in the speaker's colour: the linked
 * entity's first reference image, or the name's initial when the speaker
 * links no entity (or the entity has no image). Only a linked speaker reads
 * the entity library, so an unlinked cast never queries it.
 */
const ScriptSpeakerAvatar = ({ speaker, size }: ScriptSpeakerAvatarProps) =>
  speaker?.entityId ? (
    <EntityAvatar speaker={speaker} size={size} />
  ) : (
    <AvatarFrame speaker={speaker} size={size} />
  );

export default memo(ScriptSpeakerAvatar);
