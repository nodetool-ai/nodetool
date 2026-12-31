import React from "react";
import { useTranslation } from "react-i18next";
import { CloseButton, Dialog } from "../ui_primitives";

import { ImageComparer } from "../widgets";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import "./ImageCompareDialog.css";

const ImageCompareDialog: React.FC = () => {
  const { t } = useTranslation(undefined, { keyPrefix: "i18n-next57" });
  const compareAssets = useAssetGridStore((state) => state.compareAssets);
  const closeCompareView = useAssetGridStore((state) => state.closeCompareView);

  if (!compareAssets) {
    return null;
  }

  const [assetA, assetB] = compareAssets;
  const imageAUrl = assetA.get_url || "";
  const imageBUrl = assetB.get_url || "";

  if (!imageAUrl || !imageBUrl) {
    return null;
  }

  return (
    <Dialog
      className="nt-web-image-compare-dialog-7d97df-styles"
      variant="fullscreen"
      open={compareAssets !== null}
      onClose={closeCompareView}
      aria-label={t("compare.compareImages")}
    >
      <div className="compare-container">
        <div className="actions">
          <CloseButton
            onClick={closeCompareView}
            tooltip={t("compare.close")}
            nodrag={false}
          />
        </div>
        <ImageComparer
          imageA={imageAUrl}
          imageB={imageBUrl}
          labelA={assetA.name || "A"}
          labelB={assetB.name || "B"}
          showLabels={true}
          showMetadata={true}
          initialMode="horizontal"
        />
      </div>
    </Dialog>
  );
};

export default ImageCompareDialog;

