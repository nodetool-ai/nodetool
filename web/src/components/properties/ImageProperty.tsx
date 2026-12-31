import { useAsset } from "../../serverState/useAsset";
import PropertyLabel from "../node/PropertyLabel";
import { PropertyProps } from "../node/PropertyInput";
import PropertyDropzone from "./PropertyDropzone";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import isEqual from "../../utils/isEqual";
import { useUpstreamValue } from "../../hooks/nodes/useNodeIO";
import ImageRefPreview from "../node/ImageRefPreview";
import "./ImageProperty.css";

const ConnectedImagePreview = (props: PropertyProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next47" });
  const upstreamValue = useUpstreamValue(
    props.workflowId ?? "",
    props.nodeId,
    props.property.name
  );

  return (
    <div className="nt-web-image-property-94575b-connected-preview-styles">
      <ImageRefPreview
        value={upstreamValue}
        preferThumbnail
        placeholder={<div className="nt-web-image-property-94575b-awaiting-styles">{t("image.awaitingUpstream")}</div>}
      />
    </div>
  );
};

const ImageProperty = (props: PropertyProps) => {
  const id = `image-${props.property.name}-${props.propertyIndex}`;
  const { asset, uri } = useAsset({ image: props.value });

  return (
    <div
      className="image-property nt-web-image-property-94575b-inline-1"
     
    >
      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />
      {props.isConnected ? (
        <ConnectedImagePreview {...props} />
      ) : (
        <PropertyDropzone
          asset={asset}
          uri={uri}
          onChange={props.onChange}
          contentType="image"
          props={props}
        />
      )}
    </div>
  );
};

export default memo(ImageProperty, isEqual);
