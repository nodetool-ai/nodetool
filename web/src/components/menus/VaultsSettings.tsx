/** @jsxImportSource @emotion/react */
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { AlertBanner, Caption, Chip, ConfirmDialog, Dialog, EditorButton, EmptyState, FlexColumn, FlexRow, SPACING, Text, TextInput } from "../ui_primitives";
import "./VaultsSettings.css";

const DEFAULT_VAULT_ID = "default";

interface VaultInfo {
  id: string;
  name: string;
  dbPath?: string | null;
}

interface VaultListResult {
  vaults: VaultInfo[];
  activeVaultId: string;
}

/**
 * Electron-only settings section for managing vaults — switchable, isolated
 * data stores, each backed by its own SQLite database. Talks to the desktop
 * app over `window.api.vaults`. Renders nothing when that bridge is absent
 * (e.g. the web build running in a plain browser).
 */
const VaultsSettings: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const vaultsApi = typeof window !== "undefined" ? window.api?.vaults : undefined;

  const [vaults, setVaults] = useState<VaultInfo[]>([]);
  const [activeVaultId, setActiveVaultId] = useState(DEFAULT_VAULT_ID);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<VaultInfo | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<VaultInfo | null>(null);

  const apply = useCallback((result: VaultListResult) => {
    setVaults(result.vaults);
    setActiveVaultId(result.activeVaultId);
  }, []);

  useEffect(() => {
    if (!vaultsApi) return;
    vaultsApi
      .list()
      .then(apply)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [vaultsApi, apply]);

  const run = useCallback(
    async (action: () => Promise<VaultListResult>) => {
      if (!vaultsApi || busy) return;
      setBusy(true);
      setError(null);
      try {
        apply(await action());
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [vaultsApi, busy, apply]
  );

  if (!vaultsApi) {
    return null;
  }

  const handleCreate = () => {
    const name = newName.trim();
    if (!name) return;
    void run(() => vaultsApi.create(name)).then(() => setNewName(""));
  };

  const handleSwitch = (id: string) => {
    // Switching restarts the backend and reloads the app; the list returned
    // here may never arrive because the window reloads first — that's fine.
    void run(() => vaultsApi.switch(id));
  };

  const handleRename = (vault: VaultInfo) => {
    setRenameValue(vault.name);
    setRenameTarget(vault);
  };

  const closeRename = () => setRenameTarget(null);

  const confirmRename = () => {
    if (!renameTarget) return;
    const name = renameValue.trim();
    const { id, name: currentName } = renameTarget;
    setRenameTarget(null);
    if (!name || name === currentName) return;
    void run(() => vaultsApi.rename(id, name));
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    const { id } = deleteTarget;
    void run(() => vaultsApi.delete(id));
  };

  return (
    <div className="settings-section">
      <Text component="h2" size="big" id="vaults" className="settings-heading">
        {t("screens4_7.vaults.title")}
      </Text>
      <div className="settings-item">
        <FlexColumn gap={SPACING.xl}>
          <FlexColumn gap={SPACING.xs}>
            <Text className="description">
              {t("screens4_7.vaults.description")}
            </Text>
            <Caption
              size="small"
              color="secondary"
              className="nt-web-vaults-settings-fa8301-sx-1"
            >
              {t(
                "screens4_7.vaults.switchImpact",
                "Each vault stores its own workflows, library assets, and settings on disk. Switching vaults leaves files in other vaults untouched, restarts the local server, and reloads the window."
              )}
            </Caption>
          </FlexColumn>

          {vaults.length === 0 ? (
            <EmptyState
              variant="empty"
              title={t("screens4_7.vaults.emptyTitle")}
              description={t("screens4_7.vaults.emptyDescription")}
              size="small"
            />
          ) : (
            <FlexColumn
              sx={{ border: `1px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper }} className="nt-web-vaults-settings-fa8301-sx-2"
            >
              {vaults.map((vault) => {
                const isActive = vault.id === activeVaultId;
                const isDefault = vault.id === DEFAULT_VAULT_ID;
                return (
                  <FlexRow
                    key={vault.id}
                    align="center"
                    justify="space-between"
                    gap={SPACING.lg}
                    wrap
                    sx={{ borderBottom: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-vaults-settings-fa8301-sx-3"
                  >
                    <FlexRow align="center" gap={SPACING.md} wrap className="nt-web-vaults-settings-fa8301-sx-4">
                      <Text>{vault.name}</Text>
                      {isActive && (
                        <Chip
                          label={t("screens4_7.vaults.active")}
                          color="success"
                          compact
                        />
                      )}
                    </FlexRow>
                    <FlexRow gap={SPACING.sm} align="center" wrap className="nt-web-vaults-settings-fa8301-sx-5">
                      {!isActive && (
                        <EditorButton
                          variant="contained"
                          size="small"
                          disabled={busy}
                          aria-label={t("screens4_7.vaults.switchVault", { name: vault.name })}
                          onClick={() => handleSwitch(vault.id)}
                          className="nt-web-vaults-settings-fa8301-sx-6"
                        >
                          {t("screens4_7.vaults.switch")}
                        </EditorButton>
                      )}
                      <EditorButton
                        variant="outlined"
                        color="inherit"
                        size="small"
                        disabled={busy || isDefault}
                        aria-label={t("screens4_7.vaults.renameVault", { name: vault.name })}
                        onClick={() => handleRename(vault)}
                        className="nt-web-vaults-settings-fa8301-sx-6"
                      >
                        {t("screens4_7.vaults.rename")}
                      </EditorButton>
                      <EditorButton
                        variant="outlined"
                        size="small"
                        color="error"
                        disabled={busy || isDefault || isActive}
                        aria-label={t("screens4_7.vaults.deleteVault", { name: vault.name })}
                        onClick={() => setDeleteTarget(vault)}
                        className="nt-web-vaults-settings-fa8301-sx-6"
                      >
                        {t("screens4_7.vaults.delete")}
                      </EditorButton>
                    </FlexRow>
                  </FlexRow>
                );
              })}
            </FlexColumn>
          )}

          <FlexRow gap={SPACING.md} align="flex-end" wrap>
            <TextInput
              label={t("screens4_7.vaults.newVaultName")}
              value={newName}
              size="small"
              autoComplete="off"
              disabled={busy}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handleCreate();
                }
              }}
              className="nt-web-vaults-settings-fa8301-sx-7"
            />
            <EditorButton
              variant="contained"
              size="small"
              disabled={busy || newName.trim().length === 0}
              onClick={handleCreate}
              className="nt-web-vaults-settings-fa8301-sx-8"
            >
              {t("screens4_7.vaults.create")}
            </EditorButton>
          </FlexRow>

          {error && (
            <AlertBanner severity="error">
              {t("screens4_7.vaults.operationError", { error })}
            </AlertBanner>
          )}
        </FlexColumn>
      </div>

      <Dialog
        open={renameTarget !== null}
        onClose={closeRename}
        title={t("screens4_7.vaults.renameDialogTitle")}
        onConfirm={confirmRename}
        confirmText={t("screens4_7.vaults.rename")}
        confirmDisabled={renameValue.trim().length === 0}
        maxWidth="xs"
        fullWidth
      >
        <TextInput
          label={t("screens4_7.vaults.vaultName")}
          value={renameValue}
          autoComplete="off"
          autoFocus
          fullWidth
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              confirmRename();
            }
          }}
        />
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        title={t("screens4_7.vaults.removeDialogTitle")}
        content={t("screens4_7.vaults.removeDialogContent", {
          name: deleteTarget?.name ?? ""
        })}
        confirmText={t("screens4_7.vaults.remove")}
        cancelText={t("screens4_7.vaults.cancel")}
        destructive
      />
    </div>
  );
};

export default VaultsSettings;
