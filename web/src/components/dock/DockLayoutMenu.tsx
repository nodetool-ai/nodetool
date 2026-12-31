import { useTranslation } from "react-i18next";
import {
  DockLayoutMenu as DockMenu,
  capitalizeLabel,
  type DockLayoutMenuProps
} from "@nodetool-ai/editor-kit/dock";
import { useAlertNotifier } from "../../hooks/useAlertNotifier";
import ErrorBanner from "../support/ErrorBanner";

export type { DockWorkspaceOption } from "@nodetool-ai/editor-kit/dock";

export function DockLayoutMenu(props: DockLayoutMenuProps) {
  const { t } = useTranslation();
  const reportError = useAlertNotifier("error");
  return (
    <DockMenu
      {...props}
      onError={reportError}
      renderError={(message, editor) => (
        <ErrorBanner report={{
          source: "panel-crash",
          summary: t("batch2_2.layout.reportSummary", { editor: capitalizeLabel(editor) }),
          errorText: message
        }}>
          {message}
        </ErrorBanner>
      )}
    />
  );
}
