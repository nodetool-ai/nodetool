/**
 * Export a 3D model: the whole scene or the selected object, in one of the
 * export formats. One dialog in place of a ⋮ row per scope and format.
 */
import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import RadioGroup from "@mui/material/RadioGroup";

import {
  Caption,
  Dialog,
  FlexColumn,
  Radio,
  SPACING,
  Text
} from "../ui_primitives";
import { EXPORT_FORMATS, type ExportFormat } from "./exportModel";

export interface ModelExportDialogProps {
  open: boolean;
  onClose: () => void;
  /** Whether an object is selected, so the selection can be exported. */
  hasSelection: boolean;
  exporting: boolean;
  onExport: (format: ExportFormat, onlySelection: boolean) => void;
}

const ModelExportDialog = ({
  open,
  onClose,
  hasSelection,
  exporting,
  onExport
}: ModelExportDialogProps) => {
  const { t } = useTranslation();
  const [format, setFormat] = useState<ExportFormat>(EXPORT_FORMATS[0].format);
  const [onlySelection, setOnlySelection] = useState(false);

  // Opening with nothing selected always exports the scene.
  useEffect(() => {
    if (open && !hasSelection) {
      setOnlySelection(false);
    }
  }, [open, hasSelection]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("i18n-cont-model-editor-11.modelEditor.exportDialog.title")}
      confirmText={t("i18n-cont-model-editor-11.modelEditor.actions.export")}
      cancelText={t("common.cancel")}
      isLoading={exporting}
      onCancel={onClose}
      onConfirm={() => {
        onExport(format, onlySelection);
        onClose();
      }}
    >
      <FlexColumn gap={SPACING.lg}>
        <FlexColumn gap={SPACING.xs}>
          <Text weight={500}>
            {t("i18n-cont-model-editor-11.modelEditor.exportDialog.what")}
          </Text>
          <RadioGroup
            value={onlySelection ? "selection" : "scene"}
            onChange={(event) =>
              setOnlySelection(event.target.value === "selection")
            }
          >
            <Radio
              value="scene"
              compact
              label={t(
                "i18n-cont-model-editor-11.modelEditor.exportDialog.scene"
              )}
            />
            <Radio
              value="selection"
              compact
              disabled={!hasSelection}
              label={t(
                "i18n-cont-model-editor-11.modelEditor.exportDialog.selection"
              )}
            />
          </RadioGroup>
        </FlexColumn>
        <FlexColumn gap={SPACING.xs}>
          <Text weight={500}>
            {t("i18n-cont-model-editor-11.modelEditor.exportDialog.format")}
          </Text>
          <RadioGroup
            value={format}
            onChange={(event) => setFormat(event.target.value as ExportFormat)}
          >
            {EXPORT_FORMATS.map((info) => (
              <Radio
                key={info.format}
                value={info.format}
                compact
                label={
                  <span>
                    {info.label}{" "}
                    <Caption component="span">{info.detail}</Caption>
                  </span>
                }
              />
            ))}
          </RadioGroup>
        </FlexColumn>
      </FlexColumn>
    </Dialog>
  );
};

export default memo(ModelExportDialog);
