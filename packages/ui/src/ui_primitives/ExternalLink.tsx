/**
 * ExternalLink
 *
 * Semantic external anchor primitive with `target="_blank"`,
 * `rel="noopener noreferrer"`, optional trailing icon, and optional tooltip.
 * Styled via `@layer nt.components`.
 */

import React, { memo } from "react";
import { Tooltip } from "./Tooltip.js";
import { LaunchIcon, NorthEastIcon, OpenInNewIcon } from "../icons.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface ExternalLinkProps {
  /** URL to link to */
  href: string;
  /** Link text/content */
  children: React.ReactNode;
  /** Icon variant */
  iconVariant?: "arrow" | "open" | "launch" | "none";
  /** Text size */
  size?: "small" | "medium" | "large";
  /** Optional tooltip text */
  tooltip?: string;
  /** Custom class name */
  className?: string;
}

const ExternalLinkInternal: React.FC<ExternalLinkProps> = ({
  href,
  children,
  iconVariant = "arrow",
  size = "medium",
  tooltip,
  className
}) => {
  const getIcon = () => {
    switch (iconVariant) {
      case "open":
        return <OpenInNewIcon className="link-icon" />;
      case "launch":
        return <LaunchIcon className="link-icon" />;
      case "arrow":
        return <NorthEastIcon className="link-icon" />;
      case "none":
      default:
        return null;
    }
  };

  const link = (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "nt-external-link",
        `nt-external-link--size-${size}`,
        "external-link",
        editorClassNames.nodrag,
        className
      )}
    >
      <span>{children}</span>
      {getIcon()}
    </a>
  );

  if (tooltip) {
    return (
      <Tooltip title={tooltip} enterDelay={TOOLTIP_ENTER_DELAY}>
        {link}
      </Tooltip>
    );
  }

  return link;
};

export const ExternalLink = memo(ExternalLinkInternal);

ExternalLink.displayName = "ExternalLink";

export default ExternalLink;
