/**
 * The workflows an app runs, listed on the app surface.
 *
 * Apps and workflows are orthogonal: opening an app never opens a workflow
 * tab. Their graphs are still loaded in the background — the app needs them to
 * resolve bindings — and this menu is the one place they surface. Picking one
 * opens it as a normal workflow tab.
 */
import { memo, useCallback, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import { useLinkedWorkflows, type LinkedWorkflow } from "../../hooks/useApplications";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import {
  Caption,
  Chip,
  ContextMenu,
  EditorButton,
  EditorMenuItem,
  FlexColumn,
  FlexRow,
  MenuItemPrimitive,
  SPACING,
  TruncatedText
} from "../ui_primitives";
import "./LinkedWorkflowsMenu.css";

interface LinkedWorkflowsMenuProps {
  applicationId: string;
  /** The app tab has focus — background tabs fetch nothing. */
  active?: boolean;
}

interface LinkedWorkflowsListProps {
  applicationId: string;
  /** The app tab has focus — background tabs fetch nothing. */
  active?: boolean;
  anchorEl: HTMLElement | null;
  onClose: () => void;
}

/**
 * The menu of linked workflows alone, anchored where the host says. The
 * document bar opens it from its ⋮ menu.
 */
export const LinkedWorkflowsList = ({
  applicationId,
  active = true,
  anchorEl,
  onClose
}: LinkedWorkflowsListProps) => {
  const { t } = useTranslation();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const { links } = useLinkedWorkflows(applicationId, active);

  const openWorkflow = useCallback(
    (link: LinkedWorkflow) => {
      openTab({
        type: "workflow",
        ref: link.workflowId,
        mode: "edit",
        title: link.name,
        projectId: link.projectId
      });
      onClose();
    },
    [openTab, onClose]
  );

  return (
    <ContextMenu
      anchorEl={anchorEl}
      open={anchorEl !== null}
      onClose={onClose}
      slotProps={{ list: { "aria-label": t("batch2_0.linkedWorkflowsLabel") } }}
    >
      {links.length === 0 && (
        <MenuItemPrimitive disabled label={t("batch2_0.noWorkflowsBound")} />
      )}
      {links.map((link) => {
        const broken = link.error !== null;
        return (
          <EditorMenuItem
            key={link.workflowId}
            disabled={broken}
            onClick={() => openWorkflow(link)}
          >
            <FlexColumn gap={SPACING.micro} className="nt-web-linked-workflows-menu-32c46f-sx-1">
              <FlexRow align="center" gap={SPACING.xs}>
                <TruncatedText component="span">
                  {broken ? t("batch2_0.workflowUnavailable") : link.name}
                </TruncatedText>
                {link.isPinned && (
                  <Chip
                    compact
                    color="info"
                    label={
                      link.pinnedVersion === null
                        ? t("batch2_0.pinned")
                        : t("batch2_0.pinnedVersion", { version: link.pinnedVersion })
                    }
                  />
                )}
              </FlexRow>
              <Caption color={broken ? "error" : "secondary"}>
                {broken
                  ? `${link.workflowId} — ${link.error?.message ?? t("batch2_0.couldNotBeLoaded")}`
                  : link.operations.length
                    ? t("batch2_0.usedBy", { names: link.operations.map((operation) => operation.name).join(", ") })
                    : t("batch2_0.boundToNoOperation")}
              </Caption>
            </FlexColumn>
          </EditorMenuItem>
        );
      })}
    </ContextMenu>
  );
};

const LinkedWorkflowsMenu = ({
  applicationId,
  active = true
}: LinkedWorkflowsMenuProps) => {
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const { links } = useLinkedWorkflows(applicationId, active);

  const open = useCallback(
    (event: MouseEvent<HTMLElement>) => setAnchorEl(event.currentTarget),
    []
  );
  const close = useCallback(() => setAnchorEl(null), []);

  return (
    <>
      <EditorButton
        size="small"
        variant="text"
        onClick={open}
        aria-haspopup="menu"
        aria-expanded={anchorEl !== null}
      >
        {t("batch2_0.linkedWorkflows", { count: links.length })}
      </EditorButton>
      <LinkedWorkflowsList
        applicationId={applicationId}
        active={active}
        anchorEl={anchorEl}
        onClose={close}
      />
    </>
  );
};

export default memo(LinkedWorkflowsMenu);
