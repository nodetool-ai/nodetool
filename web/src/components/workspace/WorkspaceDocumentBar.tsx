import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import PlayArrowOutlinedIcon from "@mui/icons-material/PlayArrowOutlined";

import {
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode,
  type WorkspaceTabType
} from "../../stores/WorkspaceTabsStore";
import { useCloudSyncStatusStore, cloudSyncStatusKey } from "../../stores/CloudSyncStatusStore";
import { CloudSyncStatusLabel } from "../cloud/CloudSyncStatusLabel";
import { isGuestPage } from "../../lib/guestSession";
import { isSharedDocumentType } from "../../serverState/useDocumentSharing";
import DocumentShareButton from "../sharing/DocumentShareButton";
import { DocumentBar, ModeSwitch } from "../ui_primitives";
import type { DocumentBarProps } from "../ui_primitives";

/** Whether a document type supports both View and Edit (vs view-only). */
export const SUPPORTS_BOTH_MODES = {
  workflow: false,
  image: true,
  svg: true,
  sketch: false,
  timeline: true,
  storyboard: true,
  script: false,
  jsscript: false,
  skill: true,
  model3d: true,
  text: true,
  document: false,
  audio: true,
  "workspace-file": true,
  chat: false,
  application: true,
  "example-app": false,
  game: true,
  page: false,
  "project-list": false,
  project: false,
  "guided-flow": false,
  "project-new": false,
  entity: false,
  create: false,
  canvas: false
} satisfies Record<WorkspaceTabType, boolean>;

interface ViewEditSwitchProps {
  tab: WorkspaceTab;
}

/** The generic mode control: Use/Edit for applications, View/Edit for other dual-mode documents. */
export const ViewEditSwitch = memo(function ViewEditSwitch({
  tab
}: ViewEditSwitchProps) {
  const { t } = useTranslation();
  const setMode = useWorkspaceTabsStore((state) => state.setMode);
  const isApplication = tab.type === "application";
  const options = [
    {
      value: "view" as const,
      label: isApplication
        ? t("simple_entry.modes.use")
        : t("i18n-next51.tabBar.view"),
      icon: isApplication ? <PlayArrowOutlinedIcon /> : <VisibilityOutlinedIcon />
    },
    {
      value: "edit" as const,
      label: isApplication
        ? t("simple_entry.modes.edit")
        : t("i18n-next51.tabBar.edit"),
      icon: <EditOutlinedIcon />
    }
  ];
  return (
    <ModeSwitch<WorkspaceTabMode>
      ariaLabel={t("i18n-next103.documentBar.mode")}
      options={options}
      value={tab.mode}
      onChange={(mode) => setMode(tab.id, mode)}
    />
  );
});

export interface WorkspaceDocumentBarProps
  extends Omit<DocumentBarProps, "title" | "onRename" | "mode"> {
  tab: WorkspaceTab;
  /**
   * The Mode slot. Omit for the View/Edit switch on the types that have
   * both modes; pass `null` to leave the slot empty. A guest page has no tab
   * to switch: the guest's role sets the mode.
   */
  mode?: React.ReactNode | null;
}

/**
 * The document bar of one workspace tab: the View/Edit switch where the type
 * has both modes, the slots the surface fills, and Share in front of the
 * surface's actions where the type can be shared. The bar leaves the title
 * out: on desktop the tab shows and renames it, and on phones the document
 * selector above the bar does.
 */
const WorkspaceDocumentBar = ({
  tab,
  mode,
  ...slots
}: WorkspaceDocumentBarProps) => {
  // In the cloud window the synchronization status replaces the editor's save
  // readout, so Saved shows only once the server holds the edits.
  const cloudStatus = useCloudSyncStatusStore(
    (state) => state.statuses[cloudSyncStatusKey(tab.type, tab.ref)]
  );
  const modeSlot =
    mode === undefined ? (
      SUPPORTS_BOTH_MODES[tab.type] && !isGuestPage() ? (
        <ViewEditSwitch tab={tab} />
      ) : null
    ) : (
      mode
    );

  return (
    <DocumentBar
      title={tab.title}
      showTitle={false}
      mode={modeSlot}
      {...slots}
      actions={
        isSharedDocumentType(tab.type) && !isGuestPage() ? (
          <>
            <DocumentShareButton
              target={{ type: tab.type, id: tab.ref, name: tab.title }}
            />
            {slots.actions}
          </>
        ) : (
          slots.actions
        )
      }
      status={cloudStatus ? <CloudSyncStatusLabel status={cloudStatus} /> : slots.status}
    />
  );
};

export default memo(WorkspaceDocumentBar);
