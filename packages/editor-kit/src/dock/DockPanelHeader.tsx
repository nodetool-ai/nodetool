import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { FlexRow, SPACING } from "@nodetool-ai/ui";
import "../styles.css";

interface DockPanelHeaderProps {
  /** Panel name. The dock tab already shows it, so it only names the toolbar for assistive technology. */
  title: string;
  /** Leading icon, drawn only with `label`. */
  icon?: ReactNode;
  /** Visible state label at the start of the strip, such as the viewport's "Scene" or "Game" mode. */
  label?: string;
  /** Toolbar controls, right-aligned. */
  children?: ReactNode;
  /** Lets the controls take the strip's full width, so a search field can grow. */
  fill?: boolean;
}

/**
 * Toolbar strip under a docked panel's tab. The tab names the panel, so the
 * strip carries controls only and is not drawn when a panel has none.
 */
export default function DockPanelHeader({ title, icon, label, children, fill = false }: DockPanelHeaderProps) {
  const { t } = useTranslation();
  if (!children && !label) { return null; }
  return <FlexRow role="toolbar" aria-label={t("batch2_2.dock.panelToolbar", { panel: title })} align="center" gap={SPACING.xs} className="nt-editor-kit-panel-header">
    {label && <FlexRow align="center" gap={SPACING.xs} className="nt-editor-kit-panel-header-label">{icon}<span>{label}</span></FlexRow>}
    {/* Controls wider than a narrow panel (a phone) scroll sideways. Without
        a minimum width they slid over the label. */}
    <FlexRow align="center" gap={SPACING.micro} className={fill ? "nt-editor-kit-panel-header-controls--fill" : "nt-editor-kit-panel-header-controls"}>{children}</FlexRow>
  </FlexRow>;
}
