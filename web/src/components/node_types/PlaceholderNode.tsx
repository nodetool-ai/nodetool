import { useTranslation } from "react-i18next";
import { memo, useMemo, useCallback, useEffect, useState } from "react";
import { Node, NodeProps } from "@xyflow/react";
import isEqual from "../../utils/isEqual";
import { NodeData } from "../../stores/NodeData";
import { NodeHeader } from "../node/NodeHeader";
import { NodeMetadata } from "../../stores/ApiTypes";
import { useNodes } from "../../contexts/NodeContext";
import { edgesTargeting } from "../../hooks/nodes/edgeIndex";
import { NodeInputs } from "../node/NodeInputs";
import { NodeOutputs } from "../node/NodeOutputs";
import { CloudDownloadIcon, ExtensionIcon } from "@nodetool-ai/ui/icons";
import type { NodeStoreState } from "../../stores/NodeStore";
import { findBuiltinPackForNodeType } from "@nodetool-ai/protocol";
import usePacksStore from "../../stores/PacksStore";
import { useOpenPackageManager } from "../../hooks/useOpenPackageManager";
import { isCloudProfile } from "../../lib/runtimeConfig";
import {
  Box,
  EditorButton,
  FlexColumn,
  Text,
  Tooltip
} from "../ui_primitives";
import {
  isBoolean,
  isNumber,
  isObjectLike,
  isString
} from "../../utils/typePredicates";
import "./PlaceholderNode.css";

const humanizeType = (type: string) => {
  return type.replace(/([A-Z])/g, " $1").trim();
};

interface PlaceholderNodeData extends Node<NodeData> {
  data: NodeData & {
    workflow_id?: string;
    collapsed?: boolean;
    /** Original node type string preserved from the missing node */
    originalType?: string;
    /** Node type stored in the node data */
    node_type?: string;
    /** Display title for the node */
    title?: string;
    /** Property values from the original node */
    properties?: Record<string, unknown>;
  };
}

const typeForValue = (value: unknown) => {
  if (isString(value)) {
    return { type: "string", optional: true, type_args: [] };
  }
  if (isNumber(value)) {
    return { type: "number", optional: true, type_args: [] };
  }
  if (isBoolean(value)) {
    return { type: "boolean", optional: true, type_args: [] };
  }
  if (isObjectLike(value)) {
    if (!Array.isArray(value)) {
      const typedValue = value as { type?: unknown };
      if (isString(typedValue.type)) {
        return { type: typedValue.type, optional: true, type_args: [] };
      }
    }
  }
  if (Array.isArray(value)) {
    return { type: "array", optional: true, type_args: [] };
  }
  return { type: "any", optional: true, type_args: [] };
};

const PlaceholderNode = (props: NodeProps<PlaceholderNodeData>) => {
  const { t } = useTranslation();
  const nodeType = props.type;
  const nodeData = props.data;
  const nodeTitle = humanizeType(nodeType?.split(".").pop() || "");
  const hasParent = props.parentId !== null;
  const incomingEdgeHandles = useNodes(
    useMemo(() => {
      let lastResult: string[] = [];
      return (state: NodeStoreState) => {
        const newHandles = edgesTargeting(state.edges, props.id).map(
          (e) => e.targetHandle || ""
        );

        // Only return new reference if contents actually changed
        if (
          newHandles.length === lastResult.length &&
          newHandles.every((val, index) => val === lastResult[index])
        ) {
          return lastResult;
        }

        lastResult = newHandles;
        return lastResult;
      };
    }, [props.id])
  );

  // Resolve the type/namespace to display strictly from originalType when available
  const resolvedType = useMemo(() => {
    const originalType = nodeData?.originalType;
    const nodeDataType = nodeData?.node_type;
    return originalType || nodeType || nodeDataType || "";
  }, [nodeType, nodeData, t]);

  const resolvedNamespace = useMemo(() => {
    return resolvedType.split(".").slice(0, -1).join(".") || "unknown";
  }, [resolvedType]);

  // If the missing type belongs to a built-in pack that's merely disabled,
  // offer to enable it in place instead of sending the user to the package
  // manager. The server applies the toggle live; refetched metadata swaps
  // this placeholder for the real node.
  const candidatePack = useMemo(
    () => findBuiltinPackForNodeType(resolvedType),
    [resolvedType]
  );
  const builtins = usePacksStore((state) => state.builtins);
  const fetchBuiltins = usePacksStore((state) => state.fetchBuiltins);
  const setBuiltinEnabled = usePacksStore((state) => state.setBuiltinEnabled);
  const [enabling, setEnabling] = useState(false);

  useEffect(() => {
    if (candidatePack && builtins.length === 0) {
      void fetchBuiltins();
    }
  }, [candidatePack, builtins.length, fetchBuiltins]);

  const disabledPack = useMemo(() => {
    if (!candidatePack) return undefined;
    const status = builtins.find((p) => p.id === candidatePack.id);
    return status && !status.enabled ? candidatePack : undefined;
  }, [candidatePack, builtins]);

  const enablePack = useCallback(async () => {
    if (!disabledPack) return;
    setEnabling(true);
    try {
      await setBuiltinEnabled(disabledPack.id, true);
    } finally {
      setEnabling(false);
    }
  }, [disabledPack, setBuiltinEnabled]);

  const openPackageManager = useOpenPackageManager();

  const mockProperties = useMemo(() => {
    const safeProperties =
      nodeData?.properties && typeof nodeData.properties === "object"
        ? nodeData.properties
        : {};
    const props = Object.entries(safeProperties).map(([key, value]) => ({
      name: key,
      type: typeForValue(value),
      default: value,
      optional: true,
      required: false
    }));
    incomingEdgeHandles.forEach((handle) => {
      props.push({
        name: handle,
        type: { type: "any", optional: true, type_args: [] },
        default: null,
        optional: true,
        required: false
      });
    });
    return props;
  }, [nodeData, incomingEdgeHandles]);

  // Compute a better header title for missing node
  const computedHeaderTitle = useMemo(() => {
    const originalType = nodeData?.originalType;
    const sourceType = originalType || nodeType || nodeData?.node_type || "";
    const preferredTitle = nodeData?.title;
    const raw =
      preferredTitle && preferredTitle.trim().length > 0
        ? preferredTitle
        : sourceType;
    const lastSegment = raw?.split(".").pop() || "";
    return humanizeType(lastSegment) || t("i18n-next64.placeholderNode.missingNode");
  }, [nodeType, nodeData, t]);

  const mockMetadata: NodeMetadata = useMemo(
    () => ({
      title:
        computedHeaderTitle ||
        nodeTitle ||
        t("i18n-next64.placeholderNode.missingNode"),
      description: t("i18n-next64.placeholderNode.nodeMissingDescription"),
      namespace: resolvedNamespace,
      node_type: resolvedType || "unknown",
      layout: "default",
      properties: mockProperties,
      supports_dynamic_inputs: false,
      supports_dynamic_outputs: false,
      outputs: [
        {
          name: "output",
          type: { type: "any", optional: true, type_args: [] },
          description: t("i18n-next64.placeholderNode.defaultOutput"),
          stream: false
        }
      ],
      input_schema: {},
      output_schema: {},

      recommended_models: [],
      is_streaming_output: false,
      required_settings: []
    }),
    [
      computedHeaderTitle,
      nodeTitle,
      resolvedNamespace,
      resolvedType,
      mockProperties,
      t
    ]
  );
  const className = useMemo(
    () =>
      `node-body nt-placeholder-node ${props.data.collapsed ? "collapsed" : ""}
      ${hasParent ? "has-parent" : ""}`
        .replace(/\s+/g, " ")
        .trim(),
    [props.data.collapsed, hasParent]
  );
  return (
    <Box className={className}>
      <NodeHeader
        id={props.id}
        metadataTitle={computedHeaderTitle || nodeTitle || t("i18n-next64.placeholderNode.missingNodeExclamation")}
        data={nodeData || {}}
        showMenu={false}
        selected={props.selected}
        workflowId={nodeData?.workflow_id}
      />
      <Tooltip title={t("i18n-next64.placeholderNode.missingNodeTooltip")}>
        <Text size="big" className="missing-node-text">
          {t("i18n-next64.placeholderNode.missingNode")}
        </Text>
      </Tooltip>

      {/* Enabling and installing packs changes the server's own process, which
          the cloud does not offer. */}
      {!isCloudProfile() && (
        <FlexColumn
          gap={1}
          align="center"
          className="node-actions nt-web-placeholder-node-1d9e2e-sx-1"
         
        >
          {disabledPack ? (
            <Tooltip
              title={t("i18n-next64.placeholderNode.disabledPackTooltip", {
                pack: disabledPack.name
              })}
            >
              <EditorButton
                variant="contained"
                density="compact"
                className="install-button"
                onClick={enablePack}
                disabled={enabling}
                startIcon={<ExtensionIcon />}
              >
                {enabling
                  ? t("i18n-next64.placeholderNode.enabling")
                  : t("i18n-next64.placeholderNode.enablePack", {
                      pack: disabledPack.name
                    })}
              </EditorButton>
            </Tooltip>
          ) : (
            <Tooltip
              title={t("i18n-next64.placeholderNode.searchPackageTooltip", {
                nodeType: resolvedType
              })}
            >
              <EditorButton
                variant="contained"
                density="compact"
                className="install-button"
                onClick={openPackageManager}
                startIcon={<CloudDownloadIcon />}
              >
                {t("i18n-next64.placeholderNode.searchPackageManager")}
              </EditorButton>
            </Tooltip>
          )}
        </FlexColumn>
      )}

      {mockProperties.length > 0 && (
        <NodeInputs
          nodeMetadata={mockMetadata}
          id={props.id}
          nodeType={nodeType || ""}
          properties={mockProperties}
          data={nodeData}
        />
      )}
      <NodeOutputs id={props.id} outputs={mockMetadata.outputs} />
    </Box>
  );
};

export default memo(PlaceholderNode, (prevProps, nextProps) =>
  isEqual(prevProps, nextProps)
);
