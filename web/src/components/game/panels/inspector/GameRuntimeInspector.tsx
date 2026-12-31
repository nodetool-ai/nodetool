import type { GameSnapshot } from "@nodetool-ai/protocol/game.js";
import { useTranslation } from "react-i18next";

import { Caption, FlexColumn, InspectorFieldRow, SPACING, Text } from "../../../ui_primitives";
import "./GameRuntimeInspector.css";

interface GameRuntimeInspectorProps {
  tick: number;
  entity: GameSnapshot["entities"][number] | null;
}

export default function GameRuntimeInspector({ tick, entity }: GameRuntimeInspectorProps) {
  const { t } = useTranslation();
  return <FlexColumn gap={SPACING.micro} role="status" aria-label={t("game.runtime.ariaLabel")}
    className="nt-web-game-runtime-inspector-e17eab-sx-1">
    <Text weight={500}>{t("game.runtime.state", { tick })}</Text>
    {entity ? <>
      <InspectorFieldRow label={t("game.runtime.fields.entity")}><Caption className="nt-game-runtime-inspector-value">{entity.id} · {entity.active ? t("game.runtime.active") : t("game.runtime.inactive")}</Caption></InspectorFieldRow>
      <InspectorFieldRow label={t("game.runtime.fields.position")}><Caption className="nt-game-runtime-inspector-value">{entity.x.toFixed(2)}, {entity.y.toFixed(2)}</Caption></InspectorFieldRow>
      <InspectorFieldRow label={t("game.runtime.fields.velocity")}><Caption className="nt-game-runtime-inspector-value">{entity.velocityX.toFixed(2)}, {entity.velocityY.toFixed(2)}</Caption></InspectorFieldRow>
      {entity.health !== undefined && <InspectorFieldRow label={t("game.runtime.fields.health")}><Caption className="nt-game-runtime-inspector-value">{entity.health}</Caption></InspectorFieldRow>}
    </> : <Caption>{t("game.runtime.selectEntity")}</Caption>}
  </FlexColumn>;
}
