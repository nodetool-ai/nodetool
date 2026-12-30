/** @jsxImportSource @emotion/react */
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { useShallow } from "zustand/react/shallow";
import { LockOutlinedIcon } from "@nodetool-ai/ui/icons";
import { Caption, Dialog, EditorButton, FlexColumn, FlexRow, Text, BORDER_RADIUS, SPACING } from "../ui_primitives";
import { useSecrets } from "../../hooks/useSecrets";
import { useProviders } from "../../hooks/useProviders";
import useProviderOnboardingStore, {
  type OnboardingCapability
} from "../../stores/ProviderOnboardingStore";
import { isElectron, isLocalhost } from "../../lib/env";
import { openSettingsTab } from "../workspace/openPageTab";
import { openBrowserExtensionSettings } from "../../lib/chromeExtensionProvider";
import { formatGenericProviderName } from "../../utils/providerDisplay";
import LocalComfyConnect from "../comfy/LocalComfyConnect";
import ProviderOnboardingCard from "./ProviderOnboardingCard";
import ProviderDirectory from "./ProviderDirectory";
import LocalModelsRow from "./LocalModelsRow";
import GeminiPlanRow from "./GeminiPlanRow";
import ChromeExtensionStep from "./ChromeExtensionStep";
import {
  directoryProviders,
  isChineseLanguage,
  mainlandChinaProviders,
  providersForCapability,
  signInForCapability
} from "./providerOnboardingCatalog";
import "./ProviderOnboardingDialog.css";

/** Curated rows shown before the rest move behind "More providers". */
const FEATURED_LIMIT = 5;

/** What Gemini does on a Google plan, through the Chrome extension. */
const GEMINI_PLAN_CAPABILITIES: readonly OnboardingCapability[] = [
  "generate_message",
  "text_to_image",
  "text_to_video"
];

/** What a local ComfyUI server generates. */
const COMFY_CAPABILITIES: readonly OnboardingCapability[] = [
  "text_to_image",
  "text_to_video"
];

/**
 * Closes the dialog once the person connects what the blocked action needs.
 * It acts only when nothing connected could serve the need as the dialog
 * opened, so a dialog opened to add a second provider or to replace a
 * refused credential stays open.
 */
const useCloseOnceConnected = (hold: boolean): void => {
  const { capability, stepCapabilities, dismiss } =
    useProviderOnboardingStore(useShallow((s) => ({
      capability: s.capability, stepCapabilities: s.stepCapabilities, dismiss: s.dismiss
    })));
  const { providers, isLoading } = useProviders();
  const satisfied = useMemo(() => {
    const needs = stepCapabilities?.length
      ? stepCapabilities
      : capability
        ? [capability]
        : [];
    return providers.some((p) => needs.some((need) => p.capabilities?.includes(need)));
  }, [providers, capability, stepCapabilities]);
  const blockedAtOpen = useRef<boolean | null>(null);

  useEffect(() => {
    if (isLoading) {
      return;
    }
    if (blockedAtOpen.current === null) {
      blockedAtOpen.current = !satisfied;
      return;
    }
    if (blockedAtOpen.current && satisfied && !hold) {
      blockedAtOpen.current = false;
      dismiss();
    }
  }, [isLoading, satisfied, hold, dismiss]);
};

const CloseOnceConnected: React.FC = () => {
  useCloseOnceConnected(false);
  return null;
};

/** Hold auto-close only while the user explicitly opened the Chrome extension sub-page. */
const LocalCloseOnceConnected: React.FC = () => {
  const step = useProviderOnboardingStore((s) => s.step);
  useCloseOnceConnected(step === "extension");
  return null;
};

interface ProviderListActionsProps {
  onOpenSettings: () => void;
  onDone: () => void;
}

const ProviderListActions: React.FC<ProviderListActionsProps> = ({
  onOpenSettings,
  onDone
}) => {
  const { t } = useTranslation();
  return (
    <>
      <EditorButton variant="text" color="inherit" onClick={onOpenSettings} className="nt-web-provider-onboarding-dialog-99b84c-sx-1">{t("batch2_7.providerOnboarding.allProviders")}</EditorButton>
      <EditorButton variant="contained" onClick={onDone}>{t("batch2_7.providerOnboarding.done")}</EditorButton>
    </>
  );
};

/**
 * The one connect dialog. It lists the providers that serve the blocked
 * capability, with plan sign-ins on their provider's row. A local install
 * adds Gemini through the Chrome extension, local models and ComfyUI, and a
 * second page that sets the extension up.
 */
const ProviderOnboardingDialog: React.FC = () => {
  const open = useProviderOnboardingStore((s) => s.open);
  // The connection queries start only once the dialog is open.
  return open ? <OpenProviderOnboardingDialog /> : null;
};

const OpenProviderOnboardingDialog: React.FC = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const { capability, stepCapabilities, reason, authFailure, highlightSecretKey, step, setStep, dismiss } =
    useProviderOnboardingStore(useShallow((s) => ({
      capability: s.capability, stepCapabilities: s.stepCapabilities,
      reason: s.reason, authFailure: s.authFailure, highlightSecretKey: s.highlightSecretKey,
      step: s.step, setStep: s.setStep, dismiss: s.dismiss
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
  // A long curated list shows its recommended rows, plus any the person
  // already uses or was sent here for. The rest lead "More providers".
  const featured = useMemo(
    () =>
      forStep || providers.length <= FEATURED_LIMIT
        ? providers
        : providers.filter(
            (provider) =>
              provider.recommended ||
              provider.secretKey === highlightSecretKey ||
              configuredKeys.has(provider.secretKey)
          ),
    [forStep, providers, highlightSecretKey, configuredKeys]
  );
  const moreProviders = useMemo(
    () =>
      forStep
        ? []
        : [
            ...providers.filter((provider) => !featured.includes(provider)),
            ...directoryProviders(capability).filter(
              (provider) =>
                !chinaProviders.some((first) => first.secretKey === provider.secretKey)
            )
          ],
    [forStep, providers, featured, capability, chinaProviders]
  );
  // One row per provider: a subscription sign-in sits on its provider's row,
  // so the key rows stay above the fold (review F4). In Chinese the mainland
  // providers lead.
  const listed = [...chinaProviders, ...featured];
  const local = isElectron || isLocalhost;
  const serves = (capabilities: readonly OnboardingCapability[]) =>
    local && !forStep && (!capability || capabilities.includes(capability));
  const showGeminiPlan = serves(GEMINI_PLAN_CAPABILITIES);
  const showComfy = serves(COMFY_CAPABILITIES);
  const showLocal = local &&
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
  const handleOpenExtensionSettings = useCallback(() => {
    dismiss();
    openBrowserExtensionSettings();
  }, [dismiss]);
  const handleNext = useCallback(() => setStep("extension"), [setStep]);
  const handleBack = useCallback(() => setStep("providers"), [setStep]);
  const frame = {
    border: `1px solid ${theme.vars.palette.divider}`,
    borderRadius: BORDER_RADIUS.lg,
    overflow: "hidden"
  };

  if (local && step === "extension") {
    return (
      <Dialog
        open
        onClose={dismiss}
        maxWidth="sm"
        fullWidth
        title={t("batch2_7.providerOnboarding.addExtensionTitle")}
        actions={
          <>
            <EditorButton variant="text" color="inherit" onClick={handleBack} className="nt-web-provider-onboarding-dialog-99b84c-sx-1">{t("i18n-next118.providerOnboarding.back")}</EditorButton>
            <EditorButton variant="text" color="inherit" onClick={handleOpenExtensionSettings}>{t("batch2_7.providerOnboarding.setUpInSettings")}</EditorButton>
            <EditorButton variant="contained" onClick={dismiss}>{t("batch2_7.providerOnboarding.done")}</EditorButton>
          </>
        }
      >
        <LocalCloseOnceConnected />
        <ChromeExtensionStep />
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={dismiss}
      maxWidth="sm"
      fullWidth
      title={t("batch2_7.providerOnboarding.title")}
      actions={
        <ProviderListActions
          onOpenSettings={handleOpenSettings}
          onDone={dismiss}
        />
      }
    >
      {local ? <LocalCloseOnceConnected /> : <CloseOnceConnected />}
      <FlexColumn gap={SPACING.xxl}>
        <Text className="nt-web-provider-onboarding-dialog-99b84c-sx-2">
          {reason ?? authFailureReason ?? (forStep
            ? configuredKeys.size > 0
              ? t("batch2_7.providerOnboarding.stepPrompt")
              : t("batch2_7.providerOnboarding.stepPromptNone")
            : capability
              ? t("batch2_7.providerOnboarding.capabilityPrompt", { capability: t(`batch2_7.providerOnboarding.capabilities.${capability}`) })
              : t("batch2_7.providerOnboarding.chooseProvider", {
                  defaultValue:
                    "Choose an account or API key to generate images, video, audio, or chat."
                }))}
        </Text>
        {(listed.length > 0 || showGeminiPlan) && (
          <FlexColumn sx={frame}>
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
            {showGeminiPlan && <GeminiPlanRow onSetUp={handleNext} />}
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
        {showComfy && (
          <FlexColumn sx={frame}>
            <LocalComfyConnect onStarted={dismiss} />
          </FlexColumn>
        )}
        <FlexRow gap={SPACING.md} align="center">
          <LockOutlinedIcon sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-provider-onboarding-dialog-99b84c-sx-3" />
          <Caption>
            {t("batch2_7.providerOnboarding.billingAndSecurity", {
              defaultValue:
                "API usage is billed directly by your provider. Keys are encrypted and managed in Settings."
            })}
          </Caption>
        </FlexRow>
      </FlexColumn>
    </Dialog>
  );
};

export default memo(ProviderOnboardingDialog);
