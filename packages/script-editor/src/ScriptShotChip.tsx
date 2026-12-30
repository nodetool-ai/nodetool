/**
 * ScriptShotChip
 *
 * The gutter affordance for a line a storyboard shot covers: the shot's
 * keyframe still as a small thumbnail, clicking through to the board with that
 * shot selected (design §4). Falls back to the shot number while no still has
 * been rendered.
 */

import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { Shot } from "@nodetool-ai/protocol";

import {
  Box,
  Tooltip
} from "@nodetool-ai/ui";
import { ResponsiveImage, useResolvedMediaUri } from "@nodetool-ai/editor-kit/media";

interface ScriptShotChipProps {
  shot: Shot;
  onOpen: () => void;
}

const ScriptShotChipInner = ({ shot, onOpen }: ScriptShotChipProps) => {
  const { t, i18n } = useTranslation("translation", { keyPrefix: "screen_scripts_text" });
  const uri = useResolvedMediaUri(shot.keyframe, true);
  const number = new Intl.NumberFormat(i18n.resolvedLanguage).format(
    shot.index + 1
  );
  const label = t("script.shot.label", {
    number,
    slug: shot.slug ? `: ${shot.slug}` : ""
  });

  return (
    <Tooltip title={t("script.shot.openTooltip", { label })}>
      <Box
        component="button"
        type="button"
        onClick={onOpen}
        aria-label={t("script.shot.openAria", { label })}
        className="nt-script-shot-chip"
      >
        {uri ? (
          <ResponsiveImage
            src={uri}
            alt=""
            fit="cover"
            className="nt-script-shot-chip-img"
          />
        ) : (
          `#${number}`
        )}
      </Box>
    </Tooltip>
  );
};

export const ScriptShotChip = memo(ScriptShotChipInner);
ScriptShotChip.displayName = "ScriptShotChip";

export default ScriptShotChip;
