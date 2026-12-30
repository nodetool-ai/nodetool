/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Handle, NodeProps, Position } from "@xyflow/react";
import { getCopySource, getOutputFromResult } from "../outputResult";
import { VisibilityIcon } from "@nodetool-ai/ui/icons";
import {
  CheckerDropzone,
  Container,
  MOTION,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  Z_INDEX
} from "../../ui_primitives";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import isEqual from "../../../utils/isEqual";

import { NodeData } from "../../../stores/NodeData";
import { useNodeGenerations } from "../../../hooks/nodes/useNodeGenerations";
import useResultsStore from "../../../stores/ResultsStore";
import useWorkflowRunsStore from "../../../stores/WorkflowRunsStore";
import { outputOf } from "../../../utils/nodeGenerations";
import { useAssetStore } from "../../../stores/AssetStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { createAssetFile } from "../../../utils/createAssetFile";
import { tableStyles } from "../../../styles/TableStyles";
import OutputRenderer from "../OutputRenderer";
import { getPreviewNodeSelectionSx } from "../selectionStyles";
import { NodeHeader, NODE_HEADER_MIN_HEIGHT } from "../NodeHeader";
import NodeResizeHandle from "../NodeResizeHandle";
import { NodeOutputs } from "../NodeOutputs";
import PreviewActions from "./PreviewActions";
import { downloadPreviewAssets } from "../../../utils/downloadPreviewAssets";
import { useSyncEdgeSelection } from "../../../hooks/nodes/useSyncEdgeSelection";
import useMetadataStore from "../../../stores/MetadataStore";
import { NODE_COLLAPSED_LAYOUT } from "../../../styles/collapsedNodeTokens";
import {
  assetsToPreviewValue,
  useNodeResultHistory
} from "../../../hooks/nodes/useNodeResultHistory";
import { useNodes } from "../../../contexts/NodeContext";
import { isObjectLike } from "../../../utils/typePredicates";

const styles = (theme: Theme) =>
  css([
    {
      "&": {
        display: "flex",
        flexDirection: "column",
        overflow: "visible",
        padding: 0,
        width: "100%",
        height: "100%",
        minWidth: "150px",
        maxWidth: "unset",
        minHeight: "80px",
        borderRadius: theme.rounded.node
      },
      // The body padding of every other node. `.react-flow__node .node-body`
      // (nodes.base.css) resets it at equal specificity, so the class is
      // doubled to outrank it.
      ".react-flow__node &&": {
        "--node-body-padding": getSpacingPx(SPACING.md),
        padding: "var(--node-body-padding)"
      },
      "&.preview-node": {
        margin: 0,
        "&.collapsed": {
          ...NODE_COLLAPSED_LAYOUT,
          "--node-body-padding": "0px",
          padding: "0 !important"
        },
        /* Fragment children flatten: hide everything except target handle + header strip */
        "&.collapsed .preview-node-content > *:not(.react-flow__handle):not(.node-header)": {
          display: "none !important"
        },
        label: {
          display: "none"
        }
      },
      ".preview-node-content": {
        height: "100%",
        width: "100%",
        backgroundColor: "transparent",
        display: "flex",
        position: "relative",
        overflow: "visible",
        flexDirection: "column"
      },
      ".preview-node-content .content": {
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        minHeight: 0
      },
      ".preview-node-content > .content": {
        marginTop: getSpacingPx(SPACING.xs),
        flex: 1,
        minHeight: 0,
        height: "100%"
      },
      ".preview-node-content > .content > *": {
        flex: 1,
        minHeight: 0,
        width: "100%"
      },
      ".preview-node-content > .output": {
        flex: 1,
        minHeight: 0,
        height: 0,
        overflow: "hidden"
      },
      ".preview-node-content .content .output": {
        fontSize: theme.vars.fontSizeSmaller + " !important"
      },
      ".preview-node-content > .content.scrollable": {
        overflowY: "auto",
        overflowX: "hidden"
      },
      ".preview-node-content > .content.scrollable::-webkit-scrollbar": {
        width: "6px"
      },
      ".preview-node-content > .content.scrollable::-webkit-scrollbar-thumb": {
        backgroundColor: theme.vars.palette.grey[500],
        borderRadius: BORDER_RADIUS.md
      },
      ".preview-node-content > .content.scrollable::-webkit-scrollbar-track": {
        backgroundColor: "transparent"
      },
      // table
      ".preview-node-content .content .tabulator-cell": {
        fontSize: theme.vars.fontSizeSmaller + " !important"
      },
      ".preview-node-content .content .tabulator-col-resize-handle,.preview-node-content .content .tabulator-row":
        {
          height: "fit-content !important"
        },
      // header — keep full hit target; stack above NodeOutputs' right column (z-index 3).
      ".node-header": {
        position: "relative",
        zIndex: Z_INDEX.raised,
        width: "100%",
        margin: 0,
        border: 0
      },
      // Input and output sit on the header line, centered on its 24px row.
      ".preview-node-content > .react-flow__handle-left": {
        top: NODE_HEADER_MIN_HEIGHT / 2
      },
      ".output-handle-column.output-handle-column": {
        top: (NODE_HEADER_MIN_HEIGHT - 18) / 2
      },
      "& .react-flow__resize-control.handle.bottom.right": {
        opacity: 0,
        position: "absolute",
        right: "-8px",
        bottom: "-9px",
        transition: `opacity ${MOTION.normal}`
      },
      "&:hover .react-flow__resize-control.handle.bottom.right": {
        opacity: 1
      },
      "&:hover .actions": {
        opacity: 1
      },
      ".actions": {
        opacity: 0,
        position: "absolute",
        display: "flex",
        gap: getSpacingPx(SPACING.md),
        top: "unset",
        bottom: ".1em",
        left: "1em",
        width: "calc(100% - 2em)",
        zIndex: Z_INDEX.dropdown,
        transition: `opacity ${MOTION.normal}`
      },
      ".actions .action-button.copy": {
        marginLeft: "auto"
      },
      ".preview-node-content > .actions button": {
        color: theme.vars.palette.grey[200],
        borderRadius: ".1em",
        backgroundColor: theme.vars.palette.grey[600],
        width: "17px",
        height: "17px",
        margin: 0,
        padding: 0,
        minWidth: "unset",
        "&:hover": {
          color: "var(--palette-primary-main)"
        },
        "& svg": {
          width: "100%",
          height: "100%",
          "--nt-icon-size": "17px"
        }
      },
      "& .tensor": {
        width: "100%",
        maxHeight: "500px",
        overflowY: "auto",
        padding: getSpacingPx(SPACING.xl)
      },
      // Touch devices have no hover; keep the preview action buttons reachable.
      "@media (pointer: coarse)": {
        ".actions": { opacity: 1 }
      }
    },
    tableStyles(theme)
  ]);

interface PreviewNodeProps extends NodeProps {
  data: NodeData;
  id: string;
}

const PreviewNode: React.FC<PreviewNodeProps> = (props) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);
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

  const selectionSx = useMemo(
    () => getPreviewNodeSelectionSx(theme, Boolean(props.selected)),
    [theme, props.selected]
  );

  return (
    <Container
      css={cssStyles}
      sx={selectionSx}
      className={`preview-node nopan node-drag-handle node-body ${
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
