import React, { memo } from "react";
import { useTheme } from "@mui/material/styles";

import {
  Box,
  Caption,
  Chip,
  CONTROL,
  FlexRow,
  SPACING,
  Text,
  Tooltip,
  selectableRowStyles,
  selectedRowStyles
} from "../../ui_primitives";
import "./ModelMenuNavItem.css";

interface ModelMenuNavItemProps {
  label: string;
  icon: React.ReactNode;
  selected: boolean;
  onClick: (event: React.MouseEvent<HTMLElement>) => void;
  /** Number of models behind the entry, shown at the end of the row. */
  count?: number;
  /** Replaces the count, e.g. a missing-key warning. */
  trailing?: React.ReactNode;
  /** A disabled provider: still selectable, drawn in `text.disabled`. */
  dimmed?: boolean;
  /** Explains a dimmed or flagged entry. */
  tooltip?: string;
  /** "horizontal" draws a filter chip for the mobile strip. */
  orientation?: "vertical" | "horizontal";
  className?: string;
  onContextMenu?: (event: React.MouseEvent<HTMLElement>) => void;
  "data-provider"?: string;
}

/**
 * One entry in the model picker's sidebar: All models, Favorites, Recent or a
 * provider. A list row on desktop, a filter chip in the mobile strip.
 */
const ModelMenuNavItem: React.FC<ModelMenuNavItemProps> = ({
  label,
  icon,
  selected,
  onClick,
  count,
  trailing,
  dimmed = false,
  tooltip,
  orientation = "vertical",
  className,
  onContextMenu,
  "data-provider": dataProvider
}) => {
  const theme = useTheme();

  if (orientation === "horizontal") {
    return (
      <Chip
        className={[className, "nt-web-model-menu-nav-item-7cfbf5-sx-1"].filter(Boolean).join(" ")}
        label={label}
        icon={
          <FlexRow
            align="center"
            className="nt-web-model-menu-nav-item-7cfbf5-sx-2"
          >
            {icon}
          </FlexRow>
        }
        compact
        active={selected}
        onClick={onClick}
        onContextMenu={onContextMenu}
        data-provider={dataProvider}
        sx={{ opacity: dimmed ? 0.6 : 1 }}
      />
    );
  }

  const row = (
    <Box
      component="button"
      type="button"
      className={[className, selected ? "Mui-selected" : ""].filter(Boolean).join(" ") || undefined}
      aria-current={selected ? "true" : undefined}
      onClick={onClick}
      onContextMenu={onContextMenu}
      data-provider={dataProvider}
      sx={{
        ...selectableRowStyles(theme, { selected }),
        ...(selected ? selectedRowStyles(theme) : undefined),
        display: "flex",
        alignItems: "center",
        boxSizing: "border-box",
        width: "100%",
        border: "none",
        textAlign: "left",
        fontFamily: "inherit",
        color: "inherit",
        minHeight: CONTROL.height.md,
        px: SPACING.md,
        py: 0,
        gap: SPACING.md,
        flexGrow: 0
      }}
    >
      <FlexRow
        align="center"
        justify="center"
        sx={{ color: dimmed ? "text.disabled" : "text.secondary", opacity: dimmed ? 0.6 : 1 }} className="nt-web-model-menu-nav-item-7cfbf5-sx-3"
      >
        {icon}
      </FlexRow>
      <Text
        size="small"
        weight={500}
        truncate
        sx={{ color: dimmed ? "text.disabled" : "text.primary" }} className="nt-web-model-menu-nav-item-7cfbf5-sx-4"
      >
        {label}
      </Text>
      {trailing ??
        (count !== undefined && count > 0 && (
          <Caption className="nt-web-model-menu-nav-item-7cfbf5-sx-5">
            {count}
          </Caption>
        ))}
    </Box>
  );

  return tooltip ? (
    <Tooltip title={tooltip} placement="right">
      {row}
    </Tooltip>
  ) : (
    row
  );
};

export default memo(ModelMenuNavItem);
