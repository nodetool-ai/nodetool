import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Handle, Position, type NodeProps } from "@xyflow/react";

import { Box, Caption, FlexColumn, FlexRow, SPACING, TruncatedText } from "../../../ui_primitives";
import { ANIMATION_HANDLE, type AnimationStateFlowNode } from "./animationGraphFlow";
import "./AnimationStateNode.css";

// Transitions back to an earlier column leave and enter through the bottom edge, so a pair of opposite transitions draws as two separate curves.
const BACK_SOURCE_STYLE = { left: "70%" } as const;
const BACK_TARGET_STYLE = { left: "30%" } as const;

/** One state on the animation graph canvas, drawn like a workflow node: a header with the state name over its motion. */
function AnimationStateNode({ data, selected }: NodeProps<AnimationStateFlowNode>) {
  const { t } = useTranslation();
  const status = data.live === "current" ? "playing" : data.live === "previous" ? "blending out" : null;
  return <Box data-testid={`animation-state-${data.stateId}`} data-live={data.live ?? undefined} data-any={data.any ? "true" : undefined} data-selected={selected ? "true" : undefined} className="nt-web-animation-state-node-99158e-sx-1">
    {!data.any && <Handle type="target" id={ANIMATION_HANDLE.in} position={Position.Left} />}
    {!data.any && <Handle type="target" id={ANIMATION_HANDLE.backIn} position={Position.Bottom} style={BACK_TARGET_STYLE} />}
    <FlexRow align="center" gap={SPACING.xs} className="nt-web-animation-state-node-99158e-sx-2 nt-animation-state-node-header">
      <TruncatedText component="span" className="nt-web-animation-state-node-99158e-sx-3">{data.any ? t("i18n-next101.game.animation.anyState") : data.stateId}</TruncatedText>
      {data.initial && <Caption color="secondary">{t("i18n-next101.game.animation.initial")}</Caption>}
    </FlexRow>
    {!data.any && <FlexColumn className="nt-web-animation-state-node-99158e-sx-2">
      <TruncatedText className="nt-web-animation-state-node-99158e-sx-4">{data.motion}</TruncatedText>
      {status && <Caption className="nt-animation-state-node-status">{status === "playing" ? t("i18n-next101.game.animation.playing") : t("i18n-next101.game.animation.blendingOut")}</Caption>}
    </FlexColumn>}
    <Handle type="source" id={ANIMATION_HANDLE.out} position={Position.Right} />
    {!data.any && <Handle type="source" id={ANIMATION_HANDLE.backOut} position={Position.Bottom} style={BACK_SOURCE_STYLE} />}
  </Box>;
}

export default memo(AnimationStateNode);
