/** @jsxImportSource @emotion/react */
import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { useShallow } from "zustand/react/shallow";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import {
  Button, Caption, Dialog, FlexColumn, FlexRow, Text,
  BORDER_RADIUS, SPACING
} from "../ui_primitives";
import { useSecrets } from "../../hooks/useSecrets";
import useProviderOnboardingStore from "../../stores/ProviderOnboardingStore";
import { isElectron, isLocalhost } from "../../lib/env";
import { openSettingsTab } from "../workspace/openPageTab";
import { formatGenericProviderName } from "../../utils/providerDisplay";
import ProviderOnboardingCard from "./ProviderOnboardingCard";
import ProviderDirectory from "./ProviderDirectory";
import LocalModelsRow from "./LocalModelsRow";
import {
  directoryProviders,
  isChineseLanguage,
  mainlandChinaProviders,
  providersForCapability,
  signInForCapability
} from "./providerOnboardingCatalog";

const ProviderOnboardingDialog: React.FC = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const { open, capability, stepCapabilities, reason, authFailure, highlightSecretKey, dismiss } =
    useProviderOnboardingStore(useShallow((s) => ({
      open: s.open, capability: s.capability, stepCapabilities: s.stepCapabilities,
      reason: s.reason, authFailure: s.authFailure, highlightSecretKey: s.highlightSecretKey, dismiss: s.dismiss
    })));
  const { secrets } = useSecrets();
  const configuredKeys = useMemo(
    () => new Set(secrets.filter((s) => s.is_configured).map((s) => s.key)),
    [secrets]
  );
  const providers = useMemo(
    () => providersForCapability(capability, stepCapabilities),
    [capability, stepCapabilities]
  );
  const forStep = (stepCapabilities?.length ?? 0) > 0;
  // A step only some providers run keeps its short list (study 12): the
  // registry cannot say which of the others run it.
  // In Chinese the short list starts with providers that work in mainland
  // China. The curated ones are blocked there (study 22).
  const chinaFirst = isChineseLanguage(i18n.language) && !forStep;
  const chinaProviders = useMemo(
    () => (chinaFirst ? mainlandChinaProviders(capability) : []),
    [chinaFirst, capability]
  );
  const moreProviders = useMemo(
    () =>
      forStep
        ? []
        : directoryProviders(capability).filter(
            (provider) =>
              !chinaProviders.some((first) => first.secretKey === provider.secretKey)
          ),
    [forStep, capability, chinaProviders]
  );
  // One row per provider: a subscription sign-in sits on its provider's row,
  // so the key rows stay above the fold (review F4). In Chinese the mainland
  // providers lead.
  const listed = [...chinaProviders, ...providers];
  const showLocal = (isElectron || isLocalhost) &&
    (!capability || capability === "generate_message" || capability === "generate_embedding");
  const authFailureReason = !authFailure
    ? undefined
    : authFailure.provider
      ? t("batch2_7.providerOnboarding.credentialsRejected", {
          provider: formatGenericProviderName(authFailure.provider)
        })
      : t("batch2_7.providerOnboarding.credentialsRejectedUnknown");
  const handleOpenSettings = useCallback(() => {
    dismiss();
    openSettingsTab("providers");
  }, [dismiss]);

  if (!open) return null;

  return (
    <Dialog
      open={open}
      onClose={dismiss}
      maxWidth="sm"
      fullWidth
      title={t("batch2_7.providerOnboarding.title")}
      actions={
        <>
          <Button variant="text" color="inherit" onClick={handleOpenSettings} sx={{ mr: "auto" }}>{t("batch2_7.providerOnboarding.allProviders")}</Button>
          <Button variant="contained" onClick={dismiss}>{t("batch2_7.providerOnboarding.done")}</Button>
        </>
      }
    >
      <FlexColumn gap={SPACING.xxl}>
        <FlexColumn gap={SPACING.md}>
          <Text sx={{ maxWidth: "60ch" }}>
            {reason ?? authFailureReason ?? (forStep
              ? configuredKeys.size > 0
                ? t("batch2_7.providerOnboarding.stepPrompt")
                : t("batch2_7.providerOnboarding.stepPromptNone")
              : capability
                ? t("batch2_7.providerOnboarding.capabilityPrompt", { capability: t(`batch2_7.providerOnboarding.capabilities.${capability}`) })
                : t("batch2_7.providerOnboarding.chooseProvider"))}
          </Text>
          <Caption size="small">{t("batch2_7.providerOnboarding.billing")}</Caption>
        </FlexColumn>
        {listed.length > 0 && (
          <FlexColumn sx={{ border: `1px solid ${theme.vars.palette.divider}`, borderRadius: BORDER_RADIUS.lg, overflow: "hidden" }}>
            {listed.map((provider) => (
              <ProviderOnboardingCard
                key={provider.id}
                provider={provider}
                configured={configuredKeys.has(provider.secretKey)}
                defaultExpanded={highlightSecretKey === provider.secretKey}
                onOpenSettings={handleOpenSettings}
                signIn={signInForCapability(provider, capability, stepCapabilities)}
              />
            ))}
          </FlexColumn>
        )}
        <ProviderDirectory
          providers={moreProviders}
          configuredKeys={configuredKeys}
          onOpenSettings={handleOpenSettings}
          note={capability
            ? t("batch2_7.providerOnboarding.directoryCapabilityNote", { capability: t(`batch2_7.providerOnboarding.capabilities.${capability}`) })
            : undefined}
        />
        {showLocal && <LocalModelsRow />}
        <FlexRow gap={SPACING.md} align="center">
          <LockOutlinedIcon sx={{ fontSize: "1.2em", color: theme.vars.palette.text.secondary }} />
          <Caption>{t("batch2_7.providerOnboarding.encryptedKeys")}</Caption>
        </FlexRow>
      </FlexColumn>
    </Dialog>
  );
};

export default memo(ProviderOnboardingDialog);
