import React, { memo, useCallback, useId } from "react";
import { useTranslation } from "react-i18next";
import OpenInNewOutlinedIcon from "@mui/icons-material/OpenInNewOutlined";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import {
  AlertBanner,
  Caption,
  Card,
  EditorButton,
  FlexColumn,
  FlexRow,
  Label,
  Text,
  TextInput,
  SPACING
} from "../ui_primitives";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  useProviderKeyEntry,
  type KeyEntryOutcome
} from "../../hooks/useProviderKeyEntry";
import { openSettingsTab } from "../workspace/openPageTab";
import type { WorkerTarget } from "../../hooks/useWorkers";

/** Display name of each worker target, as the provider calls itself. */
export const WORKER_PROVIDER_LABEL = {
  runpod: "RunPod",
  vast: "Vast.ai",
  verda: "Verda"
} satisfies Record<WorkerTarget, string>;

/**
 * Targets that authenticate with one pasted key, and where the user creates
 * it. Verda needs a client id and secret, so it is set up in Settings.
 */
const SINGLE_KEY_TARGETS: Partial<
  Record<WorkerTarget, { secretKey: string; keyUrl: string }>
> = {
  runpod: {
    secretKey: "RUNPOD_API_KEY",
    keyUrl: "https://www.runpod.io/console/user/settings"
  },
  vast: {
    secretKey: "VAST_API_KEY",
    keyUrl: "https://cloud.vast.ai/manage-keys/"
  }
};

interface WorkerApiKeySetupProps {
  target: WorkerTarget;
}

/**
 * Connects a worker provider without leaving the worker flow. The key is
 * checked against the provider before it is stored, the same way provider
 * onboarding stores model keys. Saving refreshes the worker key status, so the
 * caller hides this card once the key resolves.
 */
const WorkerApiKeySetup: React.FC<WorkerApiKeySetupProps> = ({ target }) => {
  const { t } = useTranslation();
  const inputId = useId();
  const addNotification = useNotificationStore((s) => s.addNotification);

  const provider = WORKER_PROVIDER_LABEL[target];
  const keyTarget = SINGLE_KEY_TARGETS[target];

  const handleSaved = useCallback(
    ({ status }: KeyEntryOutcome) => {
      const verified = status === "verified";
      addNotification({
        type: verified ? "success" : "warning",
        content: verified
          ? t("i18n-next33.provider.connected", { provider })
          : t("i18n-next33.provider.keyUnverified"),
        alert: true
      });
    },
    [addNotification, provider, t]
  );
  const entry = useProviderKeyEntry(keyTarget?.secretKey, handleSaved, "worker_setup");

  if (!keyTarget) {
    return (
      <AlertBanner
        severity="warning"
        compact
        title={t("screens4_8.workers.apiKey.title", { provider })}
      >
        <FlexColumn gap={SPACING.sm} align="flex-start">
          <span>
            {t("screens4_8.workers.apiKey.settingsDescription", { provider })}
          </span>
          <EditorButton
            density="compact"
            variant="outlined"
            color="inherit"
            size="small"
            startIcon={<SettingsOutlinedIcon />}
            onClick={() => openSettingsTab("providers")}
          >
            {t("screens4_8.workers.apiKey.openSettings")}
          </EditorButton>
        </FlexColumn>
      </AlertBanner>
    );
  }

  return (
    <Card variant="outlined" padding="normal" className="nodrag nowheel">
      <FlexColumn gap={SPACING.md}>
        <FlexColumn gap={SPACING.micro}>
          <Text size="normal" weight={600}>
            {t("screens4_8.workers.apiKey.title", { provider })}
          </Text>
          <Caption size="small">
            {t("screens4_8.workers.apiKey.description", { provider })}
          </Caption>
        </FlexColumn>
        <FlexColumn gap={SPACING.xs}>
          <Label htmlFor={inputId}>
            {t("i18n-next33.provider.apiKeyLabel", { provider })}
          </Label>
          <FlexRow gap={SPACING.sm} align="center">
            <TextInput
              id={inputId}
              size="small"
              type="password"
              label={t("i18n-next33.provider.apiKeyLabel", { provider })}
              hideLabel
              placeholder={t("i18n-next33.provider.apiKeyPlaceholder", { provider })}
              value={entry.value}
              onChange={(e) => entry.setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void entry.save();
                }
              }}
              error={entry.rejected}
              fullWidth
            />
            <EditorButton
              variant="contained"
              size="small"
              onClick={() => void entry.save()}
              disabled={!entry.value.trim()}
              loading={entry.saving}
              sx={{ flexShrink: 0 }}
            >
              {t("i18n-next33.provider.connect")}
            </EditorButton>
          </FlexRow>
          {entry.rejected && (
            <AlertBanner severity="error">
              {t("i18n-next33.provider.keyRejected")}
            </AlertBanner>
          )}
        </FlexColumn>
        <FlexRow gap={SPACING.xs} align="center" wrap>
          <EditorButton
            density="compact"
            variant="text"
            color="inherit"
            size="small"
            endIcon={<OpenInNewOutlinedIcon />}
            onClick={() =>
              window.open(keyTarget.keyUrl, "_blank", "noopener,noreferrer")
            }
          >
            {t("i18n-next33.provider.getKey", { provider })}
          </EditorButton>
          {entry.rejected && (
            <EditorButton
              density="compact"
              variant="text"
              color="inherit"
              size="small"
              onClick={() => void entry.saveAnyway()}
              disabled={entry.saving}
            >
              {t("i18n-next33.provider.saveAnyway")}
            </EditorButton>
          )}
        </FlexRow>
        {entry.saveFailed && (
          <AlertBanner severity="error" compact>
            {t("i18n-next33.provider.saveError")}
          </AlertBanner>
        )}
      </FlexColumn>
    </Card>
  );
};

export default memo(WorkerApiKeySetup);
