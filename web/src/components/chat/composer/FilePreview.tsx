import React from "react";
import { useTranslation } from "react-i18next";
import { InsertDriveFileIcon as FileIcon } from "@nodetool-ai/ui/icons";
import {
  Box,
  FlexColumn,
  ResponsiveImage,
  CloseButton,
  TruncatedText,
  BORDER_RADIUS,
  SPACING,
  ICON_SIZE
} from "../../ui_primitives";
import { DroppedFile } from "../types/chat.types";
import "./FilePreview.css";

const isDisplayableImage = (uri: string) =>
  /^data:image\/(jpeg|jpg|png|gif|webp|svg\+xml|bmp);base64,/.test(uri) ||
  /^https?:\/\//.test(uri) ||
  uri.startsWith("/");

interface FilePreviewProps {
  file: DroppedFile;
  onRemove: () => void;
}

const PREVIEW_SIZE = 48;

export const FilePreview: React.FC<FilePreviewProps> = React.memo(({ file, onRemove }) => {
  const { t } = useTranslation();
  return (
  <Box className="file-preview nt-web-file-preview-7e334a-sx-1" sx={{ width: PREVIEW_SIZE, height: PREVIEW_SIZE }}>
    {file.type.startsWith("image/") && isDisplayableImage(file.dataUri) ? (
      <ResponsiveImage
        locator={file.dataUri}
        alt={file.name}
        fit="cover"
        borderRadius={BORDER_RADIUS.sm}
        showErrorFallback
        sx={{ width: PREVIEW_SIZE, height: PREVIEW_SIZE }}
      />
    ) : (
      <FlexColumn
        className="file-icon-wrapper nt-web-file-preview-7e334a-sx-2"
        align="center"
        justify="center"
        title={file.name}
       
      >
        <FileIcon className="nt-web-file-preview-7e334a-sx-3" />
        <TruncatedText className="file-name nt-web-file-preview-7e334a-sx-4">{file.name}</TruncatedText>
      </FlexColumn>
    )}
    <CloseButton
      onClick={onRemove}
      tooltip={t("i18n-next54.composer.filePreview.remove", { name: file.name })}
      buttonSize="small"
      iconVariant="clear"
      nodrag={false}
      sx={{ top: -SPACING.xs, right: -SPACING.xs, "& .MuiSvgIcon-root, & .nt-icon": { fontSize: ICON_SIZE.xs } }} className="nt-web-file-preview-7e334a-sx-5"
    />
  </Box>
  );
});

FilePreview.displayName = "FilePreview";
