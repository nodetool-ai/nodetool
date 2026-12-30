import React, { useCallback, memo } from "react";
import { PropertyProps } from "../node/PropertyInput";
import PropertyLabel from "../node/PropertyLabel";
import ColorPicker from "../inputs/ColorPicker";
import isEqual from "../../utils/isEqual";
import { FlexRow } from "../ui_primitives";
import "./ColorProperty.css";

const ColorProperty: React.FC<PropertyProps> = ({
  property,
  value,
  propertyIndex,
  onChange
}) => {
  const handleColorChange = useCallback(
    (newColor: string | null) => {
      onChange({ type: "color", value: newColor });
    },
    [onChange]
  );

  // A color can arrive as `{type: "color", value}` or, from an app variable a
  // script filled, as the bare hex string.
  const color: string | null =
    typeof value === "string" ? value : (value?.value ?? null);

  return (
    <div className="property-wrapper">
      <PropertyLabel
        name={property.name}
        description={property.description}
        id={propertyIndex}
      />
      <FlexRow
        align="center"
        gap={2}
      >
        <ColorPicker
          color={color}
          onColorChange={handleColorChange}
          showCustom={true}
          isNodeProperty={true}
        />

        <span
          className="nt-web-color-property-1d314b-inline-1"
        >
          {color || "No color selected"}
        </span>
      </FlexRow>
    </div>
  );
};

export default memo(ColorProperty, isEqual);
