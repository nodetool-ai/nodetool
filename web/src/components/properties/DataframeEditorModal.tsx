import ReactDOM from "react-dom";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { CloseOutlinedIcon as CloseIcon, FullscreenIcon, FullscreenExitIcon, TableRowsIcon, SearchIcon } from "@nodetool-ai/ui/icons";

import {
  Tooltip,
  SPACING,
  ResizeHandle,
  NavButton,
  NodeTextField,
  CloseButton as CloseButtonPrimitive
} from "../ui_primitives";
import isEqual from "../../utils/isEqual";
import { removeDataframeColumn } from "../../utils/csvDataframe";
import { TOOLBAR_WIDTH } from "../../config/constants";
import Markdown from "react-markdown";

import { useCombo } from "../../stores/KeyPressedStore";
import { useFullscreenMode } from "../../hooks/editor/useFullscreenMode";
import { useModalResize } from "../../hooks/editor/useModalResize";
import { ColumnDef, DataframeRef } from "../../stores/ApiTypes";
import DataTable from "../node/DataTable/DataTable";
import ColumnsManager from "../node/ColumnsManager";
import "./DataframeEditorModal.css";

interface DataframeEditorModalProps {
  value: DataframeRef;
  onChange: (df: DataframeRef) => void;
  onClose: () => void;
  propertyName: string;
  propertyDescription?: string;
  readOnly?: boolean;
}

const DataframeEditorModal = ({
  value,
  onChange,
  onClose,
  propertyName,
  propertyDescription,
  readOnly = false
}: DataframeEditorModalProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const modalOverlayRef = useRef<HTMLDivElement>(null);

  const { isFullscreen, toggleFullscreen } = useFullscreenMode({
    storageKey: "dataframeEditorModal_fullscreen"
  });

  const { modalHeight, resizeBy, minHeight, maxHeight } = useModalResize({
    storageKey: "dataframeEditorModal_height",
    defaultHeight: Math.min(500, window.innerHeight - 200)
  });

  const [localValue, setLocalValue] = useState<DataframeRef>(value);
  const [searchFilter, setSearchFilter] = useState("");

  const handleClearSearch = useCallback(() => {
    setSearchFilter("");
  }, []);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleDataframeChange = useCallback(
    (df: DataframeRef) => {
      setLocalValue(df);
      onChange(df);
    },
    [onChange]
  );

  const onCellChange = useCallback(
    (df: DataframeRef) => {
      handleDataframeChange(df);
    },
    [handleDataframeChange]
  );

  const onChangeColumns = useCallback(
    (columns: ColumnDef[]) => {
      handleDataframeChange({
        ...localValue,
        columns
      });
    },
    [localValue, handleDataframeChange]
  );

  const onDeleteColumn = useCallback(
    (index: number) => {
      handleDataframeChange(removeDataframeColumn(localValue, index));
    },
    [localValue, handleDataframeChange]
  );

  const addColumn = useCallback(() => {
    const columns = localValue.columns || [];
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
    handleDataframeChange({
      ...localValue,
      columns: [...columns, newColumn]
    });
  }, [handleDataframeChange, localValue]);

  const handleOverlayClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === modalOverlayRef.current) {
      onClose();
    }
  }, [onClose]);

  useCombo(["escape"], onClose);

  // Close signal from other modals so only one modal is active
  useEffect(() => {
    const handler = () => {
      onClose();
    };
    window.addEventListener("close-dataframe-editor-modal", handler);
    return () =>
      window.removeEventListener("close-dataframe-editor-modal", handler);
  }, [onClose]);

  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchFilter(e.target.value);
  }, []);

  const content = (
    <div
      className="dataframe-editor-modal"
      style={
        {
          "--nt-toolbar-offset": `${TOOLBAR_WIDTH + 1}px`
        } as React.CSSProperties
      }
    >
      <div
        className={`modal-overlay ${isFullscreen ? "fullscreen" : ""}`}
        role="presentation"
        onClick={handleOverlayClick}
        ref={modalOverlayRef}
      >
        <div
          className={`modal-content ${isFullscreen ? "fullscreen" : ""}`}
          role="dialog"
          aria-modal="true"
          style={{ height: isFullscreen ? "100vh" : modalHeight }}
        >
          <div className="modal-header">
            <div className="title-and-description">
              <h4 className="title">{propertyName}</h4>
              {propertyDescription && (
                <div className="description">
                  <Markdown>{propertyDescription}</Markdown>
                </div>
              )}
            </div>
            <div className="actions">
              <div className="toolbar-group">
                <Tooltip
                  title={isFullscreen ? t("dataframe.exitFullscreen") : t("dataframe.fullscreen")}
                >
                  <button
                    type="button"
                    className="button"
                    onClick={toggleFullscreen}
                    aria-label={isFullscreen ? t("dataframe.exitFullscreen") : t("dataframe.fullscreen")}
                  >
                    {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
                  </button>
                </Tooltip>
                <Tooltip
                  title={t("dataframe.closeEditor")}
                  shortcut={["Esc"]}
                >
                  <button
                    type="button"
                    className="button button-close"
                    onClick={onClose}
                    aria-label={t("dataframe.closeEditor")}
                  >
                    <CloseIcon />
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>

          <div className="modal-body">
            <div className="editor-content">
              {!readOnly && (
                <div className="columns-section">
                  <div className="add-column-group">
                    <NavButton 
                      className="add-column" 
                      onClick={addColumn}
                      icon={<TableRowsIcon style={{ rotate: "90deg" }} />}
                      label={t("dataframe.addColumn")}
                    />
                  </div>
                  <ColumnsManager
                    columns={localValue.columns || []}
                    onChange={onChangeColumns}
                    onDeleteColumn={onDeleteColumn}
                                      />
                </div>
              )}
              <div className="table-section">
                <div className="search-bar">
                  <NodeTextField
                    placeholder={t("dataframe.searchTable")}
                    value={searchFilter}
                    onChange={handleSearchChange}
                    InputProps={{
                      startAdornment: <SearchIcon />,
                      endAdornment: searchFilter ? (
                        <CloseButtonPrimitive
                          buttonSize="small"
                          onClick={handleClearSearch}
                          tooltip={t("dataframe.clearSearch")}
                        />
                      ) : null
                    }}
                  />
                </div>
                <DataTable
                  dataframe={localValue}
                  onChange={readOnly ? undefined : onCellChange}
                  editable={!readOnly}
                  isModalMode={true}
                  searchFilter={searchFilter}
                />
              </div>
            </div>
          </div>

          <ResizeHandle
            orientation="horizontal"
            edge="end"
            value={modalHeight}
            min={minHeight}
            max={maxHeight}
            thickness={SPACING.md}
            grip
            ariaLabel={t("dataframe.resizeEditor")}
            onResize={resizeBy}
          />
        </div>
      </div>
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
};

export default memo(DataframeEditorModal, isEqual);
