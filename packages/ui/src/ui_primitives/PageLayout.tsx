/**
 * PageLayout
 *
 * Full-screen page chrome for the global managers (Models, Collections,
 * Workspaces, Packages, Memory, Assets). A `PageHeader` hero on top, then the
 * rest of the viewport for its children.
 */

import React, { memo } from "react";
import { joinClassNames } from "./Box.js";
import { PageHeader, type PageHeaderProps } from "./PageHeader.js";

export interface PageLayoutProps
  extends Pick<
    PageHeaderProps,
    | "icon"
    | "subtitle"
    | "actions"
    | "docsTopic"
    | "docsUrl"
    | "docsLabel"
    | "hideSubtitleOnMobile"
  > {
  /** Header title. Without it no header renders. */
  title?: string;
  /**
   * Pad and scroll the content area. Disable for full-bleed pages (e.g. the
   * model list) that own their own layout, sidebars, and scrolling.
   * @default true
   */
  padded?: boolean;
  /** Let the content scroll without adding padding. */
  scrollable?: boolean;
  /**
   * Hide the header while keeping the content layout.
   * @default true
   */
  showHeader?: boolean;
  children: React.ReactNode;
}

export const PageLayout = memo(function PageLayout({
  title,
  padded = true,
  scrollable = false,
  showHeader = true,
  children,
  ...headerProps
}: PageLayoutProps) {
  return (
    <div className="nt-page-layout page-layout">
      {showHeader && title && <PageHeader title={title} {...headerProps} />}
      <div
        className={joinClassNames(
          "nt-page-layout__content page-layout-content",
          padded &&
            "nt-page-layout__content--padded page-layout-content--padded",
          scrollable &&
            "nt-page-layout__content--scrollable page-layout-content--scrollable"
        )}
      >
        {children}
      </div>
    </div>
  );
});

PageLayout.displayName = "PageLayout";
