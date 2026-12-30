/**
 * Unified timeline Layout menu (T1).
 *
 * Replaces four separate switches (Simple/Expert, Video/DAW, dock presets, and
 * the 10-panel eye toggle list) with one concise menu whose button displays
 * the active layout name (`Simple`, `Edit`, `Script`, `Audio`, or `Custom`).
 * Freeform dock management (panel visibility, reset, rename, delete) appears
 * only when Custom (dockable) or a saved custom layout is active.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore, type StoreApi } from "zustand";
import { useTranslation } from "react-i18next";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import CheckIcon from "@mui/icons-material/Check";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import SaveOutlinedIcon from "@mui/icons-material/SaveOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import DeleteOutlineOutlinedIcon from "@mui/icons-material/DeleteOutlineOutlined";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import VisibilityOffOutlinedIcon from "@mui/icons-material/VisibilityOffOutlined";

import type { DockLayoutState } from "../../../stores/dock/DockLayoutStore";
import { capitalizeLabel, type DockPanelRegistration } from "../../../stores/dock/DockLayout";
import type { TimelineWorkspaceLayout } from "../stores/TimelineFixedLayoutStore";
import {
  ContextMenu,
  Dialog,
  EditorButton,
  FlexColumn,
  ListSubheader,
  MenuItemPrimitive,
  SPACING,
  TextInput
} from "../../../components/ui_primitives";
import ErrorBanner from "../../../components/support/ErrorBanner";
import { useAlertNotifier } from "../../../hooks/useAlertNotifier";

export interface TimelineLayoutMenuProps {
  readonly activeLayout: TimelineWorkspaceLayout;
  readonly hasScriptOrBoard: boolean;
  readonly dawShortcut?: string;
  readonly dockStore: StoreApi<DockLayoutState>;
  readonly dockPanels: readonly Pick<DockPanelRegistration, "id" | "title">[];
  readonly onSelectLayout: (layout: TimelineWorkspaceLayout) => void;
}

type NameDialog = { readonly mode: "save" | "rename"; readonly from?: string } | null;

export function TimelineLayoutMenu({
  activeLayout,
  hasScriptOrBoard,
  dawShortcut,
  dockStore,
  dockPanels,
  onSelectLayout
}: TimelineLayoutMenuProps): ReactNode {
  const { t } = useTranslation();
  const model = dockStore.getState().model;
  const customLayouts = useStore(dockStore, (state) => state.customLayouts);
  const dockActiveName = useStore(dockStore, (state) => state.activeLayoutName);
  const dockHidden = useStore(dockStore, (state) => state.layout.hidden);

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<NameDialog>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reportError = useAlertNotifier("error");

  useEffect(() => {
    setDialog(null);
    setError(null);
  }, [dockStore]);

  const isCustomMode = activeLayout === "custom";
  const activeSavedCustomName =
    isCustomMode &&
    dockActiveName !== null &&
    customLayouts.some((entry) => entry.name === dockActiveName)
      ? dockActiveName
      : null;

  const buttonLabel = (() => {
    switch (activeLayout) {
      case "simple":
        return t("timelineRedesign.layout.simple", { defaultValue: "Simple" });
      case "edit":
        return t("timelineRedesign.layout.edit", { defaultValue: "Edit" });
      case "script":
        return t("timelineRedesign.layout.script", { defaultValue: "Script" });
      case "audio":
        return t("timelineRedesign.layout.audio", { defaultValue: "Audio" });
      case "custom":
        return (
          activeSavedCustomName ??
          t("timelineRedesign.layout.custom", { defaultValue: "Custom" })
        );
    }
  })();

  const act = (action: () => void): boolean => {
    try {
      action();
      setError(null);
      return true;
    } catch {
      if (dialog === null) {
        reportError(t("batch2_2.layout.changeError"));
      } else {
        setError(t("batch2_2.layout.changeError"));
      }
      return false;
    }
  };

  const close = (): void => setOpen(false);

  const openDialog = (next: NonNullable<NameDialog>): void => {
    close();
    setError(null);
    setName(next.mode === "rename" ? (next.from ?? "") : "");
    setDialog(next);
  };

  const confirmName = (): void => {
    if (dialog?.mode === "rename" && dialog.from) {
      if (act(() => dockStore.getState().renameLayout(dialog.from ?? "", name))) {
        setDialog(null);
      }
      return;
    }
    if (
      act(() => {
        dockStore.getState().saveLayout(name);
        onSelectLayout("custom");
      })
    ) {
      setDialog(null);
    }
  };

  const showScriptItem = hasScriptOrBoard || activeLayout === "script";

  return (
    <>
      <EditorButton
        ref={buttonRef}
        size="small"
        data-dock-layout-menu
        data-testid="timeline-layout-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        startIcon={<DashboardOutlinedIcon />}
        endIcon={<ArrowDropDownIcon />}
        sx={{ color: "text.secondary", "&:hover": { color: "text.primary" } }}
      >
        {buttonLabel}
      </EditorButton>

      <ContextMenu
        open={open}
        anchorEl={buttonRef.current}
        onClose={close}
        aria-label={t("batch2_2.layout.layout")}
      >
        <MenuItemPrimitive
          label={t("timelineRedesign.layout.simple", { defaultValue: "Simple" })}
          selected={activeLayout === "simple"}
          icon={activeLayout === "simple" ? <CheckIcon /> : <span />}
          onClick={() => {
            close();
            onSelectLayout("simple");
          }}
        />
        <MenuItemPrimitive
          label={t("timelineRedesign.layout.edit", { defaultValue: "Edit" })}
          selected={activeLayout === "edit"}
          icon={activeLayout === "edit" ? <CheckIcon /> : <span />}
          onClick={() => {
            close();
            onSelectLayout("edit");
          }}
        />
        {showScriptItem && (
          <MenuItemPrimitive
            label={t("timelineRedesign.layout.script", { defaultValue: "Script" })}
            selected={activeLayout === "script"}
            icon={activeLayout === "script" ? <CheckIcon /> : <span />}
            onClick={() => {
              close();
              onSelectLayout("script");
            }}
          />
        )}
        <MenuItemPrimitive
          label={t("timelineRedesign.layout.audio", { defaultValue: "Audio" })}
          selected={activeLayout === "audio"}
          icon={activeLayout === "audio" ? <CheckIcon /> : <span />}
          shortcut={dawShortcut || undefined}
          onClick={() => {
            close();
            onSelectLayout("audio");
          }}
        />

        <MenuItemPrimitive
          dividerBefore
          label={t("timelineRedesign.layout.customDockable", {
            defaultValue: "Custom (dockable)"
          })}
          selected={isCustomMode && activeSavedCustomName === null}
          icon={
            isCustomMode && activeSavedCustomName === null ? <CheckIcon /> : <span />
          }
          onClick={() => {
            close();
            if (activeSavedCustomName !== null) {
              act(() => dockStore.getState().selectLayout(model.presets[0]));
            }
            onSelectLayout("custom");
          }}
        />

        {customLayouts.map((entry) => {
          const selected = isCustomMode && activeSavedCustomName === entry.name;
          return (
            <MenuItemPrimitive
              key={entry.name}
              label={entry.name}
              selected={selected}
              icon={selected ? <CheckIcon /> : <span />}
              onClick={() => {
                close();
                act(() => dockStore.getState().selectLayout(entry.name));
                onSelectLayout("custom");
              }}
            />
          );
        })}

        <MenuItemPrimitive
          dividerBefore
          label={t("timelineRedesign.layout.saveLayoutAs", {
            defaultValue: "Save layout as…"
          })}
          icon={<SaveOutlinedIcon />}
          onClick={() => openDialog({ mode: "save" })}
        />

        {activeSavedCustomName !== null && (
          <MenuItemPrimitive
            label={t("batch2_2.layout.renameMenu")}
            icon={<DriveFileRenameOutlineIcon />}
            onClick={() =>
              openDialog({ mode: "rename", from: activeSavedCustomName })
            }
          />
        )}
        {activeSavedCustomName !== null && (
          <MenuItemPrimitive
            label={t("batch2_2.layout.delete")}
            icon={<DeleteOutlineOutlinedIcon />}
            color="error"
            onClick={() => {
              close();
              act(() => dockStore.getState().deleteLayout(activeSavedCustomName));
            }}
          />
        )}

        {isCustomMode && (
          <MenuItemPrimitive
            dividerBefore
            label={t("timelineRedesign.layout.resetLayout", {
              defaultValue: "Reset layout"
            })}
            icon={<RestartAltIcon />}
            disabled={dockActiveName === null}
            onClick={() => {
              close();
              act(() => dockStore.getState().resetLayout());
            }}
          />
        )}

        {isCustomMode && dockPanels.length > 0 && (
          <ListSubheader>{t("batch2_2.layout.panels")}</ListSubheader>
        )}
        {isCustomMode &&
          dockPanels.map((panel) => {
            const shown = !dockHidden.includes(panel.id);
            return (
              <MenuItemPrimitive
                key={panel.id}
                label={panel.title}
                icon={
                  shown ? (
                    <VisibilityOutlinedIcon />
                  ) : (
                    <VisibilityOffOutlinedIcon />
                  )
                }
                disabled={model.requiredPanels.includes(panel.id)}
                secondary={shown ? undefined : t("batch2_2.layout.hidden")}
                onClick={() =>
                  act(() =>
                    dockStore
                      .getState()
                      .dispatch({ type: shown ? "hide" : "reveal", panelId: panel.id })
                  )
                }
              />
            );
          })}
      </ContextMenu>

      <Dialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        maxWidth="xs"
        fullWidth
        title={
          dialog?.mode === "rename"
            ? t("batch2_2.layout.renameTitle")
            : t("batch2_2.layout.saveTitle")
        }
        onConfirm={confirmName}
        confirmText={
          dialog?.mode === "rename"
            ? t("batch2_2.layout.rename")
            : t("batch2_2.layout.save")
        }
        confirmDisabled={!name.trim()}
      >
        <FlexColumn gap={SPACING.md}>
          <TextInput
            label={t("batch2_2.layout.nameLabel")}
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && name.trim()) {
                event.preventDefault();
                confirmName();
              }
            }}
          />
          {error && (
            <ErrorBanner
              report={{
                source: "panel-crash",
                summary: t("batch2_2.layout.reportSummary", {
                  editor: capitalizeLabel(model.editorLabel)
                }),
                errorText: error
              }}
            >
              {error}
            </ErrorBanner>
          )}
        </FlexColumn>
      </Dialog>
    </>
  );
}

export default TimelineLayoutMenu;
