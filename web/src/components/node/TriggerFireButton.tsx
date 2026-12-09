import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNodeStoreRef } from "../../contexts/NodeContext";
import { useWebsocketRunner } from "../../stores/WorkflowRunner";
import { FlexRow, RunModelButton, SPACING } from "../ui_primitives";
import WebhookTestDialog, {
  type WebhookTestPayload
} from "./WebhookTestDialog";

interface TriggerFireButtonProps {
  id: string;
  nodeType: string;
  status?: string;
}

const ACTION_ROW_SX = {
  paddingTop: SPACING.xs,
  paddingBottom: SPACING.xs
} as const;

const WEBHOOK_TRIGGER_TYPE = "nodetool.triggers.WebhookTrigger";

const TriggerFireButtonInner: React.FC<TriggerFireButtonProps> = ({
  id,
  nodeType,
  status
}) => {
  const { t } = useTranslation();
  const nodeStore = useNodeStoreRef();
  const run = useWebsocketRunner((state) => state.run);
  const [webhookDialogOpen, setWebhookDialogOpen] = useState(false);
  const isRunning = status === "running";
  const isWebhook = nodeType === WEBHOOK_TRIGGER_TYPE;

  const fireWithPayload = useCallback(
    (payload: unknown) => {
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
            payload,
            input_id: `${id}-${Date.now()}`
          }
        }
      );
    },
    [id, nodeStore, run]
  );

  const handleFireClick = useCallback(() => {
    if (isWebhook) {
      setWebhookDialogOpen(true);
      return;
    }
    fireWithPayload({});
  }, [fireWithPayload, isWebhook]);

  const handleCloseWebhookDialog = useCallback(() => {
    setWebhookDialogOpen(false);
  }, []);

  const handleWebhookFire = useCallback(
    (payload: WebhookTestPayload) => {
      fireWithPayload(payload);
    },
    [fireWithPayload]
  );

  return (
    <>
      <FlexRow align="center" sx={ACTION_ROW_SX}>
        <RunModelButton
          label={t("i18n-next5.triggers.fireNow")}
          isRunning={isRunning}
          onClick={handleFireClick}
        />
      </FlexRow>
      {isWebhook && (
        <WebhookTestDialog
          open={webhookDialogOpen}
          nodeId={id}
          onClose={handleCloseWebhookDialog}
          onFire={handleWebhookFire}
        />
      )}
    </>
  );
};

export const TriggerFireButton = memo(TriggerFireButtonInner);
TriggerFireButton.displayName = "TriggerFireButton";

export default TriggerFireButton;
