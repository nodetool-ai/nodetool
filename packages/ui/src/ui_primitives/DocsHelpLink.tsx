import React, { memo } from "react";
import { HelpOutlineIcon, OpenInNewIcon } from "../icons.js";
import { Tooltip } from "./Tooltip.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { docsLink, type DocsTopic } from "../utils/docsLinks.js";
import { joinClassNames } from "./Box.js";

export interface DocsHelpLinkProps {
  /** Documentation page this surface maps to. */
  topic: DocsTopic;
  /** What the tooltip names, e.g. "Workflows" → "Workflows documentation". */
  label: string;
  /** Use a compact icon or an explicit external-link action. */
  variant?: "icon" | "label";
  size?: "small" | "medium";
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  className?: string;
}

/**
 * Opens the matching documentation page in a new tab, as either a compact
 * help icon or an explicit text action.
 */
const DocsHelpLinkInternal: React.FC<DocsHelpLinkProps> = ({
  topic,
  label,
  variant = "icon",
  size = "small",
  tooltipPlacement = "bottom",
  className
}) => {
  const title = `${label} documentation`;

  const commonProps = {
    href: docsLink(topic),
    target: "_blank",
    rel: "noopener noreferrer",
    "aria-label": title,
    onClick: (event: React.MouseEvent) => event.stopPropagation()
  } as const;

  const link =
    variant === "label" ? (
      <a
        {...commonProps}
        className={joinClassNames(
          "nt-docs-help-link nt-docs-help-link--label docs-help-link nodrag",
          className
        )}
      >
        <OpenInNewIcon
          className="nt-docs-help-link__icon docs-help-link-icon"
          aria-hidden="true"
        />
      </a>
    ) : (
      <a
        {...commonProps}
        className={joinClassNames(
          "nt-docs-help-link nt-docs-help-link--icon",
          `nt-docs-help-link--${size}`,
          "docs-help-link nodrag",
          className
        )}
      >
        <HelpOutlineIcon size={size === "medium" ? "md" : "sm"} aria-hidden="true" />
      </a>
    );

  return (
    <Tooltip
      title={title}
      enterDelay={TOOLTIP_ENTER_DELAY}
      placement={tooltipPlacement}
    >
      {link}
    </Tooltip>
  );
};

export const DocsHelpLink = memo(DocsHelpLinkInternal);

DocsHelpLink.displayName = "DocsHelpLink";

export default DocsHelpLink;
