import { memo } from "react";

import PropertyLabel from "../node/PropertyLabel";
import { PropertyProps } from "../node/PropertyInput";
import TextAssetDisplay from "./TextAssetDisplay";
import isEqual from "../../utils/isEqual";
import "./TextProperty.css";

const TextProperty = (props: PropertyProps) => {
  const id = `textfield-${props.property.name}-${props.propertyIndex}`;
  const assetId: string | undefined = props.value?.asset_id ?? undefined;
  return (
    <div
     
      className="nowheel nopan nt-web-text-property-b7c924-styles"
      style={{
        width: "100%",
        padding: "0",
        margin: "0"
      }}
    >
      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />
      {assetId && <TextAssetDisplay assetId={assetId} />}
    </div>
  );
};

export default memo(TextProperty, isEqual);
