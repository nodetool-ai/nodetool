import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { shallow } from "zustand/shallow";
import PropertyField from "./node/PropertyField";
import useMetadataStore from "../stores/MetadataStore";
import { useNodes } from "../contexts/NodeContext";
import { NodeMetadata, TypeMetadata, Property } from "../stores/ApiTypes";
import { findOutputHandle } from "../utils/handleUtils";
import { normalizeDynamicSlot, slotType } from "../utils/dynamicSlots";
import { WarningAmberOutlinedIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../utils/isEqual";
import { areNodesEqualIgnoringPosition } from "../utils/nodeEquality";
import { EditorUiProvider } from "./editor_ui";
import {
  Caption,
  CloseButton,
  CopyButton,
  ScrollArea,
  Tooltip,
  Box,
  EmptyState
} from "./ui_primitives";
import useNodeMenuStore from "../stores/NodeMenuStore";
import FalPricingFooter from "./node/FalPricingFooter";
import KieCreditsFooter from "./node/KieCreditsFooter";
import { isKieNodeMetadata } from "../utils/isKieNode";
import { DYNAMIC_KIE_NODE_TYPE } from "../constants/nodeTypes";
import PropertyVisibilityToggle from "./properties/PropertyVisibilityToggle";
import { InspectorHeaderActionsProvider } from "../contexts/InspectorPropertyHeaderContext";
import { canConfigureExposedPlacement } from "../utils/exposedInputs";
import { useExposedInputToggle } from "../hooks/nodes/useExposedInputToggle";
import usePropertyValidationStore from "../stores/PropertyValidationStore";
import { useStoreWithEqualityFn } from "zustand/traditional";
import RunSelectedNodesSection from "./inspector/RunSelectedNodesSection";
import { InspectorTabs, type InspectorTab } from "./InspectorTabs";
import { colorForType } from "../config/data_types";
import { IconForType } from "../config/IconForType";
import {
  isPropertyConditionSatisfied,
  shouldRenderProperty
} from "../utils/propertyVisibility";
import { focusActiveWorkflowEditor } from "../utils/focusWorkflowEditor";
import { getSharedEditableProperties } from "./inspector/multiEdit";
import { useRightPanelStore } from "../stores/RightPanelStore";
import "./Inspector.css";

const DEFAULT_TYPE_METADATA: TypeMetadata = {
  type: "any",
  type_args: [],
  optional: false
};

interface ValidationErrorBannerProps {
  workflowId: string | undefined;
  nodeId: string;
}

const ValidationErrorBanner: React.FC<ValidationErrorBannerProps> = ({
  workflowId,
  nodeId
}) => {
  const errors = useStoreWithEqualityFn(
    usePropertyValidationStore,
    (state) => {
      if (!workflowId) return [];
      const prefix = `${workflowId}:${nodeId}:`;
      const out: { property: string; message: string }[] = [];
      for (const k in state.errors) {
        if (k.startsWith(prefix)) {
          out.push({
            property: k.slice(prefix.length),
            message: state.errors[k as `${string}:${string}:${string}`]
          });
        }
      }
      return out;
    },
    isEqual
  );

  const handleScrollToField = useCallback((property: string) => {
    const root = document.querySelector(".inspector");
    if (!root) return;
    const target = root.querySelector(
      `.node-property.has-validation-error[data-property="${CSS.escape(property)}"]`
    );
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const banner = root.querySelector(".validation-banner");
    if (banner instanceof HTMLElement) {
      banner.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  if (errors.length === 0) return null;

  return (
    <div className="validation-banner" role="alert">
      <div className="validation-banner-title">
        <WarningAmberOutlinedIcon fontSize="small" />
        {errors.length === 1 ? "1 issue" : `${errors.length} issues`} to fix
      </div>
      {errors.map((err) => (
        <button
          type="button"
          key={`${err.property}::${err.message}`}
          className="validation-banner-row"
          onClick={() => handleScrollToField(err.property)}
        >
          {err.property ? (
            <>
              <span className="validation-banner-row-property">{err.property}</span>
              {": "}
            </>
          ) : null}
          {err.message}
        </button>
      ))}
    </div>
  );
};

const TypeLabel: React.FC<{ type?: TypeMetadata | null }> = ({ type }) => {
  const label = type?.type ?? "any";
  return <span className="io-row-type">{label}</span>;
};

const Inspector: React.FC = () => {
  const { t } = useTranslation();
  const selectedNodes = useNodes(
    (state) => state.getSelectedNodes(),
    areNodesEqualIgnoringPosition
  );
  const { findNode, updateNodesProperties } = useNodes(
    (state) => ({
      findNode: state.findNode,
      updateNodesProperties: state.updateNodesProperties
    }),
    shallow
  );
  const { cycleExposedInputPlacement, getPlacement } = useExposedInputToggle();

  const selectedNodeIds = useMemo(
    () => new Set(selectedNodes.map((node) => node.id)),
    [selectedNodes]
  );

  const allEdges = useNodes((state) => state.edges, (a, b) => a === b);
  const edges = useMemo(
    () =>
      allEdges.filter(
        (edge) =>
          selectedNodeIds.has(edge.source) || selectedNodeIds.has(edge.target)
      ),
    [allEdges, selectedNodeIds]
  );

  const getMetadata = useMetadataStore((state) => state.getMetadata);

  const nodesWithMetadata = useMemo(
    () =>
      selectedNodes
        .map((node) => ({
          node,
          metadata: node.type ? getMetadata(node.type) : null
        }))
        .filter(
          (
            entry
          ): entry is {
            node: (typeof selectedNodes)[number];
            metadata: NodeMetadata;
          } => Boolean(entry.metadata)
        ),
    [selectedNodes, getMetadata]
  );
  const isMultiSelect = selectedNodes.length > 1;
  const metadataCoverageMatches =
    nodesWithMetadata.length === selectedNodes.length;
  const closeInspector = useRightPanelStore((state) => state.closeInspector);
  const handleInspectorClose = useCallback(() => {
    closeInspector();
    requestAnimationFrame(() => {
      focusActiveWorkflowEditor();
    });
  }, [closeInspector]);

  const sharedProperties = useMemo(() => {
    if (!isMultiSelect || nodesWithMetadata.length === 0) {
      return [];
    }
    return getSharedEditableProperties(nodesWithMetadata, allEdges);
  }, [allEdges, isMultiSelect, nodesWithMetadata]);

  const multiPropertyEntries = useMemo(() => {
    if (!isMultiSelect || nodesWithMetadata.length === 0) {
      return [];
    }
    return sharedProperties.map((property) => {
      const values = nodesWithMetadata.map(
        ({ node }) => node.data.properties[property.name]
      );
      const baseValue = values[0];
      const allEqual = values.every((value) => isEqual(value, baseValue));
      return {
        property,
        value: allEqual ? baseValue : undefined,
        isMixed: !allEqual
      };
    });
  }, [isMultiSelect, nodesWithMetadata, sharedProperties]);

  const multiNodeIds = useMemo(
    () => nodesWithMetadata.map(({ node }) => node.id),
    [nodesWithMetadata]
  );

  const handleMultiPropertyChange = useCallback(
    (propertyName: string, value: unknown) => {
      updateNodesProperties(multiNodeIds, { [propertyName]: value });
    },
    [multiNodeIds, updateNodesProperties]
  );

  const multiPropertyChangeHandlers = useMemo(() => {
    const map = new Map<string, (value: unknown) => void>();
    for (const entry of multiPropertyEntries) {
      const name = entry.property.name;
      map.set(name, (newValue: unknown) => handleMultiPropertyChange(name, newValue));
    }
    return map;
  }, [multiPropertyEntries, handleMultiPropertyChange]);

  const selectedNode = selectedNodes[0] || null;
  const metadata = selectedNode?.type
    ? getMetadata(selectedNode.type)
    : null;

  const iconType = useMemo(() => {
    return (
      metadata?.outputs?.[0]?.type?.type ??
      metadata?.properties?.[0]?.type?.type ??
      "any"
    );
  }, [metadata]);

  const iconTintStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!metadata) return undefined;
    const color = colorForType(iconType);
    if (!color) return undefined;
    return {
      ["--inspector-icon-tint" as string]: `${color}40`
    };
  }, [metadata, iconType]);

  const [activeTab, setActiveTab] = useState<InspectorTab>("params");

  // Reset tab when the focused node changes so we don't strand the user
  // on Help/Cache from a previous node.
  useEffect(() => {
    setActiveTab("params");
  }, [selectedNode?.id]);

  const handleNamespaceClick = useCallback(
    (e: React.MouseEvent) => {
      if (!metadata?.namespace) {
        return;
      }
      e.stopPropagation();
      useNodeMenuStore.getState().openNodeMenu({
        x: e.clientX,
        y: e.clientY,
        selectedPath: metadata.namespace.split(".")
      });
    },
    [metadata?.namespace]
  );

  // Connected target-handle names for the focused node.
  const connectedTargetHandles = useMemo(() => {
    if (!selectedNode) {
      return new Set<string>();
    }
    return new Set(
      edges
        .filter(
          (edge): edge is typeof edge & { targetHandle: string } =>
            edge.target === selectedNode.id && edge.targetHandle != null
        )
        .map((edge) => edge.targetHandle)
    );
  }, [edges, selectedNode]);

  const connectedEdgeByHandle = useMemo(() => {
    if (!selectedNode) return new Map<string, (typeof edges)[number]>();
    const map = new Map<string, (typeof edges)[number]>();
    for (const edge of edges) {
      if (edge.target === selectedNode.id && edge.targetHandle) {
        map.set(edge.targetHandle, edge);
      }
    }
    return map;
  }, [edges, selectedNode]);

  const visibleProperties = useMemo(() => {
    if (!metadata) return [];
    return metadata.properties.filter((property) => {
      if (property.json_schema_extra?.hidden_in_inspector === true) return false;
      const connected = connectedTargetHandles.has(property.name);
      return shouldRenderProperty(
        property,
        selectedNode?.data.properties,
        connected
      );
    });
  }, [metadata, selectedNode?.data, connectedTargetHandles]);

  const toggleVisibilityHandlers = useMemo(() => {
    if (!selectedNode) return new Map<string, () => void>();
    const map = new Map<string, () => void>();
    for (const prop of visibleProperties) {
      const nodeId = selectedNode.id;
      const propName = prop.name;
      map.set(propName, () => cycleExposedInputPlacement(nodeId, propName));
    }
    return map;
  }, [selectedNode, visibleProperties, cycleExposedInputPlacement]);

  const tabCounts = useMemo(() => {
    if (!metadata) return {};
    return {
      params: visibleProperties.length,
      io:
        (metadata.properties?.length ?? 0) +
        (metadata.outputs?.length ?? 0)
    };
  }, [metadata, visibleProperties.length]);

  if (selectedNodes.length === 0) {
    return (
      <Box className="inspector">
        <div className="inspector-head">
          <div className="inspector-head-text">
            <div className="inspector-title">{t("screen_remaining.inspector.title")}</div>
          </div>
          <div className="inspector-head-close">
            <CloseButton
              onClick={handleInspectorClose}
              tooltip={t("screen_remaining.inspector.close")}
              buttonSize="small"
              nodrag={false}
            />
          </div>
        </div>
        <EmptyState
          size="small"
          title={t("screen_remaining.inspector.noneSelected")}
          description={t("screen_remaining.inspector.selectNode")}
        />
      </Box>
    );
  }

  if (isMultiSelect) {
    return (
      <EditorUiProvider scope="inspector">
        <Box className="inspector">
          <div className="inspector-head">
            <div className="inspector-head-text">
              <div className="inspector-title">
                {t("screen_remaining.inspector.nodesSelected", { count: selectedNodes.length })}
              </div>
              <div className="inspector-namespace">
                <span className="inspector-namespace-text">
                  Editing shared properties · Changes {multiNodeIds.length}
                  {metadataCoverageMatches ? "" : ` of ${selectedNodes.length}`}{" "}
                  nodes
                </span>
              </div>
            </div>
            <div className="inspector-head-close">
              <CloseButton
                onClick={handleInspectorClose}
                tooltip={t("screen_remaining.inspector.close")}
                buttonSize="small"
                nodrag={false}
              />
            </div>
          </div>
          <div />
          <Box className="top">
            <ScrollArea className="top-content" direction="vertical">
              {multiPropertyEntries.length > 0 ? (
                multiPropertyEntries.map(({ property, value, isMixed }) => (
                  <div
                    className="multi-property-row"
                    key={`multi-${property.name}-${nodesWithMetadata[0].node.id}`}
                  >
                    <PropertyField
                      id={nodesWithMetadata[0].node.id}
                      value={value}
                      property={property}
                      propertyIndex={property.name}
                      showHandle={false}
                      isInspector={true}
                      nodeType={nodesWithMetadata[0].node.type ?? "inspector"}
                      data={nodesWithMetadata[0].node.data}
                      layout=""
                      inspectorBatchNodeIds={multiNodeIds}
                      onValueChange={multiPropertyChangeHandlers.get(property.name)}
                    />
                    {isMixed && (
                      <Tooltip
                        title={t("screen_remaining.inspector.mixedTooltip")}
                        placement="top-start"
                      >
                        <span className="mixed-indicator">
                          <WarningAmberOutlinedIcon fontSize="small" />
                          <span>{t("screen_remaining.inspector.mixed")}</span>
                        </span>
                      </Tooltip>
                    )}
                  </div>
                ))
              ) : (
                <Caption size="smaller" color="muted" className="nt-web-inspector-ac2ff0-sx-1">
                  {t("screen_remaining.inspector.noSharedProperties")}
                </Caption>
              )}
            </ScrollArea>
          </Box>
          <div className="bottom">
            <RunSelectedNodesSection />
          </div>
        </Box>
      </EditorUiProvider>
    );
  }

  if (!selectedNode) {
    return null;
  }

  if (!metadata) {
    return (
      <Box className="inspector">
        <div className="inspector-head">
          <div className="inspector-head-text">
            <div className="inspector-title">
              {selectedNode.data.title || selectedNode.type}
            </div>
            <div className="inspector-namespace">
              <span className="inspector-namespace-text">
                {t("screen_remaining.inspector.noEditableProperties")}
              </span>
            </div>
          </div>
          <div className="inspector-head-close">
            <CloseButton
              onClick={handleInspectorClose}
              tooltip={t("screen_remaining.inspector.close")}
              buttonSize="small"
              nodrag={false}
            />
          </div>
        </div>
      </Box>
    );
  }

  return (
    <EditorUiProvider scope="inspector">
      <Box className="inspector">
        {/* HEAD: icon + title + namespace + close */}
        <div className="inspector-head">
          <div className="inspector-head-icon" style={iconTintStyle}>
            <IconForType
              iconName={iconType}
              showTooltip={false}
              iconSize="small"
            />
          </div>
          <div className="inspector-head-text">
            <div className="inspector-title" title={metadata.title}>
              {metadata.title}
            </div>
            {metadata.namespace ? (
              <div className="inspector-namespace">
                <Tooltip
                  title={t("screen_remaining.inspector.browseNamespace")}
                  placement="bottom-start"
                >
                  <button
                    type="button"
                    onClick={handleNamespaceClick}
                    className="inspector-namespace-button"
                  >
                    <span className="inspector-namespace-text">
                      {metadata.namespace}
                    </span>
                  </button>
                </Tooltip>
                <CopyButton
                  value={metadata.namespace}
                  tooltip={t("screen_remaining.inspector.copyNamespace")}
                  buttonSize="small"
                />
              </div>
            ) : null}
          </div>
          <div className="inspector-head-close">
            <CloseButton
              onClick={handleInspectorClose}
              tooltip={t("screen_remaining.inspector.close")}
              buttonSize="small"
              nodrag={false}
            />
          </div>
        </div>

        {/* TABS */}
        <InspectorTabs
          active={activeTab}
          onChange={setActiveTab}
          counts={tabCounts}
        />

        {/* TAB BODY */}
        <Box className="top">
          <ScrollArea
            className={`top-content${activeTab === "params" ? " tab-params" : ""}`}
            direction="vertical"
          >
            {activeTab === "params" && (
              <>
                {metadata.fal_unit_pricing ? (
                  <FalPricingFooter
                    metadata={metadata}
                    selected
                    variant="inline"
                    popoverResetDep={selectedNode.id}
                  />
                ) : null}
                {isKieNodeMetadata(metadata) ? (
                  <KieCreditsFooter
                    metadata={metadata}
                    selected
                    variant="inline"
                    nodeId={selectedNode.id}
                    workflowId={selectedNode.data.workflow_id}
                    popoverResetDep={selectedNode.id}
                  />
                ) : null}
                <ValidationErrorBanner
                  workflowId={selectedNode.data.workflow_id}
                  nodeId={selectedNode.id}
                />
                {visibleProperties.map((property, index) => {
                  const hasToggle = canConfigureExposedPlacement(
                    metadata,
                    property.name
                  );
                  const exposurePlacement = getPlacement(
                    selectedNode.id,
                    property.name
                  );
                  const connected = connectedTargetHandles.has(property.name);
                  const visibilityToggle = hasToggle ? (
                    <PropertyVisibilityToggle
                      placement={exposurePlacement}
                      connected={connected}
                      onToggle={toggleVisibilityHandlers.get(property.name)!}
                    />
                  ) : null;
                  const headerActions = property.required ? (
                    <>
                      <span className="property-required-badge is-required">
                        {t("i18n-next112.nodeInspector.required")}
                      </span>
                      {visibilityToggle}
                    </>
                  ) : (
                    visibilityToggle
                  );
                  return (
                    <div
                      className="property-row"
                      key={`inspector-${property.name}-${selectedNode.id}`}
                    >
                      <InspectorHeaderActionsProvider actions={headerActions}>
                        <PropertyField
                          id={selectedNode.id}
                          value={selectedNode.data.properties[property.name]}
                          property={property}
                          propertyIndex={index.toString()}
                          showHandle={false}
                          isInspector={true}
                          isConnected={connected}
                          conditionalUnavailable={
                            connected &&
                            !isPropertyConditionSatisfied(
                              property,
                              selectedNode.data.properties
                            )
                          }
                          nodeType={selectedNode.type ?? "inspector"}
                          data={selectedNode.data}
                          layout=""
                        />
                      </InspectorHeaderActionsProvider>
                    </div>
                  );
                })}

                {Object.entries(selectedNode.data.dynamic_properties || {}).map(
                  ([name, value], index) => {
                    const incoming = connectedEdgeByHandle.get(name);

                    const dynamicInputMeta =
                      selectedNode.data.dynamic_inputs?.[name];

                    let resolvedType: TypeMetadata = dynamicInputMeta
                      ? slotType(normalizeDynamicSlot(dynamicInputMeta))
                      : DEFAULT_TYPE_METADATA;

                    if (incoming && !dynamicInputMeta) {
                      const sourceNode = findNode(incoming.source);
                      if (sourceNode) {
                        const sourceMeta = getMetadata(sourceNode.type || "");
                        const handle = sourceMeta
                          ? findOutputHandle(
                              sourceNode,
                              incoming.sourceHandle || "",
                              sourceMeta
                            )
                          : undefined;
                        if (handle?.type) {
                          resolvedType = handle.type;
                        }
                      }
                    }

                    const isFalNode =
                      selectedNode.type === "fal.DynamicFal" ||
                      selectedNode.type === DYNAMIC_KIE_NODE_TYPE ||
                      selectedNode.type === "kie.DynamicKie";

                    const property: Property = {
                      ...(dynamicInputMeta || {}),
                      name,
                      type: resolvedType,
                      required: false
                    };

                    return (
                      <PropertyField
                        key={`inspector-dynamic-${name}-${selectedNode.id}`}
                        id={selectedNode.id}
                        value={value}
                        property={property}
                        propertyIndex={`dynamic-${index}`}
                        showHandle={false}
                        isInspector={true}
                        isConnected={Boolean(incoming)}
                        nodeType={selectedNode.type ?? "inspector"}
                        data={selectedNode.data}
                        layout=""
                        isDynamicProperty={true}
                        hideActionIcons={isFalNode}
                      />
                    );
                  }
                )}
              </>
            )}

            {activeTab === "io" && (
              <>
                <div className="io-section">
                  <div className="io-section-title">
                    {t("i18n-next112.nodeInspector.inputCount", { count: metadata.properties.length })}
                  </div>
                  {metadata.properties.length === 0 ? (
                    <Caption size="smaller" color="muted">
                      {t("i18n-next112.nodeInspector.noInputs")}
                    </Caption>
                  ) : (
                    metadata.properties.map((property) => (
                      <div key={`io-in-${property.name}`} className="io-row">
                        <span className="io-row-name">{property.name}</span>
                        <TypeLabel type={property.type} />
                      </div>
                    ))
                  )}
                </div>
                <div className="io-section">
                  <div className="io-section-title">
                    {t("i18n-next112.nodeInspector.outputCount", { count: metadata.outputs.length })}
                  </div>
                  {metadata.outputs.length === 0 ? (
                    <Caption size="smaller" color="muted">
                      {t("i18n-next112.nodeInspector.noOutputs")}
                    </Caption>
                  ) : (
                    metadata.outputs.map((output) => (
                      <div key={`io-out-${output.name}`} className="io-row">
                        <span className="io-row-name">{output.name}</span>
                        <TypeLabel type={output.type} />
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            {activeTab === "help" && (
              <div className="help-section">
                {(() => {
                  const raw = (metadata.description || "").trim();
                  if (!raw) {
                    return (
                      <Caption size="smaller" color="muted">
                        {t("i18n-next115.inspector.noDescription")}
                      </Caption>
                    );
                  }
                  // Node descriptions put search tags on the second line.
                  const lines = raw.split("\n").map((line) => line.trim());
                  const tagLine = lines[1] ?? "";
                  const looksLikeTags =
                    lines.length > 1 &&
                    /,/.test(tagLine) &&
                    tagLine.length <= 120 &&
                    !/[.!?]\s*$/.test(tagLine);
                  const body = looksLikeTags
                    ? [lines[0], ...lines.slice(2)].join("\n").trim()
                    : raw;
                  const tags = looksLikeTags
                    ? tagLine.split(",").map((t) => t.trim()).filter(Boolean)
                    : [];
                  return (
                    <>
                      <div className="help-description">{body}</div>
                      {tags.length > 0 ? (
                        <div className="help-tags">
                          {tags.map((tag) => (
                            <span key={tag} className="help-tag">
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </>
                  );
                })()}
                <div className="help-meta">
                  <div className="help-meta-row">
                    <span className="help-meta-key">{t("screen_remaining.inspector.type")}</span>
                    <span
                      className="help-meta-value"
                      title={metadata.node_type}
                    >
                      {metadata.node_type}
                    </span>
                  </div>
                  <div className="help-meta-row">
                    <span className="help-meta-key">{t("screen_remaining.inspector.namespace")}</span>
                    <span className="help-meta-value" title={metadata.namespace}>
                      {metadata.namespace}
                    </span>
                  </div>
                  {metadata.supports_dynamic_inputs ? (
                    <div className="help-meta-row">
                      <span className="help-meta-key">{t("screen_remaining.inspector.dynamic")}</span>
                      <span className="help-meta-value">{t("screen_remaining.inspector.yes")}</span>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </ScrollArea>
        </Box>

        <div className="bottom">
          <RunSelectedNodesSection />
        </div>
      </Box>
    </EditorUiProvider>
  );
};

export default React.memo(Inspector, () => {
  // Inspector has no props, so always prevent re-render
  return true;
});
