import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Handle, NodeProps, Position } from "@xyflow/react";
import { getCopySource, getOutputFromResult } from "../outputResult";
import { VisibilityIcon } from "@nodetool-ai/ui/icons";
import { CheckerDropzone, Container } from "../../ui_primitives";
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
import { getPreviewNodeSelectionSx } from "../selectionStyles";
import { NodeHeader } from "../NodeHeader";
import NodeResizeHandle from "../NodeResizeHandle";
import { NodeOutputs } from "../NodeOutputs";
import PreviewActions from "./PreviewActions";
import { downloadPreviewAssets } from "../../../utils/downloadPreviewAssets";
import { useSyncEdgeSelection } from "../../../hooks/nodes/useSyncEdgeSelection";
import useMetadataStore from "../../../stores/MetadataStore";
import {
  assetsToPreviewValue,
  useNodeResultHistory
} from "../../../hooks/nodes/useNodeResultHistory";
import { useNodes } from "../../../contexts/NodeContext";
import { isObjectLike } from "../../../utils/typePredicates";
import "../nodeTableStyles.css";
import "./PreviewNode.css";

interface PreviewNodeProps extends NodeProps {
  data: NodeData;
  id: string;
}

const PreviewNode: React.FC<PreviewNodeProps> = (props) => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const createAsset = useAssetStore((state) => state.createAsset);
  const hasParent = props.parentId !== undefined;
  const [isContentFocused, setIsContentFocused] = useState(false);
  const getMetadata = useMetadataStore((state) => state.getMetadata);
  const nodeMetadata = getMetadata(props.type);
  // Subscribed through the node store so an edge connected or replaced after
  // mount updates the preview source. Shallow equality keeps unrelated edge
  // changes from re-rendering.
  const incomingValueEdge = useNodes((state) => {
    const edge = state.edges.find(
      (e) => e.target === props.id && e.targetHandle === "value"
    );
    return edge
      ? { source: edge.source, sourceHandle: edge.sourceHandle ?? null }
      : undefined;
  });

  // Live display reads this Preview node's OWN stream buffer (outputResults),
  // which `output_update` appends to per chunk during a run, scoped to the
  // focused job — same contract as OutputNode. The source's `output_update` is
  // suppressed by the runner for handles with outgoing data edges, and the
  // source's generation timeline only carries its final `process()` result
  // (never streamed chunks), so reading the source would collapse a stream to
  // one big object. The Preview node re-emits each incoming chunk on its own
  // terminal `output` handle, so its buffer holds the full incremental stream.
  const workflowId = props.data.workflow_id;
  const focusedJob = useWorkflowRunsStore((s) => s.focusedJob[workflowId]);
  const streamBuffer = useResultsStore((s) =>
    focusedJob ? s.getOutputResult(workflowId, focusedJob, props.id) : undefined
  );
  const { current } = useNodeGenerations(workflowId, props.id);
  const settledValue = useMemo(
    () => (current ? outputOf(current) : undefined),
    [current]
  );

  // The kernel intentionally skips `output_update` for `nodetool.input.*`
  // and `nodetool.constant.*` nodes (runner.ts) since the client already
  // holds their value as a property. Read it directly so previewing those
  // sources works without a workflow run.
  const sourcePropertyValue = useNodes((state) => {
    const sourceNodeId = incomingValueEdge?.source;
    if (!sourceNodeId) return undefined;
    const node = state.findNode(sourceNodeId);
    const type = node?.type;
    if (
      !type ||
      (!type.startsWith("nodetool.input.") &&
        !type.startsWith("nodetool.constant."))
    ) {
      return undefined;
    }
    return (node?.data.properties as Record<string, unknown> | undefined)
      ?.value;
  }, isEqual);

  // DB fallback: when no live value is available (page reload or workflow
  // switch), surface every saved asset from the source's most recent job
  // so the preview reflects the latest workflow execution in full.
  const { lastJobAssets: sourceLastJobAssets } = useNodeResultHistory(
    props.data.workflow_id,
    incomingValueEdge?.source ?? null
  );
  // Scoped to the handle this Preview is wired to: a source with several
  // media outputs saves one asset per handle, and an unscoped read showed the
  // same one under every Preview hanging off that node.
  const sourceFallbackValue = useMemo(
    () =>
      assetsToPreviewValue(
        sourceLastJobAssets,
        incomingValueEdge?.sourceHandle ?? null
      ),
    [sourceLastJobAssets, incomingValueEdge?.sourceHandle]
  );

  const displayResult = useMemo(
    // Live stream buffer first (the per-chunk array accumulated under
    // outputResults during the run — streaming text, `num_images=N`, etc.),
    // then the property value for unrun input/constant sources, then the
    // source's durable saved assets on reload, then this node's settled
    // generation as a final fallback for non-asset scalar values.
    () =>
      streamBuffer ??
      sourcePropertyValue ??
      sourceFallbackValue ??
      settledValue,
    [streamBuffer, sourcePropertyValue, sourceFallbackValue, settledValue]
  );

  const previewOutput = useMemo(
    () => getOutputFromResult(displayResult),
    [displayResult]
  );

  const memoizedOutputRenderer = useMemo(() => {
    return displayResult !== undefined ? (
      <OutputRenderer value={displayResult} showTextActions={false} />
    ) : null;
  }, [displayResult]);

  const copyPayloadSource = useMemo(
    () => getCopySource(previewOutput ?? displayResult ?? null),
    [previewOutput, displayResult]
  );

  const handleAddToAssets = useCallback(async () => {
    if (previewOutput === null || previewOutput === undefined) {
      console.warn("No result output to add to assets");
      return;
    }

    try {
      const assetFiles = await createAssetFile(previewOutput, props.id);
      await Promise.all(assetFiles.map(({ file }) => createAsset(file)));

      addNotification({
        type: "success",
        content: t("i18n-next37.previewNode.filesAddedToAssets", {
          count: assetFiles.length
        })
      });
    } catch (error) {
      console.error("Error in handleAddToAssets:", error);
      addNotification({
        type: "error",
        content: t("i18n-next37.previewNode.addToAssetsFailed")
      });
    }
  }, [previewOutput, props.id, createAsset, addNotification, t]);

  const handleDownload = useCallback(async () => {
    try {
      await downloadPreviewAssets({
        nodeId: props.id,
        previewValue: previewOutput,
        rawResult: displayResult
      });
      addNotification({
        type: "success",
        content: t("i18n-next37.previewNode.downloadStarted")
      });
    } catch (error) {
      console.error("Error in handleDownload:", error);
      addNotification({
        type: "error",
        content: t("i18n-next37.previewNode.downloadFailed")
      });
    }
  }, [previewOutput, displayResult, props.id, addNotification, t]);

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
      if (!props.selected) {
        return;
      }
      event.stopPropagation();
      const target = event.currentTarget;
      if (document.activeElement !== target) {
        target.focus();
      }
    },
    [props.selected]
  );

  const isSingleImageOrVideo = useMemo(() => {
    if (displayResult === null || displayResult === undefined) {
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
    if (Array.isArray(displayResult)) {
      return displayResult.length === 1 && checkType(displayResult[0]);
    }
    return checkType(displayResult);
  }, [displayResult]);

  const isScrollable =
    isContentFocused && displayResult !== undefined && !isSingleImageOrVideo;

  useSyncEdgeSelection(props.id, Boolean(props.selected));

  const selectionStyle = useMemo(
    () => getPreviewNodeSelectionSx(Boolean(props.selected)),
    [props.selected]
  );

  return (
    <Container
      style={selectionStyle}
      className={`nt-web-preview-node nt-node-table-host preview-node nopan node-drag-handle node-body ${
        hasParent ? "hasParent " : ""
      }${props.data.collapsed ? "collapsed " : ""}`}
    >
      <div className={`preview-node-content `}>
        <Handle
          id="value"
          type="target"
          position={Position.Left}
          isConnectable={true}
        />
        <>
          <NodeResizeHandle
            minWidth={150}
            minHeight={80}
            nodeId={props.id}
            contentAware
          />
          <NodeHeader
            id={props.id}
            data={props.data}
            hasParent={hasParent}
            metadataTitle={t("i18n-next37.previewNode.metadataTitle")}
            selected={props.selected}
            iconType="preview"
            workflowId={props.data.workflow_id}
            hideLogs={true}
          />
          <PreviewActions
            onDownload={handleDownload}
            onAddToAssets={handleAddToAssets}
            copyValue={copyPayloadSource}
          />
          {nodeMetadata && (
            <NodeOutputs
              id={props.id}
              outputs={nodeMetadata.outputs}
            />
          )}
        </>
        <div
          className={`content ${
            isScrollable ? "scrollable nowheel" : "noscroll"
          } nodrag`}
          role="region"
          aria-label={t("i18n-next37.previewNode.ariaLabel")}
          style={{ width: "100%", height: "100%" }}
          tabIndex={0}
          onFocus={handleContentFocus}
          onBlur={handleContentBlur}
          onPointerDown={handleContentPointerDown}
        >
          {displayResult ? (
            memoizedOutputRenderer
          ) : (
            <CheckerDropzone
              message={t("i18n-next37.previewNode.runToPreview")}
              icon={<VisibilityIcon />}
            />
          )}
        </div>
      </div>
    </Container>
  );
};

export default memo(PreviewNode, isEqual);
