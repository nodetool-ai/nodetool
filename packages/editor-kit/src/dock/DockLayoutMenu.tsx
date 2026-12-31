import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore, type StoreApi } from "zustand";
import { useTranslation } from "react-i18next";
import { DashboardOutlinedIcon, ArrowDropDownIcon, CheckIcon, RestartAltIcon, SaveOutlinedIcon, DriveFileRenameOutlineIcon, DeleteOutlineIcon, VisibilityOutlinedIcon, VisibilityOffOutlinedIcon } from "@nodetool-ai/ui/icons";

import type { DockLayoutState } from "./DockLayoutStore.js";
import type { DockPanelRegistration } from "./DockLayout.js";
import { AlertBanner, ContextMenu, Dialog, EditorButton, FlexColumn, MenuItemPrimitive, SPACING, TextInput } from "@nodetool-ai/ui";
import "../styles.css";
import { useOptionalHost } from "../host.js";

/** A way of working the editor offers above its layouts, e.g. video or DAW. */
export interface DockWorkspaceOption {
  readonly id: string;
  readonly label: string;
  readonly selected: boolean;
  /** The shortcut that switches to it, shown at the row's end. */
  readonly shortcut?: string;
  readonly onSelect: () => void;
}

export interface DockLayoutMenuProps {
  readonly onError?: (message: string) => void;
  readonly renderError?: (message: string, editor: string) => ReactNode;
  readonly store: StoreApi<DockLayoutState>;
  readonly panels: readonly Pick<DockPanelRegistration, "id" | "title">[];
  /**
   * Workspaces listed before the layouts. With them the button names the
   * selected workspace and the menu is the editor's one Workspace menu.
   */
  readonly workspaces?: readonly DockWorkspaceOption[];
}

type NameDialog = { readonly mode: "save" | "rename"; readonly from?: string } | null;

/** The editor's Layout menu: built-in and saved layouts, saving the current one, and which panels are open. */
export function DockLayoutMenu({ store, panels, workspaces, onError, renderError }: DockLayoutMenuProps): ReactNode {
  const { t } = useTranslation();
  const model = store.getState().model;
  const customLayouts = useStore(store, (state) => state.customLayouts);
  const hidden = useStore(store, (state) => state.layout.hidden);
  const button = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const current = useStore(store, (state) => state.activeLayoutName);
  const [dialog, setDialog] = useState<NameDialog>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const host = useOptionalHost();
  useEffect(() => { setDialog(null); setError(null); }, [store]);
  const custom = customLayouts.some((entry) => entry.name === current);
  const act = (action: () => void): boolean => {
    try { action(); setError(null); return true; }
    catch {
      // Inside the name dialog the error stays there. From the menu, the
      // surface is fine, so the failure goes to the notification stack.
      const message = t("batch2_2.layout.changeError");
      if (dialog !== null || (!onError && !host)) {
        setError(message);
      } else if (onError) {
        onError(message);
      } else {
        host?.notify.notify({ severity: "error", message });
      }
      return false;
    }
  };
  const close = (): void => setOpen(false);
  const openDialog = (next: NonNullable<NameDialog>): void => {
    close();
    setError(null);
    setName(next.mode === "rename" ? next.from ?? "" : "");
    setDialog(next);
  };
  const confirmName = (): void => {
    const done = dialog?.mode === "rename" && dialog.from
      ? act(() => store.getState().renameLayout(dialog.from ?? "", name))
      : act(() => store.getState().saveLayout(name));
    if (done) { setDialog(null); }
  };

  const banner = error && (renderError?.(error, model.editorLabel) ?? <AlertBanner severity="error" compact>{error}</AlertBanner>);
  return <>
    {!dialog && banner}
    <EditorButton ref={button} size="small" data-dock-layout-menu aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}
      startIcon={<DashboardOutlinedIcon />} endIcon={<ArrowDropDownIcon />}
      className="nt-editor-kit-layout-trigger">
      {workspaces?.find((entry) => entry.selected)?.label ?? current ?? t("batch2_2.layout.layout")}
    </EditorButton>
    <ContextMenu open={open} anchorEl={button.current} onClose={close} aria-label={t("batch2_2.layout.layout")}>
      {workspaces && workspaces.length > 0 && <li role="presentation" className="nt-editor-kit-menu-subheader">{t("i18n-next6.topBar.workspace")}</li>}
      {workspaces?.map((entry) => <MenuItemPrimitive key={entry.id} label={entry.label} selected={entry.selected}
        icon={entry.selected ? <CheckIcon /> : <span />} shortcut={entry.shortcut}
        onClick={() => { close(); entry.onSelect(); }} />)}
      <li role="presentation" className="nt-editor-kit-menu-subheader">{t("batch2_2.layout.layouts")}</li>
      {[...model.presets, ...customLayouts.map((entry) => entry.name)].map((layoutName) => <MenuItemPrimitive key={layoutName}
        label={layoutName} selected={layoutName === current} icon={layoutName === current ? <CheckIcon /> : <span />}
        onClick={() => { close(); act(() => store.getState().selectLayout(layoutName)); }} />)}
      <MenuItemPrimitive dividerBefore label={t("batch2_2.layout.resetToSaved")} icon={<RestartAltIcon />} disabled={current === null}
        tooltip={current === null ? t("batch2_2.layout.chooseFirst") : undefined}
        onClick={() => { close(); act(() => store.getState().resetLayout()); }} />
      <MenuItemPrimitive dividerBefore label={t("batch2_2.layout.saveAs")} icon={<SaveOutlinedIcon />} onClick={() => openDialog({ mode: "save" })} />
      <MenuItemPrimitive label={t("batch2_2.layout.renameMenu")} icon={<DriveFileRenameOutlineIcon />} disabled={!custom}
        tooltip={custom ? undefined : t("batch2_2.layout.builtInRenameError")} onClick={() => openDialog({ mode: "rename", from: current ?? "" })} />
      <MenuItemPrimitive label={t("batch2_2.layout.delete")} icon={<DeleteOutlineIcon />} color="error" disabled={!custom}
        tooltip={custom ? undefined : t("batch2_2.layout.builtInDeleteError")}
        onClick={() => { close(); act(() => store.getState().deleteLayout(current ?? "")); }} />
      {panels.length > 0 && <li role="presentation" className="nt-editor-kit-menu-subheader">{t("batch2_2.layout.panels")}</li>}
      {panels.map((panel) => {
        const shown = !hidden.includes(panel.id);
        return <MenuItemPrimitive key={panel.id} label={panel.title}
          icon={shown ? <VisibilityOutlinedIcon /> : <VisibilityOffOutlinedIcon />}
          disabled={model.requiredPanels.includes(panel.id)} secondary={shown ? undefined : t("batch2_2.layout.hidden")}
          onClick={() => act(() => store.getState().dispatch({ type: shown ? "hide" : "reveal", panelId: panel.id }))} />;
      })}
    </ContextMenu>
    <Dialog open={dialog !== null} onClose={() => setDialog(null)} maxWidth="xs" fullWidth
      title={dialog?.mode === "rename" ? t("batch2_2.layout.renameTitle") : t("batch2_2.layout.saveTitle")}
      onConfirm={confirmName} confirmText={dialog?.mode === "rename" ? t("batch2_2.layout.rename") : t("batch2_2.layout.save")} confirmDisabled={!name.trim()}>
      <FlexColumn gap={SPACING.md}>
        <TextInput label={t("batch2_2.layout.nameLabel")} autoFocus value={name} onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && name.trim()) { event.preventDefault(); confirmName(); } }} />
        {banner}
      </FlexColumn>
    </Dialog>
  </>;
}
