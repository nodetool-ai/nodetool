import ReactDOM from "react-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";

import { Text, FlexColumn, ProgressBar, SPACING } from "../ui_primitives";
import { useAssetUpload } from "../../serverState/useAssetUpload";
import "./AssetUploadOverlay.css";

const AssetUploadOverlay = () => {
  const { t } = useTranslation(undefined, { keyPrefix: "i18n-next57" });
  const { files, isUploading, overallProgress, completed } = useAssetUpload(
    useShallow((state) => ({
      files: state.files,
      isUploading: state.isUploading,
      overallProgress: state.overallProgress,
      completed: state.completed
    }))
  );

  if (!isUploading) {
    return null;
  }

  return ReactDOM.createPortal(
    <div className="uploading-overlay nt-web-asset-upload-overlay-b24fa3-styles">
      <FlexColumn className="uploading-message" gap={SPACING.lg}>
        <Text size="big" weight={600}>
          {t("upload.uploadingAssets")}
        </Text>
        <ProgressBar
          value={overallProgress}
          label={t("upload.progress", { completed, count: files.length })}
        />
        <FlexColumn gap={SPACING.md} className="nt-web-asset-upload-overlay-b24fa3-sx-1">
          {files.map((file) => (
            <ProgressBar
              key={file.id}
              value={file.progress || 0}
              label={file.file.name}
              size="small"
            />
          ))}
        </FlexColumn>
      </FlexColumn>
    </div>,
    document.body
  );
};

export default AssetUploadOverlay;
