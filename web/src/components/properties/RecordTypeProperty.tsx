/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { PropertyProps } from "../node/PropertyInput";
import { ColumnDef } from "../../stores/ApiTypes";
import ColumnsManager from "../node/ColumnsManager";
import { EditorButton, ButtonGroup, BORDER_RADIUS, getSpacingPx, SPACING } from "../ui_primitives";
// icons
import { TableRowsIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../utils/isEqual";

const styles = (theme: Theme) =>
  css({
    "&": {
      display: "flex",
      flexDirection: "column",
      gap: getSpacingPx(SPACING.md),
      padding: "0",
      backgroundColor: "transparent"
    },
    ".button-group": {
      display: "flex",
      gap: getSpacingPx(SPACING.md),
      marginBottom: getSpacingPx(SPACING.md)
    },
    button: {
      fontSize: theme.fontSizeSmaller,
      color: theme.vars.palette.grey[100],
      backgroundColor: theme.vars.palette.grey[600],
      border: 0,
      display: "flex",
      alignItems: "center",
      margin: 0,
      gap: getSpacingPx(SPACING.xs),
      padding: `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.xl)} 0 ${getSpacingPx(SPACING.md)}`,
      borderRadius: BORDER_RADIUS.sm
    },
    "button:hover": {
      color: theme.vars.palette.grey[0]
    },
    "button svg": {
      fontSize: theme.fontSizeSmall,
      "--nt-icon-size": theme.fontSizeSmall
    }
  });

const RecordTypeProperty = ({ value, onChange }: PropertyProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next47" });
  const theme = useTheme();
  if (value === undefined) {
    value = {
      columns: [],
      data: []
    };
  }
  const onChangeColumns = useCallback(
    (columns: ColumnDef[]) => {
      onChange({
        type: "record_type",
        ...value,
        columns
      });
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
      type: "record_type",
      ...value,
      columns: [...columns, newColumn]
    });
  }, [onChange, value]);

  return (
    <div css={styles(theme)}>
      <ButtonGroup className="button-group">
        <EditorButton onClick={addColumn}>
          <TableRowsIcon style={{ rotate: "90deg" }} /> {t("record.addColumn")}
        </EditorButton>
      </ButtonGroup>
      <ColumnsManager
        columns={value.columns || []}
        onChange={onChangeColumns}
              />
    </div>
  );
};

export default memo(RecordTypeProperty, isEqual);
