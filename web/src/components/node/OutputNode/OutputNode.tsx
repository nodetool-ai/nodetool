import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { NodeProps } from "@xyflow/react";
import { getCopySource, getOutputFromResult } from "../outputResult";
import { Container, CheckerDropzone } from "../../ui_primitives";
import { OutputIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../../utils/isEqual";

import { NodeData } from "../../../stores/NodeData";
import { useNodeGenerations } from "../../../hooks/nodes/useNodeGenerations";
import useResultsStore from "../../../stores/ResultsStore";
import useWorkflowRunsStore from "../../../stores/WorkflowRunsStore";
import { outputOf } from "../../../utils/nodeGenerations";
import { useAssetStore } from "../../../stores/AssetStore";
import { useNotificationStore } from "../../../stores/NotificationStore";

import { createAssetFile } from "../../../utils/createAssetFile";
import OutputRenderer from "../OutputRenderer";
import { getOutputNodeSelectionSx } from "../selectionStyles";
import { NodeHeader } from "../NodeHeader";
import NodeResizeHandle from "../NodeResizeHandle";
import { NodeInputs } from "../NodeInputs";
import HandleColumn from "../HandleColumn";
import PreviewActions from "../PreviewNode/PreviewActions";
import { downloadPreviewAssets } from "../../../utils/downloadPreviewAssets";
import { useSyncEdgeSelection } from "../../../hooks/nodes/useSyncEdgeSelection";
import useMetadataStore from "../../../stores/MetadataStore";
import { isObjectLike } from "../../../utils/typePredicates";
import "../nodeTableStyles.css";
import "./OutputNode.css";

interface OutputNodeProps extends NodeProps {
  data: NodeData;
  id: string;
}

const CONTENT_DIV_STYLE = {
  width: "100%",
  height: "100%",
  display: "flex",
  flexDirection: "column" as const
};

/**
 * OutputNode - A custom ReactFlow node for displaying workflow outputs.
 * Similar to PreviewNode but uses output results from ResultsStore.
 * This displays streaming outputs accumulated via output_update messages.
 */
const OutputNode: React.FC<OutputNodeProps> = (props) => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const createAsset = useAssetStore((state) => state.createAsset);
  const hasParent = props.parentId !== undefined;
  const [isContentFocused, setIsContentFocused] = useState(false);

  const getMetadata = useMetadataStore((state) => state.getMetadata);
  const nodeMetadata = getMetadata(props.type);

  const { inlineFieldProps, inputFieldProps } = useMemo(() => {
    if (!nodeMetadata) return { inlineFieldProps: [], inputFieldProps: [] };
    const inlineNames = nodeMetadata.inline_fields ?? [];
    const inputNames = nodeMetadata.input_fields ?? [];
    return {
      inlineFieldProps: nodeMetadata.properties.filter((p) =>
        inlineNames.includes(p.name)
      ),
      inputFieldProps: nodeMetadata.properties.filter((p) =>
        inputNames.includes(p.name)
      )
    };
  }, [nodeMetadata]);

  // Live display reads the output-node stream buffer (outputResults), which
  // output_update appends to during a run, scoped to the focused job. When no
  // live stream exists (e.g. after reopening the workflow) we fall back to the
  // settled value from the node's generation timeline.
  const workflowId = props.data.workflow_id;
  const focusedJob = useWorkflowRunsStore((s) => s.focusedJob[workflowId]);
  const streamBuffer = useResultsStore((s) =>
    focusedJob
      ? s.getOutputResult(workflowId, focusedJob, props.id)
      : undefined
  );
  const { current } = useNodeGenerations(workflowId, props.id);
  const settledValue = useMemo(
    () => (current ? outputOf(current) : undefined),
    [current]
  );
  const result = streamBuffer !== undefined ? streamBuffer : settledValue;
  const focusedRunState = useWorkflowRunsStore((s) =>
    focusedJob ? s.runs[workflowId]?.[focusedJob]?.state : undefined
  );

  const outputValue = useMemo(() => getOutputFromResult(result), [result]);

  const memoizedOutputRenderer = useMemo(() => {
    return result !== undefined ? (
      <OutputRenderer value={result} showTextActions={false} />
    ) : null;
  }, [result]);

  const copyPayloadSource = useMemo(
    () => getCopySource(outputValue ?? result ?? null),
    [outputValue, result]
  );

  const handleAddToAssets = useCallback(async () => {
    if (outputValue === null || outputValue === undefined) {
      console.warn("No result output to add to assets");
      return;
    }

    try {
      const assetFiles = await createAssetFile(outputValue, props.id);
      await Promise.all(assetFiles.map(({ file }) => createAsset(file)));

      addNotification({
        type: "success",
        content: t("i18n-next37.outputNode.filesAddedToAssets", {
          count: assetFiles.length
        })
      });
    } catch (error) {
      console.error("Error in handleAddToAssets:", error);
      addNotification({
        type: "error",
        content: t("i18n-next37.outputNode.addToAssetsFailed")
      });
    }
  }, [outputValue, props.id, createAsset, addNotification, t]);

  const handleDownload = useCallback(async () => {
    try {
      await downloadPreviewAssets({
        nodeId: props.id,
        previewValue: outputValue,
        rawResult: result
      });
      addNotification({
        type: "success",
        content: t("i18n-next37.outputNode.downloadStarted")
      });
    } catch (error) {
      console.error("Error in handleDownload:", error);
      addNotification({
        type: "error",
        content: t("i18n-next37.outputNode.downloadFailed")
      });
    }
  }, [outputValue, result, props.id, addNotification, t]);

  const handleContentFocus = useCallback(() => {
    setIsContentFocused(true);
  }, []);

  const handleContentBlur = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      const nextTarget = event.relatedTarget as HTMLElement | null;
      if (!nextTarget || !event.currentTarget.contains(nextTarget)) {
        setIsContentFocused(false);
      }
    },
    []
  );

  const handleContentPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      const target = event.currentTarget;
      if (document.activeElement !== target) {
        target.focus();
      }
    },
    []
  );

  const isSingleImageOrVideo = useMemo(() => {
    if (result === null || result === undefined) {
      return false;
    }
    const checkType = (item: unknown): boolean => {
      if (item && isObjectLike(item) && "type" in item) {
        const t = (item as Record<string, unknown>).type;
        return t === "image" || t === "video" || t === "document";
      }
      return false;
    };
    // Only consider it "single" if it's not an array or array with 1 item
    if (Array.isArray(result)) {
      return result.length === 1 && checkType(result[0]);
    }
    return checkType(result);
  }, [result]);

  const isScrollable =
    isContentFocused && result !== undefined && !isSingleImageOrVideo;

  useSyncEdgeSelection(props.id, Boolean(props.selected));

  const selectionStyle = useMemo(
    () => getOutputNodeSelectionSx(Boolean(props.selected)),
    [props.selected]
  );

  return (
    <Container
      style={selectionStyle}
      className={`nt-web-output-node nt-node-table-host output-node nopan node-drag-handle node-body ${
        hasParent ? "hasParent " : ""
      }${props.data.collapsed ? "collapsed " : ""}`}
    >
      <div className={`output-node-content `}>
        <>
          <NodeResizeHandle
            minWidth={150}
            minHeight={150}
            nodeId={props.id}
            contentAware
          />
          <NodeHeader
            id={props.id}
            data={props.data}
            hasParent={hasParent}
            metadataTitle={t("i18n-next37.outputNode.metadataTitle")}
            selected={props.selected}
            backgroundColor="var(--nt-color-info)"
            iconType={nodeMetadata?.properties?.[0]?.type?.type ?? "any"}
            iconBaseColor="var(--nt-color-info)"
            workflowId={props.data.workflow_id}
            hideLogs={true}
          />

          {nodeMetadata && (
              <>
                <HandleColumn
                  id={props.id}
                  properties={inputFieldProps}
                  layout="header"
                />
                <NodeInputs
                  id={props.id}
                  nodeMetadata={nodeMetadata}
                  layout={nodeMetadata.layout}
                  properties={inlineFieldProps}
                  nodeType={props.type}
                  data={props.data}
                  showHandle={false}
                  showFields={true}
                />
              </>
          )}

          <PreviewActions
            onDownload={handleDownload}
            onAddToAssets={handleAddToAssets}
            copyValue={copyPayloadSource}
          />
        </>

        <div
          className={`content ${isScrollable ? "scrollable nowheel" : "noscroll"
            }`}
          role="region"
          aria-label={t("i18n-next37.outputNode.ariaLabel")}
          style={CONTENT_DIV_STYLE}
          tabIndex={0}
          onFocus={handleContentFocus}
          onBlur={handleContentBlur}
          onPointerDown={handleContentPointerDown}
        >
          {result === null || result === undefined ? (
            <CheckerDropzone
              message={
                focusedRunState === "completed"
                  ? t("i18n-next37.outputNode.emptyAfterCompletedRun")
                  : t("i18n-next37.outputNode.emptyRunPrompt")
              }
              icon={<OutputIcon />}
            />
          ) : (
            memoizedOutputRenderer
          )}
        </div>
      </div>
    </Container>
  );
};

export default memo(OutputNode, isEqual);
