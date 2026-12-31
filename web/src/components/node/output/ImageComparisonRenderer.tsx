import React, { useMemo, useRef, memo } from "react";
import { useTranslation } from "react-i18next";
import { ImageComparer } from "../../widgets";
import { createImageUrl, ImageData } from "../../../utils/imageUtils";
import "./output.css";

export interface ImageComparisonData {
  type: "image_comparison";
  image_a: {
    uri?: string;
    data?: ImageData;
  };
  image_b: {
    uri?: string;
    data?: ImageData;
  };
  label_a?: string;
  label_b?: string;
}

interface ImageComparisonRendererProps {
  value: ImageComparisonData;
}

export const ImageComparisonRenderer: React.FC<ImageComparisonRendererProps> = ({
  value
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next106" });
  const blobUrlARef = useRef<string | null>(null);
  const blobUrlBRef = useRef<string | null>(null);

  const { imageAUrl, imageBUrl } = useMemo(() => {
    const resultA = createImageUrl(value.image_a, blobUrlARef.current);
    const resultB = createImageUrl(value.image_b, blobUrlBRef.current);

    blobUrlARef.current = resultA.blobUrl;
    blobUrlBRef.current = resultB.blobUrl;

    return { imageAUrl: resultA.url, imageBUrl: resultB.url };
  }, [value.image_a, value.image_b]);

  if (!imageAUrl || !imageBUrl) {
    return <div>{t("imageComparison.missingData")}</div>;
  }

  return (
    <div className="nt-image-comparison-wrap">
      <ImageComparer
        imageA={imageAUrl}
        imageB={imageBUrl}
        labelA={value.label_a || t("imageComparison.labelA")}
        labelB={value.label_b || t("imageComparison.labelB")}
        showLabels={true}
        showMetadata={true}
        initialMode="horizontal"
      />
    </div>
  );
};

export default memo(ImageComparisonRenderer);

