import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip, EditorButton, FlexRow } from "../../ui_primitives";
import { AddOutlinedIcon as AddIcon, FileDownloadIcon } from "@nodetool-ai/ui/icons";
import { CopyButton } from "../../ui_primitives";
import { CopyAssetButton } from "../../common/CopyAssetButton";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { isObjectLike, isString } from "../../../utils/typePredicates";
import "./PreviewActions.css";

type PreviewActionsProps = {
  onDownload: () => void;
  onAddToAssets: () => void;
  copyValue: unknown;
};

/**
 * Check if the value is a copyable asset (image, video, audio with a URI)
 * CopyAssetButton handles URL absolutization internally
 */
const getAssetInfo = (
  value: unknown
): { contentType: string; url: string } | null => {
  if (!value || !isObjectLike(value)) {
    return null;
  }

  const obj = value as Record<string, unknown>;
  if (obj.type && obj.uri && isString(obj.uri)) {
    const type = obj.type as string;
    if (type === "image") {
      return { contentType: "image/png", url: obj.uri };
    }
    if (type === "video") {
      return { contentType: "video/mp4", url: obj.uri };
    }
    if (type === "audio") {
      return { contentType: "audio/mpeg", url: obj.uri };
    }
  }

  if (Array.isArray(value) && value.length === 1) {
    return getAssetInfo(value[0]);
  }

  return null;
};

const PreviewActions: React.FC<PreviewActionsProps> = memo(({
  onDownload,
  onAddToAssets,
  copyValue
}) => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const assetInfo = useMemo(() => getAssetInfo(copyValue), [copyValue]);

  const handleCopyError = useCallback((_err: Error) => {
    addNotification({
      type: "error",
      content: t("i18n-next37.previewActions.copyFailed")
    });
  }, [addNotification, t]);

  return (
    <FlexRow
      className="actions nt-web-preview-actions-fb5096-sx-1"
      gap={1}
      align="center"
     
    >
      <Tooltip title={t("i18n-next37.previewActions.download")}>
        <EditorButton
          onClick={onDownload}
          className="action-button download"
          aria-label={t("i18n-next37.previewActions.download")}
        >
          <FileDownloadIcon />
        </EditorButton>
      </Tooltip>
      <Tooltip title={t("i18n-next37.previewActions.addToAssets")}>
        <EditorButton
          onClick={onAddToAssets}
          className="action-button"
          aria-label={t("i18n-next37.previewActions.addToAssets")}
        >
          <AddIcon />
        </EditorButton>
      </Tooltip>
      {assetInfo ? (
        <CopyAssetButton
          contentType={assetInfo.contentType}
          url={assetInfo.url}
          onCopyError={handleCopyError}
          className="action-button copy nt-web-preview-actions-copy"
          aria-label={t("i18n-next37.previewActions.copyAsset")}
        />
      ) : (
        <CopyButton
          value={copyValue}
          onCopyError={handleCopyError}
          className="action-button copy nt-web-preview-actions-copy"
          aria-label={t("i18n-next37.previewActions.copyOutput")}
        />
      )}
    </FlexRow>
  );
});

PreviewActions.displayName = "PreviewActions";

export default PreviewActions;
