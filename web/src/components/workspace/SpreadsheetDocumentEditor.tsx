/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import type { Asset, DataframeRef } from "../../stores/ApiTypes";
import { useAssetStore } from "../../stores/AssetStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useContextCommands } from "../../hooks/useContextCommands";
import type { ContextCommand } from "../../stores/CommandMenuStore";
import DataTable from "../node/DataTable/DataTable";
import ErrorBanner from "../support/ErrorBanner";
import {
  DocumentBar,
  FlexColumn,
  LoadingSpinner,
  SelectField,
  SaveStatus,
  EmptyState
} from "../ui_primitives";
import type { DocumentBarRender } from "../ui_primitives";
import { DocumentSaveButton, explicitSaveStatus } from "./documentBarParts";
import { arrayBufferToBase64 } from "@nodetool-ai/editor-kit/audioSample";
import { isMac } from "../../utils/platform";
import isEqual from "../../utils/isEqual";
import {
  applyDataframeToWorksheet,
  loadWorkbook,
  workbookToBytes,
  worksheetToDataframe
} from "../../utils/xlsxDataframe";

const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const spreadsheetAssetKey = (id: string) => ["spreadsheetAsset", id] as const;

interface SpreadsheetDocumentEditorProps {
  asset: Asset;
  /** Show the workbook without editing or saving. */
  readOnly?: boolean;
  /** Whether the editor's tab is on screen; lists its commands in the Cmd+K menu. */
  active?: boolean;
  /** Draws the document bar. Defaults to a bar titled with the asset name. */
  documentBar?: DocumentBarRender;
}

const styles = (theme: Theme) =>
  css({
    width: "100%",
    height: "100%",
    backgroundColor: theme.vars.palette.background.default,
    color: theme.vars.palette.text.primary,
    ".table-host": {
      flex: 1,
      minHeight: 0,
      overflow: "hidden",
      ".datatable.nowheel": {
        height: "100%"
      },
      ".datatable.nowheel > .datatable": {
        flex: 1,
        minHeight: 0
      }
    }
  });

/**
 * The table editor for an Excel (.xlsx) asset. Each worksheet opens in the
 * DataTable editor, first row as header; a picker switches sheets and keeps
 * each sheet's edits. Saving writes only the changed cells back into the
 * workbook, so other sheets, styles and untouched formulas survive. The save
 * status and Save sit in the document bar, the sheet picker in the table.
 */
const SpreadsheetDocumentEditor = ({
  asset,
  readOnly = false,
  active = false,
  documentBar
}: SpreadsheetDocumentEditorProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const editorStyles = useMemo(() => styles(theme), [theme]);
  const queryClient = useQueryClient();
  const update = useAssetStore((state) => state.update);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const getUrl = asset.get_url ?? undefined;

  const {
    data: persisted,
    isLoading,
    error
  } = useQuery({
    queryKey: spreadsheetAssetKey(asset.id),
    enabled: !!getUrl,
    staleTime: Infinity,
    queryFn: async () => {
      if (!getUrl) {
        throw new Error("Spreadsheet asset has no download URL");
      }
      const response = await fetch(getUrl);
      if (!response.ok) {
        throw new Error(`Failed to load spreadsheet: ${response.status}`);
      }
      const bytes = await response.arrayBuffer();
      return { bytes, workbook: await loadWorkbook(bytes) };
    }
  });

  const workbook = persisted?.workbook;

  // The dataframe each sheet was read as; edits are diffed against it on save.
  const loadedSheets = useMemo(
    () => (workbook?.worksheets ?? []).map(worksheetToDataframe),
    [workbook]
  );
  const [sheetIndex, setSheetIndex] = useState(0);
  const [edits, setEdits] = useState<Record<number, DataframeRef>>({});

  const activeIndex = sheetIndex < loadedSheets.length ? sheetIndex : 0;
  const dataframe = edits[activeIndex] ?? loadedSheets[activeIndex];
  const isDirty = useMemo(
    () =>
      Object.entries(edits).some(
        ([index, df]) => !isEqual(df, loadedSheets[Number(index)])
      ),
    [edits, loadedSheets]
  );

  const handleChange = useCallback(
    (df: DataframeRef) => {
      setEdits((current) => ({ ...current, [activeIndex]: df }));
    },
    [activeIndex]
  );

  const saveMutation = useMutation({
    mutationFn: async (snapshot: Record<number, DataframeRef>) => {
      if (!persisted) {
        throw new Error("Spreadsheet is not loaded");
      }
      const savedWorkbook = await loadWorkbook(persisted.bytes);
      for (const [index, df] of Object.entries(snapshot)) {
        const i = Number(index);
        applyDataframeToWorksheet(savedWorkbook.worksheets[i], loadedSheets[i], df);
      }
      const bytes = await workbookToBytes(savedWorkbook);
      await update({
        id: asset.id,
        data: arrayBufferToBase64(bytes),
        data_encoding: "base64",
        content_type: XLSX_CONTENT_TYPE
      });
      return { bytes, workbook: savedWorkbook };
    },
    onSuccess: (saved, snapshot) => {
      queryClient.setQueryData(spreadsheetAssetKey(asset.id), saved);
      setEdits((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([index, df]) => df !== snapshot[Number(index)]
          )
        )
      );
      addNotification({
        type: "success",
        alert: true,
        content: `Saved ${asset.name}`,
        dismissable: false
      });
    },
    onError: (saveError) => {
      addNotification({
        type: "error",
        alert: true,
        content: `Failed to save ${asset.name}: ${saveError.message}`,
        dismissable: false
      });
    }
  });
  const isSaving = saveMutation.isPending;

  const handleSave = useCallback(() => {
    if (readOnly || !isDirty || isSaving) {
      return;
    }
    saveMutation.mutate(edits);
  }, [readOnly, isDirty, isSaving, saveMutation, edits]);

  const menuCommands = useMemo<ContextCommand[]>(
    () =>
      isDirty && !isSaving && !readOnly
        ? [
            {
              id: "save",
              label: t("i18n-next51.common.save"),
              run: handleSave,
              shortcut: isMac() ? "⌘S" : "Ctrl+S"
            }
          ]
        : [],
    [isDirty, isSaving, readOnly, handleSave, t]
  );
  useContextCommands("Spreadsheet", menuCommands, active);

  const sheetOptions = useMemo(
    () =>
      (workbook?.worksheets ?? []).map((sheet, index) => ({
        value: index,
        label: sheet.name
      })),
    [workbook]
  );

  const barSlots = readOnly
    ? {}
    : {
        status: (
          <SaveStatus
            state={explicitSaveStatus({
              saving: isSaving,
              dirty: isDirty,
              failed: saveMutation.isError
            })}
            onRetry={handleSave}
          />
        ),
        actions: (
          <DocumentSaveButton
            onSave={handleSave}
            saving={isSaving}
            disabled={!isDirty}
          />
        )
      };
  const bar = documentBar ? (
    documentBar(barSlots)
  ) : (
    <DocumentBar title={asset.name ?? ""} {...barSlots} />
  );

  const body = () => {
    if (error) {
      return (
        <FlexColumn
          fullWidth
          fullHeight
          sx={{ alignItems: "center", justifyContent: "center" }}
        >
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Spreadsheet failed to load",
              errorText: error.message
            }}
          >
            {t("i18n-next51.spreadsheet.loadError")}
          </ErrorBanner>
        </FlexColumn>
      );
    }
    if (isLoading || !workbook) {
      return (
        <FlexColumn
          fullWidth
          fullHeight
          sx={{ alignItems: "center", justifyContent: "center" }}
        >
          <LoadingSpinner />
        </FlexColumn>
      );
    }
    if (!dataframe) {
      return (
        <FlexColumn
          fullWidth
          fullHeight
          sx={{ alignItems: "center", justifyContent: "center" }}
        >
          <EmptyState
            size="small"
            variant="no-data"
            title={t("i18n-next51.spreadsheet.noSheets")}
          />
        </FlexColumn>
      );
    }

    return (
      <div className="table-host">
        <DataTable
          // Each sheet gets its own table and undo history.
          key={activeIndex}
          dataframe={dataframe}
          editable={!readOnly}
          isModalMode
          onChange={readOnly ? undefined : handleChange}
          toolbarEnd={
            sheetOptions.length > 1 ? (
              <SelectField
                className="sheet-select"
                label={t("i18n-next51.spreadsheet.sheet")}
                hideLabel
                size="small"
                value={activeIndex}
                options={sheetOptions}
                onChange={(value) => setSheetIndex(Number(value))}
              />
            ) : undefined
          }
        />
      </div>
    );
  };

  return (
    <FlexColumn css={editorStyles}>
      {bar}
      {body()}
    </FlexColumn>
  );
};

export default SpreadsheetDocumentEditor;
