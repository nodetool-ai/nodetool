import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "../ui_primitives";
import { NorthEastIcon } from "@nodetool-ai/ui/icons";
import "./ExternalLink.css";

interface ExternalLinkProps {
  href: string;
  children: React.ReactNode;
  className?: string;
  size?: "small" | "medium" | "large";
  tooltipText?: string;
  ref?: React.Ref<HTMLAnchorElement>;
}

function ExternalLink({
  href,
  children,
  className,
  size = "small",
  tooltipText,
  ref
}: ExternalLinkProps) {
  const { t } = useTranslation();

  const link = (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={[
        className,
        "nt-web-external-link-5c6e27-link-styles",
        `nt-web-external-link--${size}`
      ]
        .filter(Boolean)
        .join(" ")}
      ref={ref}
    >
      <span>{children}</span>
      <NorthEastIcon
        fontSize={size}
        aria-label={t("i18n-next84.externalLink.opensInNewTab")}
        className="nt-web-external-link-5c6e27-sx-1"
      />
    </a>
  );

  return tooltipText ? <Tooltip title={tooltipText}>{link}</Tooltip> : link;
}

export default memo(ExternalLink);
