/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { useCallback, createElement, memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { shallow } from "zustand/shallow";
import { Property, TypeMetadata } from "../../stores/ApiTypes";
import { PropertyHandleTooltipContext } from "../../contexts/PropertyHandleTooltipContext";
import { useContextMenuActions } from "../../stores/ContextMenuStore";
import StringProperty from "../properties/StringProperty";
import DataframeProperty from "../properties/DataframeProperty";
import isEqual from "../../utils/isEqual";
import { isFieldRelevantDataEqual } from "./propertyFieldEquality";
import { CloseOutlinedIcon as Close, EditOutlinedIcon as Edit, SettingsBackupRestoreIcon } from "@nodetool-ai/ui/icons";
import {
  Tooltip,
  ToolbarIconButton,
  MOTION,
  BORDER_RADIUS,
  CONTROL,
  SPACING,
  getSpacingPx,
  Z_INDEX
} from "../ui_primitives";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useNodes, useNodeStoreRef } from "../../contexts/NodeContext";
import JSONProperty from "../properties/JSONProperty";
import CodeProperty from "../properties/CodeProperty";
import useMetadataStore from "../../stores/MetadataStore";
import { useDynamicProperty } from "../../hooks/nodes/useDynamicProperty";
import { useIsConnectedSelector } from "../../hooks/nodes/useIsConnected";
import { NodeData } from "../../stores/NodeData";
import { useInputNodeAutoRun } from "../../hooks/nodes/useInputNodeAutoRun";
import { useAppendsStaticInput } from "../../hooks/nodes/useAppendsStaticInput";
import {
  connectedSourceHandles,
  deriveCodeIOUpdates
} from "../../utils/codeOutputInference";
import { InspectorHeaderResetProvider } from "../../contexts/InspectorPropertyHeaderContext";
import { getComponentForProperty } from "./PropertyInput.resolver";
import type { PropertyProps } from "./PropertyInput.types";
import DynamicSlotTypePicker from "./DynamicSlotTypePicker";
import { normalizeDynamicSlot, slotType } from "../../utils/dynamicSlots";
import { isSchemaDrivenDynamicNode } from "../../utils/dynamicSlotTypes";
import { isString } from "../../utils/typePredicates";
import { runAsOneUndoEntry } from "../../utils/runAsOneUndoEntry";
import { isDocumentConstantNode } from "../properties/DocumentConstantProperty";

export type { PropertyProps } from "./PropertyInput.types";

const RESET_BUTTON_OFFSET_CSS = css({
  "--property-reset-button-offset": "40px"
});

const INLINE_FLEX_STYLE: React.CSSProperties = { display: "inline-flex" };

const propertyInputContainerStyles = (theme: Theme) =>
  css({
    "&.property-input-container": {
      position: "relative",
      minHeight: 0
    },
    // Editor is driven by a connected input edge — dim it and block
    // interaction (the inner `inert` subtree removes it from the tab order).
    ".property-connected-disabled": {
      opacity: 0.5,
      cursor: "not-allowed"
    },
    // Changed-value bar is painted on `.node-property` in properties.css
    // (class kept for :has() + numberInputStyles).
    ".property-reset-anchor": {
      position: "absolute",
      top: 0,
      right: "var(--property-reset-button-offset, 0px)",
      width: 0,
      height: 0,
      overflow: "visible",
      lineHeight: 0,
      fontSize: 0,
      pointerEvents: "none"
    },
    ".property-reset-anchor .reset-button": {
      pointerEvents: "none"
    },
    ".property-reset-anchor .reset-button.is-active": {
      pointerEvents: "auto"
    },

    // ACTION ICONS — hidden by default, shown on hover. Pinned to the label
    // row (top-right, left of the string expand/copy buttons) so the toolbar
    // never covers the value editor below the label.
    ".action-icons": {
      position: "absolute",
      right: "var(--property-reset-button-offset, 0px)",
      top: `-${getSpacingPx(SPACING.xs)}`,
      height: CONTROL.height.xs,
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.micro),
      opacity: 0,
      pointerEvents: "none",
      transition: MOTION.opacity,
      zIndex: Z_INDEX.raised,
      background: theme.vars.palette.background.paper,
      borderRadius: BORDER_RADIUS.sm
    },

    "&:hover .action-icons, &:focus-within .action-icons, &:hover .reset-button.is-active, &:focus-within .reset-button.is-active": {
      opacity: 1
    },
    "&:hover .action-icons, &:focus-within .action-icons": {
      pointerEvents: "auto"
    },

    // Touch devices have no hover; keep the action icons and reset reachable.
    "@media (pointer: coarse)": {
      ".action-icons, .reset-button.is-active": {
        opacity: 1,
        pointerEvents: "auto"
      }
    },

    ".action-icon": {
      width: CONTROL.height.xs,
      height: CONTROL.height.xs,
      cursor: "pointer",
      padding: 0,
      borderRadius: BORDER_RADIUS.sm,
      color: theme.vars.palette.text.secondary,
      transition: `color ${MOTION.fast}, background ${MOTION.fast}`,
      "&:hover": {
        color: theme.vars.palette.text.primary,
        background: theme.vars.palette.action.hover,
      },
    },

    ".action-icon svg": {
      fontSize: "var(--fontSizeSmall)",
      "--nt-icon-size": "var(--fontSizeSmall)"
    },

    ".action-icon.close": {
      "&:hover": {
        color: theme.vars.palette.error.main,
      },
    },

    // RESET BUTTON — shown on hover when value differs from default
    ".reset-button": {
      position: "absolute",
      right: "var(--property-reset-button-offset, 0px)",
      top: 0,
      display: "flex",
      alignItems: "center",
      opacity: 0,
      transition: MOTION.opacity,
      zIndex: Z_INDEX.raised,
      cursor: "pointer",
      padding: getSpacingPx(SPACING.micro), // was 1px
      borderRadius: BORDER_RADIUS.sm,
      color: theme.vars.palette.text.secondary,
      "&:hover": {
        color: theme.vars.palette.primary.main,
      },
      "& svg": {
        fontSize: "var(--fontSizeNormal)",
        "--nt-icon-size": "var(--fontSizeNormal)",
      },
    },

    // INPUT FORM
    ".property-input-form": {
      display: "inline"
    },

    ".property-input-form input": {
      padding: `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.xs)}`,
      border: `1px solid ${theme.vars.palette.grey[500]}`,
      borderRadius: BORDER_RADIUS.sm,
      background: "transparent",
      color: "inherit",
      fontSize: "inherit"
    }
  });

/** Returns true when the property renders as an image/image-list field that
 * manages its own connected-state display (upstream preview). */
function isImageInputType(property: Property): boolean {
  const t = property.type.type;
  if (t === "image" || t === "image_list") return true;
  if (t === "list" && property.type.type_args?.[0]?.type === "image") return true;
  return false;
}

function componentFor(
  property: Property,
  nodeType: string
): React.ComponentType<PropertyProps> | null {
  return getComponentForProperty(property, nodeType);
}

export type PropertyInputProps = {
  id: string;
  nodeType: string;
  data: NodeData;
  value: unknown;
  property: Property;
  propertyIndex?: string;
  isInspector?: boolean;
  /** When the inspector edits multiple nodes, reset/context menu apply to all of these ids. */
  inspectorBatchNodeIds?: readonly string[];
  tabIndex?: number;
  isDynamicProperty?: boolean;
  hideActionIcons?: boolean;
  /** True when an edge is connected to this property's target handle. */
  isConnected?: boolean;
  onValueChange?: (value: unknown) => void;
};

const PropertyInput: React.FC<PropertyInputProps> = ({
  id,
  nodeType,
  data,
  value,
  property,
  propertyIndex,
  tabIndex,
  isDynamicProperty,
  hideActionIcons,
  isInspector,
  inspectorBatchNodeIds,
  isConnected,
  onValueChange
}: PropertyInputProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const containerCss = useMemo(
    () => propertyInputContainerStyles(theme),
    [theme]
  );
  const { updateNodeProperties, findNode, updateNodeData } = useNodes(
    (state) => ({
      updateNodeProperties: state.updateNodeProperties,
      updateNodeData: state.updateNodeData,
      findNode: state.findNode
    }),
    shallow
  );

  const nodeStore = useNodeStoreRef();

  const targetNodeIds = useMemo(
    () =>
      inspectorBatchNodeIds?.length ? [...inspectorBatchNodeIds] : [id],
    [inspectorBatchNodeIds, id]
  );

  // Auto-run hook for input nodes - triggers downstream workflow execution on property changes
  const { onPropertyChange, onPropertyChangeComplete } = useInputNodeAutoRun({
    nodeId: id,
    nodeType,
    propertyName: property.name
  });

  const onChange = useCallback(
    (value: unknown) => {
      if (onValueChange) {
        onValueChange(value);
        return;
      }
      if (isDynamicProperty) {
        const node = findNode(id);
        if (!node || !node.data) {
          return;
        }

        const dynamicProperties = node.data.dynamic_properties || {};
        const updatedDynamicProperties = {
          ...dynamicProperties,
          [property.name]: value
        };
        updateNodeData(id, {
          dynamic_properties: updatedDynamicProperties
        });
      } else {
        updateNodeProperties(id, { [property.name]: value });
      }

      // Auto-infer dynamic inputs and outputs for Code nodes when the code property changes.
      if (
        property.name === "code" &&
        nodeType === "nodetool.code.Code" &&
        isString(value)
      ) {
        const node = findNode(id);
        updateNodeData(
          id,
          deriveCodeIOUpdates(
            value,
            node?.data?.dynamic_properties || {},
            node?.data?.dynamic_outputs || {},
            connectedSourceHandles(nodeStore.getState().edges, id)
          )
        );
      }

      // Trigger auto-run (hook decides based on settings and node type)
      onPropertyChange();
    },
    [
      findNode,
      id,
      isDynamicProperty,
      nodeStore,
      nodeType,
      onPropertyChange,
      onValueChange,
      property.name,
      updateNodeData,
      updateNodeProperties
    ]
  );

  // Calculate changed state: value differs from default
  // Skip if no default is defined — nothing to compare against.
  // Treat null defaults the same as undefined (common in dynamic/FalAI schemas
  // where default is null but initial value is "" or [] or 0).
  const hasResetDefault = property.default != null;
  const isChanged = hasResetDefault && !isEqual(value, property.default);

  const handleChangeComplete = useCallback(() => {
    onPropertyChangeComplete();
  }, [onPropertyChangeComplete]);

  // Property Context Menu
  const { openContextMenu } = useContextMenuActions();
  const handlePropertyContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>, prop: Property) => {
      event.preventDefault();
      event.stopPropagation();
      openContextMenu(
        "property-context-menu",
        id,
        event.clientX,
        event.clientY,
        "node-property",
        prop.type,
        prop.name,
        prop.description || undefined,
        isDynamicProperty,
        targetNodeIds.length > 1 ? { inspectorBatchNodeIds: targetNodeIds } : undefined
      );
    },
    [id, isDynamicProperty, openContextMenu, targetNodeIds]
  );

  const handleResetToDefault = useCallback(() => {
    const metadata = useMetadataStore.getState().metadata;
    // Resetting several selected nodes undoes as one step.
    runAsOneUndoEntry(nodeStore, () => {
      for (const nodeId of targetNodeIds) {
        const node = findNode(nodeId);
        if (!node?.data) {
          continue;
        }
        if (isDynamicProperty) {
          const dynamicInputDefaults = node.data.dynamic_inputs || {};
          let defaultValue = dynamicInputDefaults?.[property.name]?.default;
          if (defaultValue === undefined) {
            const nodeMetadata = node.type ? metadata?.[node.type] : undefined;
            if (nodeMetadata) {
              const propertyDef = nodeMetadata.properties.find(
                (prop: Property) => prop.name === property.name
              );
              defaultValue = propertyDef?.default ?? property.default;
            }
          }
          if (defaultValue !== undefined && node.data.dynamic_properties) {
            updateNodeData(nodeId, {
              dynamic_properties: {
                ...node.data.dynamic_properties,
                [property.name]: defaultValue
              }
            });
          }
        } else {
          const nodeMetadata = node.type ? metadata?.[node.type] : undefined;
          if (nodeMetadata) {
            const propertyDef = nodeMetadata.properties.find(
              (prop: Property) => prop.name === property.name
            );
            const defaultValue = propertyDef?.default ?? property.default;
            updateNodeProperties(nodeId, { [property.name]: defaultValue });
          } else {
            updateNodeProperties(nodeId, { [property.name]: property.default });
          }
        }
      }
    });
  }, [
    findNode,
    isDynamicProperty,
    nodeStore,
    property,
    targetNodeIds,
    updateNodeData,
    updateNodeProperties
  ]);

  const onContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey) {
        if (isChanged) {
          handleResetToDefault();
        }
      } else {
        handlePropertyContextMenu(event, property);
      }
    },
    [
      handlePropertyContextMenu,
      handleResetToDefault,
      isChanged,
      property
    ]
  );

  const propertyProps: PropertyProps = {
    property: property,
    value: value,
    propertyIndex: propertyIndex || "",
    nodeType: nodeType,
    nodeId: id,
    onChange: onChange,
    onChangeComplete: handleChangeComplete,
    tabIndex: tabIndex,
    isDynamicProperty: isDynamicProperty,
    isInspector: isInspector,
    changed: isChanged,
    onPropertyContextMenu: onContextMenu,
    isConnected: isConnected,
    workflowId: data.workflow_id
  };

  const [isEditingName, setIsEditingName] = React.useState(false);
  const [editedName, setEditedName] = React.useState(property.name);
  const {
    handleDeleteProperty,
    handleUpdatePropertyName,
    handleUpdatePropertyType
  } = useDynamicProperty(
    id,
    data?.dynamic_properties || {}
  );

  const handleNameSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (editedName && editedName !== property.name) {
        handleUpdatePropertyName(property.name, editedName);
      }
      setIsEditingName(false);
    },
    [handleUpdatePropertyName, property.name, editedName]
  );

  const componentType = componentFor(property, nodeType);

  const handleNameChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setEditedName(e.target.value);
  }, []);

  let inputField: React.ReactNode = null;
  if (componentType) {
    if (isDynamicProperty && isEditingName) {
      inputField = (
        <form onSubmit={handleNameSubmit} className="property-input-form">
          <input
            aria-label={t("i18n-next39.nodeEditor.propertyInput.propertyName")}
            value={editedName}
            onChange={handleNameChange}
            onBlur={handleNameSubmit}
            autoFocus
          />
        </form>
      );
    } else {
      inputField = createElement(componentType, propertyProps);
    }
  } else {
    inputField = (
      <div>{t("i18n-next39.nodeEditor.propertyInput.unsupportedPropertyType")}</div>
    );
  }
  const handleDoubleClick = React.useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isDynamicProperty) {
        return;
      }
      const target = e.target as HTMLElement;
      if (target && target.closest && target.closest(".property-label")) {
        e.stopPropagation();
        setEditedName(property.name);
        setIsEditingName(true);
      }
    },
    [isDynamicProperty, property.name]
  );

  const handleEditNameClick = useCallback(() => {
    setIsEditingName(true);
  }, []);

  const handleDeleteClick = useCallback(() => {
    handleDeleteProperty(property.name);
  }, [handleDeleteProperty, property.name]);

  // Type picker. Hidden on schema-driven nodes (FAL/Kie/Replicate/Comfy,
  // workflow/subgraph): their resolvers rewrite `dynamic_inputs` wholesale, so
  // a user-picked type would not survive.
  const nodeMetadataForSlot = useMetadataStore((state) =>
    state.getMetadata(nodeType)
  );
  const slotNode = isDynamicProperty ? findNode(id) : undefined;
  // `isConnected` is only passed in the inspector; on the canvas read the
  // edge store, so a connected slot (typed by its edge) offers no picker.
  const isConnectedSelector = useIsConnectedSelector(id, property.name);
  const hasIncomingEdge = useNodes(isConnectedSelector);
  const canEditSlotType =
    isDynamicProperty &&
    !isConnected &&
    !hasIncomingEdge &&
    slotNode !== undefined &&
    !isSchemaDrivenDynamicNode(slotNode);
  const slotTypeValue = useMemo(
    () =>
      slotType(
        normalizeDynamicSlot(slotNode?.data?.dynamic_inputs?.[property.name])
      ),
    [slotNode, property.name]
  );
  const handleSlotTypeChange = useCallback(
    (type: TypeMetadata) => {
      handleUpdatePropertyType(property.name, type);
    },
    [handleUpdatePropertyType, property.name]
  );

  const appendsStaticInput = useAppendsStaticInput(nodeType, property.name);

  const hasTopRightPropertyActions =
    componentType === StringProperty ||
    componentType === JSONProperty ||
    componentType === CodeProperty ||
    componentType === DataframeProperty;

  const canvasResetButton =
    !isInspector && hasResetDefault && !isDocumentConstantNode(nodeType) ? (
      <Tooltip
        title={t("i18n-next39.nodeEditor.propertyInput.resetToDefault")}
        placement="top"
        disableInteractive
        disabled={!isChanged}
      >
        <span className="property-reset-anchor">
          <ToolbarIconButton
            className={`reset-button${isChanged ? " is-active" : ""}`}
            tooltip={t("i18n-next39.nodeEditor.propertyInput.resetToDefault")}
            ariaLabel={t("i18n-next39.nodeEditor.propertyInput.resetToDefault")}
            tabIndex={isChanged ? 0 : -1}
            disabled={!isChanged}
            onClick={handleResetToDefault}
            icon={<SettingsBackupRestoreIcon />}
          />
        </span>
      </Tooltip>
    ) : null;

  const inspectorResetSx = useMemo(
    () =>
      isChanged
        ? { color: theme.vars.palette.common.white }
        : {
            color: theme.vars.palette.text.disabled,
            "&.Mui-disabled": {
              opacity: 0.5,
              color: theme.vars.palette.text.disabled
            }
          },
    [isChanged, theme]
  );

  const inspectorResetButton =
    isInspector && hasResetDefault ? (
      <Tooltip
        title={t("i18n-next39.nodeEditor.propertyInput.resetToDefault")}
        placement="top"
        disableInteractive
      >
        <span className="inspector-reset-tooltip" style={INLINE_FLEX_STYLE}>
          <ToolbarIconButton
            className={`inspector-reset-button${isChanged ? " is-changed" : ""}`}
            ariaLabel={t("i18n-next39.nodeEditor.propertyInput.resetToDefault")}
            onClick={handleResetToDefault}
            disabled={!isChanged}
            size="small"
            icon={<SettingsBackupRestoreIcon />}
            sx={inspectorResetSx}
          />
        </span>
      </Tooltip>
    ) : null;

  const container = (
    <div
      className={`property-input-container${isChanged ? " value-changed" : ""}`}
      css={[
        containerCss,
        hasTopRightPropertyActions && !isInspector && RESET_BUTTON_OFFSET_CSS
      ]}
      onContextMenu={onContextMenu}
      onDoubleClick={handleDoubleClick}
    >
      <PropertyHandleTooltipContext.Provider value={property.type}>
        {isConnected && !appendsStaticInput && !isImageInputType(property) ? (
          <div
            className="property-connected-disabled"
            title={t("i18n-next39.nodeEditor.propertyInput.connectedInput")}
          >
            <div inert>{inputField}</div>
          </div>
        ) : (
          inputField
        )}
      </PropertyHandleTooltipContext.Provider>
      {canvasResetButton}
      {isDynamicProperty && !hideActionIcons && (
        <div className="action-icons">
          {canEditSlotType && (
            <DynamicSlotTypePicker
              propertyName={property.name}
              value={slotTypeValue}
              nodeMetadata={nodeMetadataForSlot}
              onChange={handleSlotTypeChange}
            />
          )}
          <ToolbarIconButton
            className="action-icon"
            tooltip={t("i18n-next39.nodeEditor.propertyInput.rename", {
              name: property.name
            })}
            ariaLabel={t("i18n-next39.nodeEditor.propertyInput.rename", {
              name: property.name
            })}
            onClick={handleEditNameClick}
            icon={<Edit />}
          />
          <ToolbarIconButton
            className="action-icon close"
            tooltip={t("i18n-next39.nodeEditor.propertyInput.delete", {
              name: property.name
            })}
            ariaLabel={t("i18n-next39.nodeEditor.propertyInput.delete", {
              name: property.name
            })}
            onClick={handleDeleteClick}
            icon={<Close />}
          />
        </div>
      )}
    </div>
  );

  if (!isInspector) {
    return container;
  }

  return (
    <InspectorHeaderResetProvider reset={inspectorResetButton}>
      {container}
    </InspectorHeaderResetProvider>
  );
};

export default memo(PropertyInput, (prev, next) => {
  if (
    prev.id !== next.id ||
    prev.nodeType !== next.nodeType ||
    prev.propertyIndex !== next.propertyIndex ||
    prev.isInspector !== next.isInspector ||
    prev.tabIndex !== next.tabIndex ||
    prev.isDynamicProperty !== next.isDynamicProperty ||
    prev.hideActionIcons !== next.hideActionIcons ||
    prev.isConnected !== next.isConnected ||
    prev.onValueChange !== next.onValueChange
  ) {
    return false;
  }
  if (!isEqual(prev.inspectorBatchNodeIds, next.inspectorBatchNodeIds)) {
    return false;
  }
  if (!isFieldRelevantDataEqual(prev.data, next.data, prev.isDynamicProperty)) {
    return false;
  }
  if (!isEqual(prev.value, next.value)) {
    return false;
  }
  return isEqual(prev.property, next.property);
});
