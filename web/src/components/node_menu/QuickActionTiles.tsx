/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent
} from "react";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import useMetadataStore from "../../stores/MetadataStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import usePendingNodeCreateStore from "../../stores/PendingNodeCreateStore";
import {
  Tooltip,
  Text,
  BORDER_RADIUS,
  ICON_SIZE,
  MOTION,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import { NOTIFICATION_TIMEOUT_MEDIUM } from "../../config/constants";
import { useNodeTileDrag } from "../../hooks/nodes/useNodeTileDrag";
import {
  AI_TASK_ACTIONS,
  BASIC_ACTIONS,
  PROVIDER_ACTIONS,
  CONSTANT_NODES,
  type QuickActionDefinition
} from "./QuickActionTiles.constants";

/** Hover delay before a tile shows its description, so sweeping across the grid stays quiet. */
const TILE_TOOLTIP_DELAY_MS = 600;

const tileStyles = (theme: Theme) =>
  css({
    "&": {
      display: "flex",
      flexDirection: "column",
      gap: getSpacingPx(SPACING.lg),
      width: "100%",
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.md)}`,
      boxSizing: "border-box"
    },
    ".tiles-header": {
      marginBottom: getSpacingPx(SPACING.sm),
      padding: `0 ${getSpacingPx(SPACING.xs)}`
    },
    ".tiles-container": {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))",
      gridAutoRows: "1fr",
      gap: getSpacingPx(SPACING.sm),
      alignContent: "start",
      padding: getSpacingPx(SPACING.micro)
    },
    ".quick-tile": {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: getSpacingPx(SPACING.xs),
      minHeight: "68px",
      padding: getSpacingPx(SPACING.sm),
      borderRadius: BORDER_RADIUS.lg,
      cursor: "pointer",
      border: `1px solid ${theme.vars.palette.divider}`,
      background: theme.vars.palette.background.paper,
      transition: `${MOTION.border}, ${MOTION.background}, ${MOTION.transform}`,
      "&:hover": {
        borderColor: theme.vars.palette.primary.main,
        background: theme.vars.palette.action.hover
      },
      "&:focus-visible": {
        outline: `2px solid ${theme.vars.palette.primary.main}`,
        outlineOffset: "1px"
      },
      "&:active": {
        transform: "scale(0.97)"
      }
    },
    ".tile-icon": {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      "& > svg": {
        fontSize: ICON_SIZE.lg,
        "--nt-icon-size": `${ICON_SIZE.lg}px`
      }
    },
    ".tile-label": {
      fontWeight: 500,
      textAlign: "center",
      lineHeight: 1.3,
      color: theme.vars.palette.text.primary,
      maxWidth: "100%",
      overflow: "hidden",
      display: "-webkit-box",
      WebkitLineClamp: 2,
      WebkitBoxOrient: "vertical"
    }
  });

// Tooltips render in a portal outside the tile styles, so the hint is styled inline.
const TOOLTIP_HINT_STYLE: CSSProperties = {
  fontSize: "var(--fontSizeSmaller)",
  opacity: 0.75,
  marginTop: getSpacingPx(SPACING.xs)
};

/** First line of a node description, which is its one-sentence summary. */
const summaryOf = (description: string | undefined): string =>
  description?.split("\n")[0]?.trim() ?? "";

interface TileSectionProps {
  title: string;
  actions: QuickActionDefinition[];
  getDescription: (nodeType: string) => string;
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onMouseEnter: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onDragStart: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  translateAction: (key: string, label: string) => string;
  placeHint: string;
}

const TileSection = memo(function TileSection({
  title,
  actions,
  getDescription,
  onClick,
  onKeyDown,
  onMouseEnter,
  onDragStart,
  onDragEnd,
  translateAction,
  placeHint
}: TileSectionProps) {
  return (
    <section>
      <div className="tiles-header">
        <Text size="normal" weight={600}>
          {title}
        </Text>
      </div>
      <div className="tiles-container">
        {actions.map(({ key, label, nodeType, icon, iconColor }) => {
          const translatedLabel = translateAction(key, label);
          const description = getDescription(nodeType);
          return (
            <Tooltip
              key={key}
              delay={TILE_TOOLTIP_DELAY_MS}
              title={
                <div>
                  {description && <div>{description}</div>}
                  <div style={description ? TOOLTIP_HINT_STYLE : undefined}>
                    {placeHint}
                  </div>
                </div>
              }
              placement="top"
            >
              <div
                className="quick-tile"
                role="button"
                tabIndex={0}
                aria-label={translatedLabel}
                draggable
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onClick={onClick}
                onKeyDown={onKeyDown}
                onMouseEnter={onMouseEnter}
                data-node-type={nodeType}
                data-label={label}
              >
                <div className="tile-icon" style={{ color: iconColor }}>
                  {icon}
                </div>
                <Text size="small" className="tile-label">
                  {translatedLabel}
                </Text>
              </div>
            </Tooltip>
          );
        })}
      </div>
    </section>
  );
});

interface QuickActionTilesProps {
  /**
   * Which rows to show. The node menu puts "basics" above favorites and
   * recent nodes so the fundamental operations keep one place, and "more"
   * below them.
   */
  group?: "all" | "basics" | "more";
}

const QuickActionTiles = memo(function QuickActionTiles({
  group = "all"
}: QuickActionTilesProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const memoizedStyles = useMemo(() => tileStyles(theme), [theme]);

  const setHoveredNode = useNodeMenuStore((state) => state.setHoveredNode);
  const getMetadata = useMetadataStore((state) => state.getMetadata);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  // Route click-to-add via PendingNodeCreateStore so this component is safe
  // to render outside the editor's ReactFlowProvider.
  const requestCreate = usePendingNodeCreateStore((s) => s.requestCreate);

  const getDescription = useCallback(
    (nodeType: string) => summaryOf(getMetadata(nodeType)?.description),
    [getMetadata]
  );

  const { handleDragStart, handleDragEnd } = useNodeTileDrag();

  const createFromTile = useCallback(
    (tile: HTMLDivElement) => {
      const { nodeType, label } = tile.dataset;
      if (!nodeType) {
        return;
      }
      const metadata = getMetadata(nodeType);
      if (!metadata) {
        console.warn(`Metadata not found for node type: ${nodeType}`);
        addNotification({
          type: "warning",
          content: t("i18n-next50-node-menu.quickActions.metadataMissing", {
            name: label ?? nodeType
          }),
          timeout: NOTIFICATION_TIMEOUT_MEDIUM
        });
        return;
      }
      requestCreate(metadata);
    },
    [getMetadata, addNotification, requestCreate]
  );

  const handleTileClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      createFromTile(event.currentTarget);
    },
    [createFromTile]
  );

  const handleTileKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        createFromTile(event.currentTarget);
      }
    },
    [createFromTile]
  );

  const handleTileMouseEnter = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const nodeType = event.currentTarget.dataset.nodeType;
      const metadata = nodeType ? getMetadata(nodeType) : undefined;
      if (metadata) {
        setHoveredNode(metadata);
      }
    },
    [getMetadata, setHoveredNode]
  );

  const sectionProps = useMemo(
    () => ({
      getDescription,
      onClick: handleTileClick,
      onKeyDown: handleTileKeyDown,
      onMouseEnter: handleTileMouseEnter,
      onDragStart: handleDragStart,
      onDragEnd: handleDragEnd,
      translateAction: (key: string, label: string) =>
        t(`i18n-next50-node-menu.quickActions.action.${key}`, {
          defaultValue: label
        }),
      placeHint: t("i18n-next50-node-menu.common.placeHint")
    }),
    [
      getDescription,
      handleTileClick,
      handleTileKeyDown,
      handleTileMouseEnter,
      handleDragStart,
      handleDragEnd,
      t
    ]
  );

  return (
    <div css={memoizedStyles}>
      {group !== "more" && (
        <TileSection title={t("i18n-next50-node-menu.quickActions.basics")} actions={BASIC_ACTIONS} {...sectionProps} />
      )}
      {group !== "basics" && (
        <>
          <TileSection title={t("i18n-next50-node-menu.quickActions.aiNodes")} actions={AI_TASK_ACTIONS} {...sectionProps} />
          <TileSection
            title={t("i18n-next50-node-menu.quickActions.providerModels")}
            actions={PROVIDER_ACTIONS}
            {...sectionProps}
          />
          <TileSection title={t("i18n-next50-node-menu.quickActions.constants")} actions={CONSTANT_NODES} {...sectionProps} />
        </>
      )}
    </div>
  );
});

export default QuickActionTiles;
