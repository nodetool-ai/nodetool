import { SPACING } from "../ui_primitives";
import { useAsset } from "../../serverState/useAsset";
import PropertyLabel from "../node/PropertyLabel";
import { PropertyProps } from "../node/PropertyInput";
import PropertyDropzone from "./PropertyDropzone";
import isEqual from "../../utils/isEqual";
import { memo } from "react";
import "./VideoProperty.css";

const VideoProperty = (props: PropertyProps) => {
  const id = `video-${props.property.name}-${props.propertyIndex}`;
  const { asset, uri } = useAsset({ video: props.value });
  const showRecorder =
    props.nodeType === "nodetool.input.VideoInput" ||
    props.nodeType === "nodetool.constant.Video";
  return (
    <div className="video-property nt-web-video-property-e3b099-styles">
      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />
      <PropertyDropzone
        asset={asset}
        uri={uri}
        onChange={props.onChange}
        contentType="video"
        props={props}
        showRecorder={showRecorder}
      />
    </div>
  );
};

export default memo(VideoProperty, isEqual);
