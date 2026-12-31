import { SaveOutlinedIcon, FolderOutlinedIcon } from "@nodetool-ai/ui/icons";
import { useEffect, useMemo, useState, useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import useRemoteSettingsStore, {
  type SettingWithValue
} from "../../stores/RemoteSettingStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  isFileExplorerAvailable,
  isSystemDirectoryAvailable,
  openHuggingfacePath,
  openOllamaPath,
  openInstallationPath,
  openLogsPath,
  openAssetsPath,
  openInExplorer
} from "../../utils/fileExplorer";
import { isElectron } from "../../utils/browser";
import { isLocalhost } from "../../lib/env";
import { formatSettingLabel } from "./settingsLabel";
import {
  Caption,
  Card,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  Label,
  LoadingSpinner,
  SectionHeader,
  SPACING,
  Text,
  TextInput,
  ToolbarIconButton
} from "../ui_primitives";
import "./FoldersSettingsMenu.css";

/** Env vars in the Folders group that hold numeric thresholds rather than paths. */
const NON_PATH_FOLDER_SETTINGS = new Set([
  "NODETOOL_EXTERNAL_ASSET_THRESHOLD_BYTES",
  "NODETOOL_VIDEO_PROXY_MIN_SIZE_PX"
]);

/** Friendly sentence-case labels for known Folders group settings. */
const FOLDER_FIELD_LABELS: Record<string, { key: string; fallback: string }> = {
  FONT_PATH: { key: "screens4_3.folders.fields.fontPath", fallback: "Fonts folder" },
  BLENDER_PATH: {
    key: "screens4_3.folders.fields.blenderPath",
    fallback: "Blender executable path"
  },
  MODEL_FOLDERS: {
    key: "screens4_3.folders.fields.modelFolders",
    fallback: "Extra local model folders"
  },
  PROJECTS_DIR: {
    key: "screens4_3.folders.fields.projectsDir",
    fallback: "Projects folder"
  },
  VECTORSTORE_DB_PATH: {
    key: "screens4_3.folders.fields.vectorstoreDbPath",
    fallback: "Vector database path"
  },
  USERS_FILE: {
    key: "screens4_3.folders.fields.usersFile",
    fallback: "Users registry file"
  },
  NODETOOL_EXTERNAL_ASSET_THRESHOLD_BYTES: {
    key: "screens4_3.folders.fields.externalAssetThreshold",
    fallback: "Link large imports threshold (bytes)"
  },
  NODETOOL_VIDEO_PROXY_MIN_SIZE_PX: {
    key: "screens4_3.folders.fields.videoProxyMinSize",
    fallback: "Video preview proxy minimum size (px)"
  }
};

interface FolderButtonProps {
  label: string;
  onClick: () => void;
}

const FolderButton = ({ label, onClick }: FolderButtonProps) => (
  <EditorButton
    variant="outlined"
    color="inherit"
    startIcon={<FolderOutlinedIcon />}
    onClick={onClick}
  >
    {label}
  </EditorButton>
);

interface OpenFolderButtonProps {
  settingValue: string | undefined;
}

const OpenFolderButton = memo(({ settingValue }: OpenFolderButtonProps) => {
  const { t } = useTranslation();
  const handleClick = useCallback(() => {
    if (settingValue) {
      openInExplorer(settingValue);
    }
  }, [settingValue]);

  if (!settingValue?.trim()) {
    return null;
  }

  return (
    <ToolbarIconButton
      icon={<FolderOutlinedIcon fontSize="small" />}
      tooltip={t("screens4_3.folders.openInExplorer")}
      ariaLabel={t("screens4_3.folders.openInExplorer")}
      onClick={handleClick}
      className="nt-web-folders-settings-menu-5550c1-sx-1"
    />
  );
});

OpenFolderButton.displayName = "OpenFolderButton";

const FoldersSettings = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const updateSettings = useRemoteSettingsStore((state) => state.updateSettings);
  const fetchSettings = useRemoteSettingsStore((state) => state.fetchSettings);
  const storeSettingsByGroup = useRemoteSettingsStore((state) => state.settingsByGroup);
  const settings = useRemoteSettingsStore((state) => state.settings);
  const addNotification = useNotificationStore((state) => state.addNotification);
  const { data, isSuccess, isLoading } = useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings
  });

  const [settingValues, setSettingValues] = useState<Record<string, string>>({});

  const folderSettings = useMemo<SettingWithValue[]>(() => {
    if (storeSettingsByGroup && storeSettingsByGroup.size > 0) {
      return storeSettingsByGroup.get("Folders") ?? [];
    }
    const list = data || settings;
    if (!Array.isArray(list)) {
      return [];
    }
    return list.filter((setting) => setting.group === "Folders");
  }, [data, settings, storeSettingsByGroup]);

  useEffect(() => {
    if (folderSettings.length === 0) {
      return;
    }
    setSettingValues((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const setting of folderSettings) {
        if (!(setting.env_var in next)) {
          next[setting.env_var] = setting.value != null ? String(setting.value) : "";
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [folderSettings]);

  const isDirty = useMemo(() => {
    for (const setting of folderSettings) {
      const current = settingValues[setting.env_var];
      if (current === undefined) continue;
      const original = setting.value != null ? String(setting.value) : "";
      if (current !== original) return true;
    }
    return false;
  }, [folderSettings, settingValues]);

  const updateSettingsMutation = useMutation({
    mutationFn: ({
      settings: nextSettings,
      secrets
    }: {
      settings: Record<string, string>;
      secrets: Record<string, string>;
    }) => updateSettings(nextSettings, secrets),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (error: Error) => {
      addNotification({
        content: t("screens4_3.folders.saveError", { error: error.message }),
        type: "error",
        alert: true
      });
    }
  });

  const handleChange = useCallback((envVar: string, value: string) => {
    setSettingValues((prev) => ({ ...prev, [envVar]: value }));
  }, []);

  const handleDiscard = useCallback(() => {
    const reset: Record<string, string> = {};
    for (const setting of folderSettings) {
      reset[setting.env_var] = setting.value != null ? String(setting.value) : "";
    }
    setSettingValues(reset);
  }, [folderSettings]);

  const handleSave = useCallback(() => {
    const settingsToSave: Record<string, string> = {};
    const secretsToSave: Record<string, string> = {};

    for (const setting of folderSettings) {
      const value = settingValues[setting.env_var];
      if (value !== undefined) {
        if (setting.is_secret) {
          secretsToSave[setting.env_var] = value;
        } else {
          settingsToSave[setting.env_var] = value;
        }
      }
    }

    updateSettingsMutation.mutate(
      { settings: settingsToSave, secrets: secretsToSave },
      {
        onSuccess: () => {
          addNotification({
            content: t("screens4_3.folders.saved"),
            type: "success",
            alert: true
          });
        }
      }
    );
  }, [addNotification, folderSettings, settingValues, updateSettingsMutation, t]);

  const canOpenFolders = isElectron && isLocalhost && isFileExplorerAvailable();
  const canOpenSystemFolders = isElectron && isLocalhost && isSystemDirectoryAvailable();
  const hasFolderSettings = folderSettings.length > 0;
  const showEmpty = isSuccess && !hasFolderSettings && !canOpenFolders && !canOpenSystemFolders;

  return (
    <FlexColumn gap={SPACING.xl} className="settings-section folders-settings">
      <Caption color="secondary">
        {t(
          "screens4_3.folders.intro",
          "Choose where NodeTool stores projects, local models, fonts, and helper tools on this computer."
        )}
      </Caption>

      {isLoading && (
        <LoadingSpinner size="small" text={t("screens4_3.folders.loading")} />
      )}

      {canOpenSystemFolders && (
        <Card variant="outlined" padding="comfortable">
          <FlexColumn gap={SPACING.md}>
            <SectionHeader
              size="small"
              title={t("screens4_3.folders.systemFolders")}
              subtitle={t("screens4_3.folders.systemFoldersDescription")}
            />
            <FlexRow gap={SPACING.sm} wrap>
              <FolderButton
                label={t("screens4_3.folders.installation")}
                onClick={openInstallationPath}
              />
              <FolderButton
                label={t("screens4_3.folders.logs")}
                onClick={openLogsPath}
              />
              <FolderButton
                label={t("screens4_3.folders.assets")}
                onClick={openAssetsPath}
              />
            </FlexRow>
          </FlexColumn>
        </Card>
      )}

      {canOpenFolders && (
        <Card variant="outlined" padding="comfortable">
          <FlexColumn gap={SPACING.md}>
            <SectionHeader
              size="small"
              title={t("screens4_3.folders.modelFolders")}
              subtitle={t("screens4_3.folders.modelFoldersDescription")}
            />
            <FlexRow gap={SPACING.sm} wrap>
              <FolderButton
                label={t("screens4_3.folders.huggingFaceModels")}
                onClick={openHuggingfacePath}
              />
              <FolderButton
                label={t("screens4_3.folders.ollamaModels")}
                onClick={openOllamaPath}
              />
            </FlexRow>
          </FlexColumn>
        </Card>
      )}

      {isSuccess && hasFolderSettings && (
        <FlexColumn gap={SPACING.lg}>
          {(canOpenFolders || canOpenSystemFolders) && (
            <SectionHeader
              size="small"
              title={t("screens4_3.folders.customPaths", "Custom paths and limits")}
            />
          )}
          <FlexColumn gap={SPACING.lg}>
            {folderSettings.map((setting) => {
              const inputId = `${setting.env_var.toLowerCase()}-input`;
              const mapped = FOLDER_FIELD_LABELS[setting.env_var];
              const fieldLabel = mapped
                ? t(mapped.key, mapped.fallback)
                : formatSettingLabel(setting.env_var);
              const showExplorerAction = !NON_PATH_FOLDER_SETTINGS.has(setting.env_var);

              return (
                <FlexColumn key={setting.env_var} gap={SPACING.xs}>
                  <Label htmlFor={inputId}>{fieldLabel}</Label>
                  <FlexRow align="center" gap={SPACING.xs} fullWidth>
                    <TextInput
                      type="text"
                      autoComplete="off"
                      id={inputId}
                      label={fieldLabel}
                      hideLabel
                      size="small"
                      fullWidth
                      value={settingValues[setting.env_var] ?? ""}
                      onChange={(e) => handleChange(setting.env_var, e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                    />
                    {showExplorerAction && (
                      <OpenFolderButton settingValue={settingValues[setting.env_var]} />
                    )}
                  </FlexRow>
                  {setting.description && (
                    <Caption color="secondary">{setting.description}</Caption>
                  )}
                </FlexColumn>
              );
            })}
          </FlexColumn>

          {isDirty && (
            <Card variant="outlined" padding="compact">
              <FlexRow align="center" justify="space-between" gap={SPACING.md} wrap>
                <Text size="small" color="secondary">
                  {t("screens4_5.remoteSettings.unsavedChanges")}
                </Text>
                <FlexRow align="center" gap={SPACING.sm}>
                  <EditorButton
                    variant="text"
                    color="inherit"
                    onClick={handleDiscard}
                    disabled={updateSettingsMutation.isPending}
                  >
                    {t("screens4_5.remoteSettings.discard")}
                  </EditorButton>
                  <EditorButton
                    variant="contained"
                    color="primary"
                    startIcon={<SaveOutlinedIcon />}
                    loading={updateSettingsMutation.isPending}
                    onClick={handleSave}
                  >
                    {t("screens4_3.folders.saveLabel", "Save folder settings")}
                  </EditorButton>
                </FlexRow>
              </FlexRow>
            </Card>
          )}
        </FlexColumn>
      )}

      {showEmpty && (
        <EmptyState
          variant="no-data"
          size="small"
          title={t("screens4_3.folders.empty")}
        />
      )}
    </FlexColumn>
  );
};

export default memo(FoldersSettings);
