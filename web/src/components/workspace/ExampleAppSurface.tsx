import React, { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";

import { useInstallExampleApp } from "../../hooks/useInstallExampleApp";
import type { WorkspaceTab } from "../../stores/WorkspaceTabsStore";
import {
  Box,
  FlexColumn,
  LoadingSpinner,
  ModeSwitch,
  SPACING
} from "../ui_primitives";
import WorkspaceDocumentBar from "./WorkspaceDocumentBar";
import "./ExampleAppSurface.css";

const ExampleAppUseView = React.lazy(
  () => import("../portal/ExampleAppUseView")
);

// The app sits in a centered column. Phones keep the narrow gutter so widgets
// keep their width. Wide screens get a page-like margin.
const COLUMN_SX = {
  minHeight: 0,
  width: "100%",
  maxWidth: 1200,
  marginX: "auto",
  paddingX: { xs: SPACING.lg, md: SPACING.xxxl }
} as const;

interface ExampleAppSurfaceProps {
  slug: string;
  title: string;
  /** The workspace tab, whose document bar tops the surface. */
  tab: WorkspaceTab;
}

/**
 * Runs a shipped example app in its own tab without installing it. Switching
 * from Use to Edit makes an editable copy and opens that copy in its own tab.
 */
const ExampleAppSurface = ({ slug, title, tab }: ExampleAppSurfaceProps) => {
  const install = useInstallExampleApp();
  const installing = install.isPending;
  const { t } = useTranslation();
  const [runActionsHost, setRunActionsHost] = useState<HTMLElement | null>(null);
  return (
    <>
      <WorkspaceDocumentBar
        tab={tab}
        mode={
          <ModeSwitch<"use" | "edit">
            ariaLabel={t("simple_entry.modes.toolMode")}
            value="use"
            options={[
              { value: "use", label: t("simple_entry.modes.use") },
              { value: "edit", label: t("simple_entry.modes.edit") }
            ]}
            onChange={(next) => {
              if (next === "edit" && !installing) {
                install.mutate({ slug, name: title });
              }
            }}
          />
        }
        actions={<Box ref={setRunActionsHost} className="nt-web-example-app-surface-b6443e-sx-1" />}
      />
      <FlexColumn sx={{ ...COLUMN_SX, flex: 1, paddingTop: SPACING.sm }}>
        <Box className="nt-web-example-app-surface-b6443e-sx-2">
          <Suspense fallback={<LoadingSpinner text="Loading app" />}>
            <ExampleAppUseView slug={slug} runActionsHost={runActionsHost} />
          </Suspense>
        </Box>
      </FlexColumn>
    </>
  );
};

export default ExampleAppSurface;
