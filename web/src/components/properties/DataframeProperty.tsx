/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { memo, useCallback, useState, DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { PropertyProps } from "../node/PropertyInput";
import { ColumnDef, DataframeRef } from "../../stores/ApiTypes";
import DataTable from "../node/DataTable/DataTable";
import ColumnsManager from "../node/ColumnsManager";
import DataframeEditorModal from "./DataframeEditorModal";
import { ToolbarIconButton, EditorButton, ButtonGroup, SPACING, Z_INDEX, getSpacingPx, dropZoneSurfaceStyle } from "../ui_primitives";
import { TableRowsIcon, OpenInFullIcon, UploadFileIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../utils/isEqual";
import { removeDataframeColumn } from "../../utils/csvDataframe";
import {
  parseDataframeFile,
  isSupportedDataframeFile
} from "../../utils/dataframeParsers";
import { useNotificationStore } from "../../stores/NotificationStore";

const styles = (theme: Theme) =>
  css({
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.md),
    padding: "0",
    marginBottom: getSpacingPx(SPACING.md),
    backgroundColor: "transparent",
    overflow: "hidden",
    position: "relative",
    ".property-header": {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      position: "relative"
    },
    ".dataframe-action-buttons": {
      position: "absolute",
      right: "1.5em",
      top: "-2px",
      zIndex: Z_INDEX.dropdown
    },
    ".dataframe-action-buttons .MuiIconButton-root": {
      margin: `0 0 0 ${theme.spacing(SPACING.sm)}`,
      padding: getSpacingPx(SPACING.xs),
      color: theme.vars.palette.primary.main,
      "&:hover": {
        color: theme.vars.palette.primary.light,
        backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.1)`
      }
    },
    ".dataframe-action-buttons .MuiIconButton-root svg": {
      fontSize: "var(--fontSizeNormal)",
      "--nt-icon-size": "var(--fontSizeNormal)"
    },
    ".button-group": {
      display: "flex",
      marginBottom: getSpacingPx(SPACING.md)
    },
    ".button-group button": {
      fontSize: theme.fontSizeSmall,
      fontFamily: theme.fontFamily2,
      wordSpacing: "-0.1em",
      backgroundColor: theme.vars.palette.grey[600],
      border: 0,
      color: theme.vars.palette.grey[100] + " !important",
      display: "flex",
      alignItems: "center",
      margin: 0,
      gap: getSpacingPx(SPACING.xs),
      padding: `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.xl)} 0 ${getSpacingPx(SPACING.md)}`,
      borderRadius: "0"
    },
    "button.add-column:hover": {
      color: theme.vars.palette.grey[0] + " !important"
    },
    "button.add-column svg": {
      fontSize: theme.fontSizeSmall,
      "--nt-icon-size": theme.fontSizeSmall,
      marginRight: getSpacingPx(SPACING.md)
    },
    ".dropzone": {
      position: "relative",
      minHeight: "50px",
      width: "100%",
      border: "0",
      textAlign: "center",
      ...dropZoneSurfaceStyle(theme),
      margin: `${theme.spacing(SPACING.sm)} 0`,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer"
    },
    ".dropzone-content": {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: getSpacingPx(SPACING.xs),
      padding: getSpacingPx(SPACING.xl)
    },
    ".dropzone-content svg": {
      fontSize: "var(--fontSizeBig)",
      "--nt-icon-size": "var(--fontSizeBig)",
      color: theme.vars.palette.grey[400]
    },
    ".dropzone-text": {
      fontSize: theme.fontSizeSmaller,
      fontFamily: theme.fontFamily2,
      textTransform: "uppercase",
      letterSpacing: "1px",
      color: theme.vars.palette.grey[500],
      lineHeight: "1.2"
    },
    ".dropzone-subtext": {
      fontSize: "var(--fontSizeSmaller)",
      fontFamily: theme.fontFamily2,
      color: theme.vars.palette.grey[600]
    }
  });

const DataframeProperty = ({
  value = { type: "dataframe" as const, uri: "" },
  onChange,
  nodeType: _nodeType,
  property
}: PropertyProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const theme = useTheme();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const addNotification = useNotificationStore((state) => state.addNotification);

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => {
      const next = !prev;
      if (next) {
        // Notify all other dataframe modals to close themselves
        window.dispatchEvent(new Event("close-dataframe-editor-modal"));
      }
      return next;
    });
  }, []);

  const onCellChange = useCallback(
    (df: DataframeRef) => {
      onChange(df);
    },
    [onChange]
  );

  const onChangeColumns = useCallback(
    (columns: ColumnDef[]) => {
      onChange({
        ...value,
        columns
      });
    },
    [value, onChange]
  );

  const onDeleteColumn = useCallback(
    (index: number) => {
      onChange(removeDataframeColumn(value, index));
    },
    [value, onChange]
  );

  const addColumn = useCallback(() => {
    const columns: ColumnDef[] = value.columns || [];
    const existingNames = new Set(columns.map((col) => col.name));
    let newColumnName = "Column 1";
    let counter = 1;
    while (existingNames.has(newColumnName)) {
      newColumnName = `Column ${counter}`;
      counter++;
    }
    const newColumn: ColumnDef = {
      name: newColumnName,
      data_type: "string",
      description: ""
    };
    onChange({
      ...value,
      columns: [...columns, newColumn]
    });
  }, [onChange, value]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback(
    async (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(false);

      const files = e.dataTransfer.files;
      if (files.length === 0) {
        return;
      }

      const file = files[0];

      if (!isSupportedDataframeFile(file)) {
        addNotification({
          type: "error",
          alert: true,
          content:
            t("dataframe.invalidFileType")
        });
        return;
      }

      setIsLoading(true);
      try {
        const dataframe = await parseDataframeFile(file);
        onChange(dataframe);
      } catch (error) {
        addNotification({
          type: "error",
          alert: true,
          content: t("dataframe.parseFailed", {
            error: error instanceof Error ? error.message : t("dataframe.unknownError")
          })
        });
      } finally {
        setIsLoading(false);
      }
    },
    [onChange, addNotification, t]
  );

  const hasData =
    (value.columns && value.columns.length > 0) ||
    (value.data && value.data.length > 0);

  return (
    <div
      className="dataframe-editor"
      css={styles(theme)}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="property-header">
        <ButtonGroup className="button-group">
          <EditorButton className="add-column" onClick={addColumn}>
            <TableRowsIcon style={{ rotate: "90deg" }} /> {t("dataframe.addColumn")}
          </EditorButton>
        </ButtonGroup>
        {isHovered && (
          <div className="dataframe-action-buttons">
            <ToolbarIconButton tooltip={t("dataframe.openEditor")} icon={<OpenInFullIcon />} onClick={toggleExpand} size="small" />
          </div>
        )}
      </div>

      <div
        className={`dropzone ${isDragOver ? "drag-over" : ""}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="dropzone-content">
          <UploadFileIcon />
          <span className="dropzone-text">
            {isLoading ? t("dataframe.loading") : t("dataframe.dropFile")}
          </span>
          <span className="dropzone-subtext">{t("dataframe.supportedFiles")}</span>
        </div>
      </div>

      {hasData && (
        <>
          <ColumnsManager
            columns={value.columns || []}
            onChange={onChangeColumns}
            onDeleteColumn={onDeleteColumn}
                      />
          <DataTable
            dataframe={value}
            onChange={onCellChange}
            editable={true}
          />
        </>
      )}

      {isExpanded && (
        <DataframeEditorModal
          value={value}
          onChange={onChange}
          onClose={toggleExpand}
          propertyName={property.name}
          propertyDescription={property.description ?? undefined}
        />
      )}
    </div>
  );
};

export default memo(DataframeProperty, isEqual);
