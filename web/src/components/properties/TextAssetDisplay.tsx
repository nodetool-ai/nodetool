import { useState, useCallback, useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useAssetStore } from "../../stores/AssetStore";
import TextEditorModal from "./TextEditorModal";
import { Tooltip, Text, getSpacingPx, SPACING } from "../ui_primitives";
import isEqual from "../../utils/isEqual";
import "./TextAssetDisplay.css";

const MAX_TEXT_LENGTH = 1000;
const MAX_TEXT_HEIGHT = 50;

interface TextAssetDisplayProps {
  assetId: string;
}

const TextAssetDisplay = ({ assetId }: TextAssetDisplayProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next47" });
  const getAsset = useAssetStore((state) => state.get);
  const [isExpanded, setIsExpanded] = useState(false);

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => !prev);
  }, []);

  const { data, error, isLoading } = useQuery({
    queryKey: ["textAsset", assetId],
    queryFn: async () => {
      const asset = await getAsset(assetId);
      if (!asset?.get_url) {throw new Error("Asset has no get_url");}
      const response = await fetch(asset.get_url);
      if (!response.ok) {throw new Error(`Failed to fetch asset: ${response.status}`);}
      return response.text();
    }
  });

  const memoizedModalText = useMemo(() => {
    return data ? data : "";
  }, [data]);

  const memoizedPreviewText = useMemo(() => {
    return data ? data.substring(0, MAX_TEXT_LENGTH) : t("text.loadingPreview");
  }, [data, t]);

  return (
    <div
      style={{
        width: "100%",
        padding: getSpacingPx(SPACING.md),
        maxHeight: MAX_TEXT_HEIGHT,
        overflow: "auto"
      }}
    >
      <Tooltip title={t("text.openEditor")}>
        <button type="button" className="button-expand" onClick={toggleExpand}>
          {isExpanded ? "↙" : "↗"}
        </button>
      </Tooltip>
      <Text
        className="text nt-web-text-asset-display-b9eae7-sx-1"
       
      >
        {error
          ? t("text.errorLoadingPreview")
          : isLoading
          ? t("text.loadingPreview")
          : memoizedPreviewText}
      </Text>

      {isExpanded && (
        <TextEditorModal
          value={memoizedModalText}
          onClose={toggleExpand}
          propertyName={t("text.asset")}
          propertyDescription={t("text.readOnly")}
          readOnly={true}
          isLoading={isLoading}
        />
      )}
    </div>
  );
};

export default memo(TextAssetDisplay, isEqual);
