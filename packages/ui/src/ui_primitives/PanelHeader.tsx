/**
 * PanelHeader
 *
 * The title strip every docked or floating panel shares: side panels, bottom
 * panel views, editor sidebars and overlays.
 *
 * Structure: [icon] title [count] [docs link] [controls …]   [actions] [close]
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import type { DocsTopic } from "../utils/docsLinks.js";
import { joinClassNames } from "./Box.js";
import { CloseButton } from "./CloseButton.js";
import { DocsHelpLink } from "./DocsHelpLink.js";
import { CONTROL } from "./tokens.js";
import { Tooltip } from "./Tooltip.js";

export interface PanelHeaderProps {
  /**
   * Panel name, in the sanctioned label style (13px / 500). Omit it only when
   * the host already names the panel, such as a tab strip above it.
   */
  title?: ReactNode;
  /** Optional leading icon, sized to the title. */
  icon?: ReactNode;
  /** Item count shown after the title in caption style. */
  count?: ReactNode;
  /** Short explanation shown when the title is hovered. */
  description?: string;
  /** Renders a documentation link beside the title. */
  docsTopic?: DocsTopic;
  /** Filters or other inline controls placed after the title. */
  children?: ReactNode;
  /** Right-aligned action buttons, usually `ToolbarIconButton`s. */
  actions?: ReactNode;
  /** Renders a close button at the far right when provided. */
  onClose?: () => void;
  /** Tooltip and accessible name of the close button. */
  closeLabel?: string;
  /** Draw the bottom divider. Defaults to true. */
  divider?: boolean;
  /** Heading element for the title. Defaults to `h2`. */
  component?: "h2" | "h3" | "h4" | "div" | "span";
  className?: string;
  style?: React.CSSProperties;
}

/** Fixed strip height, shared by every panel header. */
export const PANEL_HEADER_HEIGHT = CONTROL.height.lg;

/**
 * PanelHeader - title strip for panels
 */
export const PanelHeader: React.FC<PanelHeaderProps> = memo(
  function PanelHeader({
    title,
    icon,
    count,
    description,
    docsTopic,
    children,
    actions,
    onClose,
    closeLabel,
    divider = true,
    component = "h2",
    className,
    style
  }) {
    const { t } = useTranslation();
    const TitleTag = component;
    const titleText = typeof title === "string" ? title : undefined;
    const resolvedCloseLabel =
      closeLabel ?? t("i18n-next96.uiPrimitives.panelHeader.close");

    return (
      <div
        className={joinClassNames(
          "nt-panel-header",
          divider && "nt-panel-header--divided",
          "panel-header",
          className
        )}
        style={style}
      >
        {icon && (
          <span className="nt-panel-header__icon panel-header-icon">
            {icon}
          </span>
        )}
        {title !== undefined && title !== null && (
          <Tooltip
            title={description ?? ""}
            disabled={!description}
            placement="bottom-start"
          >
            <TitleTag className="nt-panel-header__title panel-header-title">
              {title}
            </TitleTag>
          </Tooltip>
        )}
        {count !== undefined && count !== null && (
          <span className="nt-panel-header__count panel-header-count">
            {count}
          </span>
        )}
        {docsTopic && (
          <DocsHelpLink
            topic={docsTopic}
            label={titleText ?? t("i18n-next96.uiPrimitives.panelHeader.help")}
            variant="label"
          />
        )}
        {children}
        {(actions || onClose) && (
          <div className="nt-panel-header__actions panel-header-actions">
            {actions}
            {onClose && (
              <CloseButton
                onClick={onClose}
                tooltip={resolvedCloseLabel}
                buttonSize="small"
              />
            )}
          </div>
        )}
      </div>
    );
  }
);
