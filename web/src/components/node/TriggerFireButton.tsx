import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useNodeStoreRef } from "../../contexts/NodeContext";
import { useWebsocketRunner } from "../../stores/WorkflowRunner";
import { FlexRow, RunModelButton, SPACING } from "../ui_primitives";

interface TriggerFireButtonProps {
  id: string;
  status?: string;
}

const ACTION_ROW_SX = {
  paddingTop: SPACING.xs,
  paddingBottom: SPACING.xs
} as const;

const TriggerFireButtonInner: React.FC<TriggerFireButtonProps> = ({
  id,
  status
}) => {
  const { t } = useTranslation();
  const nodeStore = useNodeStoreRef();
  const run = useWebsocketRunner((state) => state.run);
  const isRunning = status === "running";

  const handleFire = useCallback(() => {
    const { workflow, nodes, edges } = nodeStore.getState();
    if (!workflow) {
      return;
    }
    void run(
      {},
      workflow,
      nodes,
      edges,
      undefined,
      undefined,
      true,
      undefined,
      {
        triggerEvent: {
          node_id: id,
          payload: {},
          input_id: `${id}-${Date.now()}`
        }
      }
    );
  }, [id, nodeStore, run]);

  return (
    <FlexRow align="center" sx={ACTION_ROW_SX}>
      <RunModelButton
        label={t("i18n-next5.triggers.fireNow")}
        isRunning={isRunning}
        onClick={handleFire}
      />
    </FlexRow>
  );
};

export const TriggerFireButton = memo(TriggerFireButtonInner);
TriggerFireButton.displayName = "TriggerFireButton";

export default TriggerFireButton;
