import { memo, useCallback, useState, DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { PropertyProps } from "../node/PropertyInput";
import { ColumnDef, DataframeRef } from "../../stores/ApiTypes";
import DataTable from "../node/DataTable/DataTable";
import ColumnsManager from "../node/ColumnsManager";
import DataframeEditorModal from "./DataframeEditorModal";
import { ToolbarIconButton, EditorButton, ButtonGroup } from "../ui_primitives";
import { TableRowsIcon, OpenInFullIcon, UploadFileIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../utils/isEqual";
import { removeDataframeColumn } from "../../utils/csvDataframe";
import {
  parseDataframeFile,
  isSupportedDataframeFile
} from "../../utils/dataframeParsers";
import { useNotificationStore } from "../../stores/NotificationStore";
import "./DataframeProperty.css";

const DataframeProperty = ({
  value = { type: "dataframe" as const, uri: "" },
  onChange,
  nodeType: _nodeType,
  property
}: PropertyProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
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
