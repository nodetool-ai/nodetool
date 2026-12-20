/** @jsxImportSource @emotion/react */
/**
 * Main chain-based graph editor for web.
 * Renders a vertical scrollable list of chain node cards
 * with add-node buttons between them.
 */

import React, { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import SaveOutlinedIcon from "@mui/icons-material/SaveOutlined";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import {
  FlexRow,
  FlexColumn,
  EmptyState,
  ToolbarIconButton,
  Box,
  TextInput,
  ICON_SIZE,
  SPACING
} from "../ui_primitives";
import { useChainEditorStore } from "./useChainEditorStore";
import ErrorBanner from "../support/ErrorBanner";
import { ChainNodeCard } from "./ChainNodeCard";
import { AddNodeButton } from "./AddNodeButton";
import { NodePickerDialog } from "./NodePickerDialog";
import { trpcClient } from "../../trpc/client";
import type { NodeMetadata } from "../../stores/ApiTypes";
import type { ChainNode } from "./chainTypes";

interface ChainEditorProps {
  onSave?: () => void;
}

export const ChainEditor: React.FC<ChainEditorProps> = ({ onSave }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const chain = useChainEditorStore((s) => s.chain);
  const workflowName = useChainEditorStore((s) => s.workflowName);
  const nodePickerVisible = useChainEditorStore((s) => s.nodePickerVisible);
  const insertAtIndex = useChainEditorStore((s) => s.insertAtIndex);
  const addNode = useChainEditorStore((s) => s.addNode);
  const removeNode = useChainEditorStore((s) => s.removeNode);
  const moveNode = useChainEditorStore((s) => s.moveNode);
  const duplicateNode = useChainEditorStore((s) => s.duplicateNode);
  const updateProperty = useChainEditorStore((s) => s.updateProperty);
  const setSelectedOutput = useChainEditorStore((s) => s.setSelectedOutput);
  const setInputMapping = useChainEditorStore((s) => s.setInputMapping);
  const toggleExpanded = useChainEditorStore((s) => s.toggleExpanded);
  const showNodePicker = useChainEditorStore((s) => s.showNodePicker);
  const hideNodePicker = useChainEditorStore((s) => s.hideNodePicker);
  const setWorkflowName = useChainEditorStore((s) => s.setWorkflowName);
  const setWorkflowId = useChainEditorStore((s) => s.setWorkflowId);
  const workflowId = useChainEditorStore((s) => s.workflowId);
  const toWorkflowGraph = useChainEditorStore((s) => s.toWorkflowGraph);

  const handleSave = useCallback(async () => {
    if (onSave) {
      onSave();
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const graph = toWorkflowGraph();
      if (workflowId) {
        await trpcClient.workflows.update.mutate({
          id: workflowId,
          name: workflowName,
          access: "private",
          graph: graph as never
        });
      } else {
        const created = await trpcClient.workflows.create.mutate({
          name: workflowName,
          access: "private",
          graph: graph as never
        });
        if (created?.id) {
          setWorkflowId(created.id);
        }
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [onSave, setWorkflowId, toWorkflowGraph, workflowId, workflowName]);

  const handleAddNode = useCallback(
    (metadata: NodeMetadata) => {
      const idx = insertAtIndex === -1 ? undefined : insertAtIndex;
      addNode(metadata, idx);
      hideNodePicker();
    },
    [addNode, hideNodePicker, insertAtIndex]
  );

  const previousNodesByIndex = useMemo((): Array<ChainNode[]> => {
    return chain.map((_node, i) => chain.slice(0, i));
  }, [chain]);

  return (
    <FlexColumn fullHeight fullWidth sx={{ backgroundColor: theme.vars.palette.background.default }}>
      <FlexRow
        gap={SPACING.sm}
        align="center"
        padding={SPACING.sm}
        sx={{
          borderBottom: `1px solid ${theme.vars.palette.divider}`,
          backgroundColor: theme.vars.palette.background.paper,
          flexShrink: 0,
        }}
      >
        <TextInput
          size="small"
          variant="standard"
          value={workflowName}
          onChange={(e) => setWorkflowName(e.target.value)}
          placeholder={t("pass3_0.chainEditor.workflowNamePlaceholder")}
          slotProps={{ input: { disableUnderline: true, sx: { fontWeight: 600, fontSize: theme.fontSizeNormal } } }}
          sx={{ flex: 1 }}
        />
        <ToolbarIconButton
          size="small"
          ariaLabel={t("pass3_0.chainEditor.saveWorkflow")}
          tooltip={t("pass3_0.chainEditor.saveWorkflow")}
          onClick={handleSave}
          loading={saving}
          icon={<SaveOutlinedIcon sx={{ fontSize: ICON_SIZE.lg }} />}
          sx={{ color: theme.vars.palette.text.secondary }}
        />
      </FlexRow>

      {saveError && (
        <Box sx={{ px: SPACING.sm, pt: SPACING.sm }}>
          <ErrorBanner
            onDismiss={() => setSaveError(null)}
            onRetry={() => void handleSave()}
            report={{
              source: "operation-failure",
              summary: "Failed to save chain workflow",
              errorText: saveError
            }}
          >
            {saveError}
          </ErrorBanner>
        </Box>
      )}

      <Box
        sx={{
          flex: 1,
          overflow: "auto",
          px: { xs: SPACING.sm, sm: SPACING.md },
          py: SPACING.xs,
          maxWidth: 600,
          width: "100%",
          mx: "auto",
        }}
      >
        {chain.length === 0 ? (
          <FlexColumn align="center" justify="center" sx={{ pt: SPACING.xxxl }}>
            <EmptyState
              icon={<AccountTreeOutlinedIcon sx={{ fontSize: 48 }} />}
              title={t("pass3_0.chainEditor.emptyState.title")}
              description={t("pass3_0.chainEditor.emptyState.description")}
            />
            <AddNodeButton isHero onClick={() => showNodePicker(0)} />
          </FlexColumn>
        ) : (
          <FlexColumn align="stretch">
            {chain.map((node, index) => (
              <React.Fragment key={node.id}>
                <AddNodeButton onClick={() => showNodePicker(index)} />
                <ChainNodeCard
                  node={node}
                  index={index}
                  totalNodes={chain.length}
                  workflowId={workflowId}
                  previousNodes={previousNodesByIndex[index]}
                  onToggleExpanded={() => toggleExpanded(node.id)}
                  onUpdateProperty={(name, value) => updateProperty(node.id, name, value)}
                  onSetOutput={(out) => setSelectedOutput(node.id, out)}
                  onSetInputMapping={(inputName, source) => setInputMapping(node.id, inputName, source)}
                  onRemove={() => removeNode(node.id)}
                  onDuplicate={() => duplicateNode(node.id)}
                  onMoveUp={() => moveNode(index, index - 1)}
                  onMoveDown={() => moveNode(index, index + 1)}
                />
              </React.Fragment>
            ))}
            <AddNodeButton onClick={() => showNodePicker(-1)} />
            <Box sx={{ height: 120 }} />
          </FlexColumn>
        )}
      </Box>

      <NodePickerDialog
        open={nodePickerVisible}
        onSelect={handleAddNode}
        onClose={hideNodePicker}
      />
    </FlexColumn>
  );
};

export default ChainEditor;
