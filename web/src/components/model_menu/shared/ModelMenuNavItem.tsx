import React, { memo } from "react";

import {
  Box,
  Caption,
  Chip,
  FlexRow,
  Text,
  Tooltip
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
  if (orientation === "horizontal") {
    return (
      <Chip
        className={[
          className,
          "nt-web-model-menu-nav-item-7cfbf5-sx-1",
          dimmed ? "nt-model-menu-nav-item--dimmed" : ""
        ]
          .filter(Boolean)
          .join(" ")}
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
      />
    );
  }

  const row = (
    <Box
      component="button"
      type="button"
      className={[
        "nt-model-menu-nav-item-row",
        className,
        selected ? "Mui-selected" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      aria-current={selected ? "true" : undefined}
      onClick={onClick}
      onContextMenu={onContextMenu}
      data-provider={dataProvider}
    >
      <FlexRow
        align="center"
        justify="center"
        className={`nt-web-model-menu-nav-item-7cfbf5-sx-3${dimmed ? " nt-model-menu-nav-item-icon--dimmed" : ""}`}
      >
        {icon}
      </FlexRow>
      <Text
        size="small"
        weight={500}
        truncate
        className={`nt-web-model-menu-nav-item-7cfbf5-sx-4${dimmed ? " nt-model-menu-nav-item-label--dimmed" : ""}`}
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
