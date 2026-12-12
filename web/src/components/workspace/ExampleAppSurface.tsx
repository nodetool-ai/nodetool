import React, { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";

import { useInstallExampleApp } from "../../hooks/useInstallExampleApp";
import type { WorkspaceTab } from "../../stores/WorkspaceTabsStore";
import {
  Box,
  EditorButton,
  FlexColumn,
  LoadingSpinner,
  ModeSwitch,
  SaveStatus,
  SPACING
} from "../ui_primitives";
import WorkspaceDocumentBar from "./WorkspaceDocumentBar";
import { useSimpleMode } from "../../hooks/useSimpleMode";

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
 * Runs a shipped example app in its own tab without installing it. The bar
 * says it is read only, and Edit app makes an editable copy and opens that
 * copy in a second tab.
 */
const ExampleAppSurface = ({ slug, title, tab }: ExampleAppSurfaceProps) => {
  const install = useInstallExampleApp();
  const installing = install.isPending;
  const { t } = useTranslation();
  const simple = useSimpleMode();
  const [runActionsHost, setRunActionsHost] = useState<HTMLElement | null>(null);
  return (
    <>
      <WorkspaceDocumentBar
        tab={tab}
        status={simple ? undefined : <SaveStatus state="readOnly" />}
        mode={simple ? (
          <ModeSwitch<"use" | "edit">
            ariaLabel={t("simple_entry.modes.toolMode")}
            value="use"
            options={[
              { value: "use", label: t("simple_entry.modes.use") },
              { value: "edit", label: t("simple_entry.modes.edit") }
            ]}
            onChange={(next) => { if (next === "edit") install.mutate({ slug, name: title }); }}
          />
        ) : undefined}
        actions={
          <>
            <Box ref={setRunActionsHost} sx={{ display: "contents" }} />
            {!simple && <EditorButton
              variant="contained"
              density="normal"
              loading={installing}
              onClick={() => install.mutate({ slug, name: title })}
            >
              {installing ? "Installing…" : "Edit app"}
            </EditorButton>}
          </>
        }
      />
      <FlexColumn sx={{ ...COLUMN_SX, flex: 1, paddingTop: SPACING.sm }}>
        <Box sx={{ flex: 1, minHeight: 0, overflow: "auto" }}>
          <Suspense fallback={<LoadingSpinner text="Loading app" />}>
            <ExampleAppUseView slug={slug} runActionsHost={runActionsHost} />
          </Suspense>
        </Box>
      </FlexColumn>
    </>
  );
};

export default ExampleAppSurface;
