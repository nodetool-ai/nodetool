import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNodeStoreRef } from "../../contexts/NodeContext";
import { useWebsocketRunner } from "../../stores/WorkflowRunner";
import { FlexRow, RunModelButton, SPACING } from "../ui_primitives";
import TriggerTestDialog, {
  triggerTestKindForNodeType,
  type TriggerTestPayload
} from "./TriggerTestDialog";

interface TriggerFireButtonProps {
  id: string;
  nodeType: string;
  status?: string;
}

const ACTION_ROW_SX = {
  paddingTop: SPACING.xs,
  paddingBottom: SPACING.xs
} as const;

const TriggerFireButtonInner: React.FC<TriggerFireButtonProps> = ({
  id,
  nodeType,
  status
}) => {
  const { t } = useTranslation();
  const nodeStore = useNodeStoreRef();
  const run = useWebsocketRunner((state) => state.run);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [defaultFilePath, setDefaultFilePath] = useState<string | undefined>();
  const isRunning = status === "running";
  const testKind = triggerTestKindForNodeType(nodeType);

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
    if (testKind) {
      if (testKind === "file_watch") {
        const node = nodeStore.getState().nodes.find((n) => n.id === id);
        const configuredPath = node?.data?.properties?.path;
        setDefaultFilePath(
          typeof configuredPath === "string" ? configuredPath : undefined
        );
      }
      setDialogOpen(true);
      return;
    }
    fireWithPayload({});
  }, [fireWithPayload, id, nodeStore, testKind]);

  const handleCloseDialog = useCallback(() => {
    setDialogOpen(false);
  }, []);

  const handleDialogFire = useCallback(
    (payload: TriggerTestPayload) => {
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
      {testKind && (
        <TriggerTestDialog
          open={dialogOpen}
          nodeId={id}
          kind={testKind}
          defaultFilePath={defaultFilePath}
          onClose={handleCloseDialog}
          onFire={handleDialogFire}
        />
      )}
    </>
  );
};

export const TriggerFireButton = memo(TriggerFireButtonInner);
TriggerFireButton.displayName = "TriggerFireButton";

export default TriggerFireButton;
