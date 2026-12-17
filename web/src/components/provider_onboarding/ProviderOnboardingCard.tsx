/** @jsxImportSource @emotion/react */
import { memo, useCallback, useEffect, useRef, useState, useId } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import LoginIcon from "@mui/icons-material/Login";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import KeyRoundedIcon from "@mui/icons-material/KeyRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";

import {
  AlertBanner,
  Caption,
  Card,
  EditorButton,
  FieldError,
  FlexColumn,
  FlexRow,
  FormField,
  Text,
  TextInput,
  MOTION,
  SPACING,
  reducedMotion
} from "../ui_primitives";
import { useOAuthConnection } from "../../hooks/useOAuthConnection";
import { OAuthCallbackAddress } from "../oauth/OAuthCallbackAddress";
import { OAuthManualCompletionDialog } from "../oauth/OAuthManualCompletionDialog";
import useSecretsStore from "../../stores/SecretsStore";
import { accountWarning, type SecretValidation } from "../../stores/SecretsStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  useProviderKeyEntry,
  type KeyEntryOutcome
} from "../../hooks/useProviderKeyEntry";
import type { OnboardingProvider, OnboardingSignIn } from "./providerOnboardingCatalog";
import ProviderIconFrame from "./ProviderIconFrame";

type StoredCredentialStatus = "configured" | "verified" | "unavailable" | "rejected";

const statusColor: Record<StoredCredentialStatus, "secondary" | "success" | "warning" | "error"> = {
  configured: "secondary",
  verified: "success",
  unavailable: "warning",
  rejected: "error"
};

const statusTranslationKey: Record<StoredCredentialStatus, string> = {
  configured: "configured",
  verified: "verified",
  unavailable: "unavailable",
  rejected: "rejected"
};

const statusFromValidation = (
  result: SecretValidation
): StoredCredentialStatus => {
  switch (result.status) {
    case "valid":
      return "verified";
    case "invalid":
      return "rejected";
    case "unverifiable":
      return "unavailable";
  }
};

interface ProviderOnboardingCardProps {
  provider: OnboardingProvider;
  /** Already has a stored API key for this provider. */
  configured: boolean;
  /** Start expanded (e.g. the provider a per-node warning pointed at). */
  defaultExpanded?: boolean;
  /**
   * Opens the provider's Settings card, for credentials the inline key field
   * cannot hold (`provider.setupInSettings`).
   */
  onOpenSettings?: () => void;
  /**
   * A subscription sign-in offered next to the API key, such as ChatGPT on
   * the OpenAI row. Omitted when the current step needs something the
   * subscription cannot make.
   */
  signIn?: OnboardingSignIn;
}

/**
 * One provider in the onboarding dialog. OAuth providers get a one-click
 * "Sign in" button; every provider can also expand an inline API-key field so
 * the user connects without leaving the flow. Reuses the same OAuth hook and
 * secrets store as the full Settings page.
 */
const ProviderOnboardingCard: React.FC<ProviderOnboardingCardProps> = ({
  provider,
  configured,
  defaultExpanded = false,
  onOpenSettings,
  signIn
}) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const keyFieldId = useId();
  const oauthProvider = provider.oauth ?? signIn?.oauth ?? null;
  const oauth = useOAuthConnection(oauthProvider);
  const validateSecret = useSecretsStore((s) => s.validateSecret);
  const addNotification = useNotificationStore((s) => s.addNotification);
  const tagline = i18n.exists(`onboardingProviders.${provider.id}.tagline`)
    ? t(`onboardingProviders.${provider.id}.tagline`)
    : provider.tagline;
  const costHint = i18n.exists(`onboardingProviders.${provider.id}.costHint`)
    ? t(`onboardingProviders.${provider.id}.costHint`)
    : provider.costHint;

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [rechecking, setRechecking] = useState(false);
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [storedCredentialStatus, setStoredCredentialStatus] =
    useState<StoredCredentialStatus | null>(() =>
      configured ? "configured" : null
    );

  // `CLAUDE_SUBSCRIPTION` is a display id for OAuth and is never a stored key.
  const hasStoredKey =
    !provider.oauthOnly && (configured || storedCredentialStatus !== null);
  const isConnected = hasStoredKey || oauth.isConnected;

  // Once the OAuth popup completes, collapse the inline key field — the card
  // flips to its connected state on its own.
  useEffect(() => {
    if (!provider.oauthOnly && configured && storedCredentialStatus === null) {
      setStoredCredentialStatus("configured");
    }
    if (isConnected) {
      setExpanded(false);
    }
  }, [configured, isConnected, provider.oauthOnly, storedCredentialStatus]);

  /**
   * The key is stored. A key the provider rejects is not saved unless the
   * person insists. One nothing could check is, and the toast says so.
   */
  const handleSaved = useCallback(
    ({ status, validation }: KeyEntryOutcome) => {
      const accountNote = validation ? accountWarning(validation) : null;
      const detail =
        status === "rejected"
          ? t("i18n-next33.provider.rejectedKey")
          : validation?.status === "unverifiable"
            ? t("i18n-next33.provider.keyUnverified")
            : validation?.region
              ? t("i18n-next33.provider.regionSwitched", { provider: provider.name })
              : null;
      setStatusDetail(accountNote ?? detail);
      setStoredCredentialStatus(status);
      setReplacing(false);
      setExpanded(false);
      addNotification({
        type: status === "verified" && !accountNote ? "success" : "warning",
        content: accountNote
          ? accountNote
          : status === "verified"
            ? detail ?? t("i18n-next33.provider.connected", { provider: provider.name })
            : t("i18n-next33.provider.keySaved", { provider: provider.name, status: t(`i18n-next33.provider.status.${statusTranslationKey[status]}`) }),
        alert: true
      });
    },
    [provider, addNotification, t]
  );
  // Probing before storing catches a typo or a revoked key here instead of
  // halfway through the person's first run.
  const entry = useProviderKeyEntry(provider.secretKey, handleSaved, "provider_setup");
  const { reset: resetEntry } = entry;

  // `validateSecret` never rejects: a failed probe is a result.
  const handleRecheck = useCallback(async () => {
    if (rechecking || !hasStoredKey) {
      return;
    }
    setRechecking(true);
    try {
      const result = await validateSecret(provider.secretKey);
      setStoredCredentialStatus(statusFromValidation(result));
      setStatusDetail(
        result.status === "invalid"
          ? t("i18n-next33.provider.storedKeyRejected")
          : result.status === "unverifiable"
            ? t("i18n-next33.provider.storedKeyUnverified")
            : accountWarning(result)
      );
    } finally {
      setRechecking(false);
    }
  }, [hasStoredKey, provider.secretKey, rechecking, validateSecret, t]);

  const handleReplace = useCallback(() => {
    setReplacing(true);
    setExpanded(true);
    resetEntry();
    setStatusDetail(null);
  }, [resetEntry]);

  // An opened key field must be in view: at 1280 × 720 people typed a key
  // with no field on screen (study-15-R2, study-17-I1).
  const keyFieldRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (expanded) {
      keyFieldRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [expanded]);

  const storedStatus = storedCredentialStatus ?? "configured";

  return (
    <Card
      component="article"
      aria-label={provider.name}
      padding={SPACING.xl}
      sx={{
        display: "flex",
        flexDirection: "column",
        // Rows of one framed list: the list owns the frame and corners.
        borderRadius: 0,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": { borderBottom: 0 }
      }}
    >
      <FlexColumn gap={SPACING.sm}>
        <FlexRow align="center" gap={SPACING.lg} wrap>
          <ProviderIconFrame name={provider.name} icon={provider.icon} mono={provider.mono} />

          {/* Info */}
          <FlexColumn sx={{ flex: "1 1 180px", minWidth: 0 }} gap={SPACING.micro}>
            <FlexRow align="center" gap={SPACING.xs}>
              <Text>
                {provider.name}
              </Text>
            </FlexRow>
            <Caption size="small" sx={{ lineHeight: 1.5 }}>
              {tagline}
            </Caption>
          </FlexColumn>

          {/* Actions */}
          <FlexRow align="center" gap={SPACING.md} wrap sx={{ marginLeft: "auto" }}>
            {provider.setupInSettings ? (
              configured ? (
                <FlexRow align="center" gap={SPACING.micro}>
                  <CheckCircleRoundedIcon
                    sx={{ fontSize: "1.2em", color: theme.vars.palette.success.main }}
                  />
                  <Caption size="small">{t("i18n-next33.provider.connectedLabel")}</Caption>
                </FlexRow>
              ) : (
                <EditorButton
                  density="compact"
                  variant="outlined"
                  color="inherit"
                  size="small"
                  startIcon={<SettingsOutlinedIcon />}
                  onClick={onOpenSettings}
                >
                  {t("batch2_7.providerOnboarding.setUpInSettings")}
                </EditorButton>
              )
            ) : hasStoredKey ? (
              <FlexRow align="center" gap={SPACING.xs} wrap>
                {/* A check mark on a rejected key read as "connected" (study 22). */}
                {storedStatus === "rejected" ? (
                  <ErrorOutlineRoundedIcon
                    sx={{
                      fontSize: "1.2em",
                      color: theme.vars.palette.error.main
                    }}
                  />
                ) : (
                  <CheckCircleRoundedIcon
                    sx={{
                      fontSize: "1.2em",
                      color:
                        theme.vars.palette[statusColor[storedStatus]].main
                    }}
                  />
                )}
                <Caption size="small">
                  {t(`i18n-next33.provider.status.${statusTranslationKey[storedStatus]}`)}
                </Caption>
                <EditorButton
                  density="compact"
                  variant="text"
                  color="inherit"
                  size="small"
                  onClick={handleRecheck}
                  loading={rechecking}
                >
                  {rechecking ? t("i18n-next33.provider.checking") : t("i18n-next33.provider.recheck")}
                </EditorButton>
                <EditorButton
                  density="compact"
                  variant="outlined"
                  color="inherit"
                  size="small"
                  onClick={handleReplace}
                >
                  {t("i18n-next33.provider.replaceKey")}
                </EditorButton>
              </FlexRow>
            ) : oauth.isConnected ? (
              <FlexRow align="center" gap={SPACING.micro}>
                <CheckCircleRoundedIcon
                  sx={{
                    fontSize: "1.2em",
                    color: theme.vars.palette.success.main
                  }}
                />
                <Caption size="small">{t("i18n-next33.provider.connectedLabel")}</Caption>
              </FlexRow>
            ) : (
              <>
                {oauthProvider && (
                  <EditorButton
                    density="compact"
                    variant="contained"
                    size="small"
                    startIcon={
                      oauth.isConnecting ? undefined : (
                        <LoginIcon />
                      )
                    }
                    onClick={oauth.connect}
                    loading={oauth.isConnecting}
                  >
                    {oauth.isConnecting
                      ? t("i18n-next33.provider.waiting")
                      : signIn
                        ? t("batch2_7.providerOnboarding.signInWith", { account: signIn.account })
                        : t("i18n-next33.provider.signIn")}
                  </EditorButton>
                )}
                {oauthProvider && oauth.isConnecting && (
                  <EditorButton
                    density="compact"
                    variant="text"
                    color="inherit"
                    size="small"
                    onClick={oauth.cancelManual}
                  >
                    {t("common.cancel")}
                  </EditorButton>
                )}
                {!provider.oauthOnly && (
                  <EditorButton
                    density="compact"
                    variant="outlined"
                    color="inherit"
                    size="small"
                    startIcon={
                      oauthProvider ? undefined : (
                        <KeyRoundedIcon />
                      )
                    }
                    endIcon={
                      <ExpandMoreRoundedIcon
                        sx={{
                          transition: MOTION.transform,
                          ...reducedMotion({ transition: MOTION.none }),
                          transform: expanded ? "rotate(180deg)" : "none"
                        }}
                      />
                    }
                    aria-expanded={expanded}
                    aria-controls={expanded ? keyFieldId : undefined}
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {oauthProvider ? t("i18n-next33.provider.useApiKey") : t("i18n-next33.provider.addApiKey")}
                  </EditorButton>
                )}
              </>
            )}
          </FlexRow>
        </FlexRow>

        {/* Inline API-key entry */}
        {expanded && (!isConnected || replacing) && !provider.oauthOnly && !provider.setupInSettings && (
          <FlexColumn ref={keyFieldRef} id={keyFieldId} gap={SPACING.lg} className="nodrag nowheel" sx={{ pt: SPACING.lg }}>
            <FormField
              label={t("i18n-next33.provider.apiKeyLabel", { provider: provider.name })}
            >
              <FlexRow gap={SPACING.md} align="center">
                <TextInput
                  size="small"
                  type="password"
                  placeholder={t("i18n-next33.provider.apiKeyPlaceholder", { provider: provider.name })}
                  value={entry.value}
                  onChange={(e) => entry.setValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      void entry.save();
                    }
                  }}
                  fullWidth
                  autoFocus
                  error={entry.rejected}
                />
                <EditorButton
                  variant="contained"
                  density="compact"
                  size="small"
                  onClick={() => void entry.save()}
                  disabled={!entry.value.trim()}
                  loading={entry.saving}
                  sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                >
                  {replacing
                    ? t("i18n-next33.provider.replace")
                    : t("i18n-next33.provider.connect")}
                </EditorButton>
              </FlexRow>
              {entry.rejected && (
                <FieldError alert sx={{ mt: SPACING.xs }}>
                  {t("i18n-next33.provider.keyRejected")}
                </FieldError>
              )}
            </FormField>
            <FlexRow
              justify="space-between"
              align="center"
              gap={SPACING.xs}
              wrap
            >
              <EditorButton
                density="compact"
                variant="text"
                color="inherit"
                size="small"
                endIcon={<OpenInNewIcon />}
                onClick={() =>
                  window.open(provider.keyUrl, "_blank", "noopener,noreferrer")
                }
              >
                {t("i18n-next33.provider.getKey", { provider: provider.name })}
              </EditorButton>
              {costHint && (
                <Caption size="smaller">{costHint}</Caption>
              )}
            </FlexRow>
            {entry.rejected && (
              <FlexRow align="center" gap={SPACING.xs} wrap>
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
              </FlexRow>
            )}
            {entry.saveFailed && (
              <AlertBanner severity="error" compact>
                {t("i18n-next33.provider.saveError")}
              </AlertBanner>
            )}
            {statusDetail && !entry.rejected && (
              <Caption
                role="status"
                size="small"
                color={storedStatus === "rejected" ? "error" : undefined}
              >
                {statusDetail}
              </Caption>
            )}
          </FlexColumn>
        )}
        {hasStoredKey && statusDetail && !expanded && (
          <Caption
            role="status"
            size="small"
            color={statusColor[storedStatus]}
            sx={{ maxWidth: 560 }}
          >
            {statusDetail}
          </Caption>
        )}
      </FlexColumn>
      {oauth.error && !oauth.isConnecting && !oauth.isConnected && (
        <AlertBanner severity="error" compact sx={{ mt: SPACING.md }}>
          {oauth.error}
        </AlertBanner>
      )}
      <OAuthCallbackAddress url={oauth.callbackUrl} />
      <OAuthManualCompletionDialog
        prompt={oauth.manualPrompt}
        label={oauth.label}
        isSubmitting={oauth.isSubmittingManual}
        onSubmit={oauth.submitManualCode}
        onCancel={oauth.cancelManual}
      />
    </Card>
  );
};

export default memo(ProviderOnboardingCard);
