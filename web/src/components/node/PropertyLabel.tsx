import React, { memo, useContext, useMemo } from "react";
import { titleizeString } from "../../utils/titleizeString";
import isEqual from "../../utils/isEqual";
import { Tooltip } from "../ui_primitives";
import { TypeMetadata } from "../../stores/ApiTypes";
import HandleTooltip from "../HandleTooltip";
import { useEditorScope } from "../editor_ui";
import {
  useInspectorHeaderActions,
  useInspectorHeaderReset,
  useInspectorHeaderSupplemental
} from "../../contexts/InspectorPropertyHeaderContext";
import { FlexRow } from "../ui_primitives";
import { PropertyHandleTooltipContext } from "../../contexts/PropertyHandleTooltipContext";
import { TOOLTIP_DESCRIPTION_DELAY } from "../../config/constants";
import "./PropertyLabel.css";

interface PropertyLabelProps {
  id: string;
  name: string;
  description?: string | null;
  isDynamicProperty?: boolean;
  /**
   * Whether to display the tooltip. Defaults to true. When set to false the
   * tooltip content is omitted so nothing is rendered when the user hovers
   * the label.
   */
  showTooltip?: boolean;
  /**
   * Controls the density/spacing of the label. When "compact", removes the bottom margin.
   * Defaults to "normal".
   */
  density?: "compact" | "normal";
  /**
   * When true, shows the description as inline text below the label instead
   * of only in a tooltip. Useful in the Inspector where there is more space.
   */
  showDescriptionInline?: boolean;
  handleTooltipType?: TypeMetadata;
  handleTooltipPosition?: "left" | "right";
}

const PropertyLabel: React.FC<PropertyLabelProps> = ({
  id,
  name,
  description,
  showTooltip = true,
  isDynamicProperty = false,
  density = "normal",
  showDescriptionInline = false,
  handleTooltipType,
  handleTooltipPosition = "left"
}) => {
  const contextHandleTooltipType = useContext(PropertyHandleTooltipContext);
  const resolvedHandleTooltipType = handleTooltipType ?? contextHandleTooltipType;
  const scope = useEditorScope();
  const formattedName = useMemo(() => {
    if (isDynamicProperty) {
      return name;
    }
    return titleizeString(name);
  }, [name, isDynamicProperty]);

  const isInspector = scope === "inspector";
  const headerActions = useInspectorHeaderActions();
  const headerReset = useInspectorHeaderReset();
  const headerSupplemental = useInspectorHeaderSupplemental();
  const hasHeaderActions =
    isInspector &&
    (headerActions != null ||
      headerReset != null ||
      headerSupplemental != null);
  // Only show inline descriptions when explicitly requested, not automatically in inspector
  const shouldShowInlineDescription = showDescriptionInline && !isInspector;
  const label = (
    <label draggable={false} htmlFor={id}>
      {formattedName}
    </label>
  );

  const labelWithTooltip = resolvedHandleTooltipType ? (
    <HandleTooltip
      typeMetadata={resolvedHandleTooltipType}
      paramName={name}
      handlePosition={handleTooltipPosition}
      variant="property"
    >
      {label}
    </HandleTooltip>
  ) : (
    <Tooltip
      title={showTooltip ? description || "" : ""}
      delay={TOOLTIP_DESCRIPTION_DELAY}
      placement="left"
      slotProps={{
        popper: {
          modifiers: [
            {
              name: "offset",
              options: {
                offset: density === "compact" ? [0, 64] : [0, 16]
              }
            }
          ]
        }
      }}
      disableInteractive
    >
      {label}
    </Tooltip>
  );

  const labelBlock = (
    <>
      {hasHeaderActions ? (
        <FlexRow
          className="property-label-row nt-web-property-label-4942c2-sx-1"
          align="center"
          gap={0.5}
         
        >
          <div className="property-label-main nt-web-property-label-4942c2-label-main-styles">
            {labelWithTooltip}
          </div>
          <FlexRow
            className="property-label-actions inspector-header-toolbar inspector-toolbar-hoverable nt-web-property-label-4942c2-sx-2"
            align="center"
            gap={0.5}
           
          >
            {headerSupplemental}
            {headerReset}
            {headerActions}
          </FlexRow>
        </FlexRow>
      ) : (
        labelWithTooltip
      )}
      {shouldShowInlineDescription && description && (
        <span className="nt-web-property-label-4942c2-inline-description-styles">{description}</span>
      )}
    </>
  );

  return (
    <div
      className={`property-label${hasHeaderActions ? " property-label-with-actions" : ""}`}
      data-density={density}
    >
      {labelBlock}
    </div>
  );
};

export default memo(PropertyLabel, isEqual);
