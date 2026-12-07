/** @jsxImportSource @emotion/react */
import { Fragment, memo, useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import DeleteIcon from "@mui/icons-material/DeleteOutline";
import LoginIcon from "@mui/icons-material/Login";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import ShieldIcon from "@mui/icons-material/Shield";

import useSecretsStore from "../../stores/SecretsStore";
import { accountWarning, type SecretValidation } from "../../stores/SecretsStore";
import { noteProviderKeySaved } from "../../lib/funnelAnalytics";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useOAuthConnection } from "../../hooks/useOAuthConnection";
import { OAuthCallbackAddress } from "../oauth/OAuthCallbackAddress";
import { OAuthManualCompletionDialog } from "../oauth/OAuthManualCompletionDialog";
import { useProviders } from "../../hooks/useProviders";
import type { SecretResponse } from "../../stores/ApiTypes";
import {
  FlexColumn,
  FlexRow,
  Text,
  Caption,
  EditorButton,
  Dialog,
  TextInput,
  Card,
  Box,
  EmptyState,
  CollapsibleSection,
  SectionHeader,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import { ToolbarIconButton } from "../ui_primitives";
import { ConfirmDialog } from "../ui_primitives";
import AntigravityCard from "./AntigravityCard";
import CopilotCard from "./CopilotCard";
import GoogleWorkspaceCard from "./GoogleWorkspaceCard";
import LocalComfyConnect from "../comfy/LocalComfyConnect";
import DefaultModelsMenu from "./DefaultModelsMenu";
import RemoteSettingsMenu from "./RemoteSettingsMenu";
import { openPageTab } from "../workspace/openPageTab";
import { isCloudProfile } from "../../lib/runtimeConfig";
import { formatProviderMakes } from "./providerMakes";
import {
  DEFAULT_MODELS_KEYWORDS,
  LOCAL_MODELS_KEYWORDS,
  matchesAnyKeywords
} from "./settingsSearch";
import { CustomProvidersSection } from "./CustomProvidersSection";
import { OnePasswordPicker, type OnePasswordPick } from "./OnePasswordPicker";
import { useOnePasswordStatus } from "../../serverState/useOnePassword";
import { useProviderCredit } from "../../serverState/useProviderCredits";
import { formatCreditAmount } from "../../utils/formatProviderCredit";

import {
  PROVIDER_META,
  getProviderMeta,
  isProviderAvailable,
  providerMatchesSearch,
  type ProviderMeta
} from "./providerCatalog";


// For multi-field credentials, find the parent provider (the one with fields array)
const getParentProviderMeta = (key: string): ProviderMeta | undefined => {
  const meta = getProviderMeta(key);
  if (!meta) return undefined;

  for (const provider of PROVIDER_META) {
    if (provider.fields?.some((f) => f.key === key)) {
      return provider;
    }
  }

  return meta;
};

const areAllFieldsConfigured = (
  meta: ProviderMeta,
  configuredKeys: Set<string>
): boolean => {
  if (!meta.fields) {
    return configuredKeys.has(meta.key);
  }
  return requiredFields(meta).every((field) => configuredKeys.has(field.key));
};

/** The fields a multi-field card cannot be saved without. */
const requiredFields = (meta: ProviderMeta) =>
  (meta.fields ?? []).filter((field) => !field.optional);

/* ------------------------------------------------------------------ */
//  Provider card
/* ------------------------------------------------------------------ */

interface ProviderCardProps {
  secret: SecretResponse;
  meta: ProviderMeta;
  onConnect: (secret: SecretResponse) => void;
  onManage: (secret: SecretResponse) => void;
  onDelete: (secret: SecretResponse) => void;
}

export const ProviderCard = (props: ProviderCardProps) =>
  props.meta.providerId === "antigravity" ? (
    <AntigravityCard />
  ) : props.meta.providerId === "copilot" ? (
    <CopilotCard />
  ) : (
    <ApiKeyProviderCard {...props} />
  );

const ApiKeyProviderCard = memo(function ApiKeyProviderCard({
  secret,
  meta,
  onConnect,
  onManage,
  onDelete
}: ProviderCardProps) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const oauth = useOAuthConnection(meta.oauth ?? null);
  const validateSecret = useSecretsStore((s) => s.validateSecret);
  const { credit, refresh: refreshCredit } = useProviderCredit(
    secret.is_configured ? meta.providerId : undefined
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<SecretValidation | null>(null);
  // A card has two ways to be connected and they are independent: a stored
  // API key, and an OAuth sign-in. Only the key can be tested, managed or
  // deleted, so the two stay separate rather than collapsing into one flag.
  const hasKey = secret.is_configured;
  const isConnected = meta.oauthOnly
    ? oauth.isConnected
    : hasKey || oauth.isConnected;

  // The registry providers this card currently holds a credential for. The
  // sign-in can credential a different provider than the key does — signing in
  // to OpenAI stores a Codex token, and `codex` is what serves the models — so
  // asking about `providerId` alone reports an OAuth-connected card as
  // unconfigured.
  const credentialedProviderIds = useMemo(() => {
    const ids = new Set<string>();
    if (hasKey && meta.providerId) ids.add(meta.providerId);
    if (oauth.isConnected) {
      const viaOAuth = meta.oauthProviderId ?? meta.providerId;
      if (viaOAuth) ids.add(viaOAuth);
    }
    return ids;
  }, [hasKey, oauth.isConnected, meta.providerId, meta.oauthProviderId]);

  // A credential says nothing about whether the server offers the provider.
  // A cloud profile prunes the local and OAuth-backed providers, and a build
  // can ship without one, so a card can read "Connected" while the model menu
  // stays empty. `models.providers` is what the model menu itself reads.
  const { providers, isLoading, isFetching } = useProviders();
  // A key saved a moment ago refetches the list. Until it lands, the old list
  // lacks the provider, which is not the same as the server not offering it.
  const providersLoading = isLoading || isFetching;
  const isUnavailable = useMemo(() => {
    if (credentialedProviderIds.size === 0) return false;
    // Unknown is not absent: while the query is in flight, say nothing.
    if (providersLoading || providers.length === 0) return false;
    return !providers.some((p) => credentialedProviderIds.has(p.provider));
  }, [credentialedProviderIds, providers, providersLoading]);

  const makesLabel = formatProviderMakes(meta.makes, t, i18n.language);
  const statusTone = isUnavailable ? "warning" : "secondary";
  const statusLabel = isUnavailable
    ? t("i18n-cont-settings-01.apiKeys.unavailable")
    : isConnected
    ? t("i18n-cont-settings-01.apiKeys.connected")
    : t("i18n-cont-settings-01.apiKeys.notConnected");

  const handleConnect = useCallback(() => {
    onConnect(secret);
  }, [onConnect, secret]);

  const handleManage = useCallback(() => {
    onManage(secret);
  }, [onManage, secret]);

  const handleDelete = useCallback(() => {
    onDelete(secret);
  }, [onDelete, secret]);

  // Spends one small request against the provider to answer the question the
  // card can't: is the key that's stored still good?
  const handleTest = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    const [result] = await Promise.all([
      validateSecret(meta.key),
      // A test after a top-up is how a card leaves the out-of-credit state.
      refreshCredit().catch(() => undefined)
    ]);
    setTestResult(result);
    setTesting(false);
  }, [validateSecret, refreshCredit, meta.key]);

  const creditText = useMemo(() => {
    if (!credit) return null;
    if (credit.state === "exhausted") {
      return t(
        credit.source === "call_failure"
          ? "i18n-cont-settings-01.apiKeys.creditRefused"
          : "i18n-cont-settings-01.apiKeys.creditExhausted",
        { provider: meta.name }
      );
    }
    if (credit.remaining === undefined) return null;
    const amount = formatCreditAmount(credit.remaining, credit, i18n.language);
    return credit.limit === undefined
      ? t("i18n-cont-settings-01.apiKeys.creditLeft", { amount })
      : t("i18n-cont-settings-01.apiKeys.creditLeftOf", {
          amount,
          limit: formatCreditAmount(credit.limit, credit, i18n.language)
        });
  }, [credit, meta.name, t, i18n.language]);

  return (
    <FlexColumn
      component="article"
      aria-label={meta.name}
      gap={SPACING.lg}
      sx={{
        padding: SPACING.xl,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": { borderBottom: 0 }
      }}
    >
      <FlexRow align="flex-start" gap={SPACING.lg} sx={{ minWidth: 0 }}>
        <FlexRow
          align="center"
          justify="center"
          sx={{
            width: PROVIDER_ICON_CHIP_PX,
            height: PROVIDER_ICON_CHIP_PX,
            minWidth: PROVIDER_ICON_CHIP_PX,
            borderRadius: BORDER_RADIUS.lg,
            backgroundColor: theme.vars.palette.background.default,
            overflow: "hidden"
          }}
        >
          {meta.icon ? (
            <Box
              component="img"
              src={meta.icon}
              alt=""
              sx={{
                width: PROVIDER_ICON_GLYPH_PX,
                height: PROVIDER_ICON_GLYPH_PX,
                objectFit: "contain",
                ...(meta.mono &&
                  theme.applyStyles("dark", {
                    filter: "invert(1)"
                  }))
              }}
            />
          ) : (
            <Text size="big" weight={600}>
              {meta.name.charAt(0)}
            </Text>
          )}
        </FlexRow>

        <FlexColumn
          sx={{
            flex: 1,
            minWidth: 0,
            gap: getSpacingPx(SPACING.micro),
            justifyContent: "center"
          }}
        >
          <Text>{meta.name}</Text>
          {/* What it makes, in the same words on every row (review F6). A
              service that makes nothing keeps its description. */}
          <Caption size="small" sx={{ lineHeight: 1.5 }}>
            {makesLabel ?? meta.description}
          </Caption>
          {(meta.noteKey || meta.note) && (
            <Caption
              size="smaller"
              sx={{
                lineHeight: 1.4
              }}
            >
              {meta.noteKey ? t(meta.noteKey) : meta.note}
            </Caption>
          )}
        </FlexColumn>
      </FlexRow>

      <FlexRow
        align="flex-start"
        gap={SPACING.lg}
        wrap
        sx={{ justifyContent: "space-between" }}
      >
        <FlexColumn gap={SPACING.xs} sx={{ minWidth: 0, flex: `1 1 ${getSpacingPx(40)}` }}>
          <FlexRow
            align="center"
            gap={SPACING.md}
            wrap
            sx={{
              minHeight: getSpacingPx(7)
            }}
          >
            <span
              style={{
                width: STATUS_DOT_PX,
                height: STATUS_DOT_PX,
                borderRadius: BORDER_RADIUS.circle,
                backgroundColor:
                  isConnected || isUnavailable
                    ? theme.vars.palette[isUnavailable ? "warning" : "success"]
                        .main
                    : theme.vars.palette.text.secondary,
                display: "inline-block"
              }}
            />
            <Caption
              size="smaller"
              color={statusTone}
              sx={{
                lineHeight: 1.6,
                whiteSpace: "nowrap"
              }}
            >
              {statusLabel}
            </Caption>
            {hasKey && !isUnavailable && secret.updated_at && (
              <Caption size="smaller" sx={{ whiteSpace: "nowrap" }}>
                {t("i18n-cont-settings-01.apiKeys.updated", { date: new Intl.DateTimeFormat(i18n.language).format(new Date(secret.updated_at)) })}
              </Caption>
            )}
          </FlexRow>
          {oauth.isConnected && !meta.oauthOnly && (
            <FlexRow
              align="center"
              gap={SPACING.xs}
              sx={{
                minWidth: 0
              }}
            >
              <Caption
                size="smaller"
                color="secondary"
                sx={{
                  lineHeight: 1.6,
                  whiteSpace: "nowrap"
                }}
              >
                {t("i18n-cont-settings-01.apiKeys.connectedViaOAuth")}
              </Caption>
            </FlexRow>
          )}
          {isUnavailable && (
            <Caption
              size="smaller"
              color="warning"
              sx={{
                lineHeight: 1.5,
                maxWidth: 280,
                overflowWrap: "anywhere"
              }}
            >
              {t(hasKey ? "i18n-cont-settings-01.apiKeys.keyStoredUnavailable" : "i18n-cont-settings-01.apiKeys.signedInUnavailable", { provider: meta.name })}
            </Caption>
          )}
          {hasKey && creditText && (
            <Caption
              size="smaller"
              color={
                credit?.state === "exhausted"
                  ? "error"
                  : credit?.state === "low"
                    ? "warning"
                    : "secondary"
              }
              sx={{
                lineHeight: 1.5,
                maxWidth: 280,
                overflowWrap: "anywhere"
              }}
            >
              {creditText}
            </Caption>
          )}
          {testResult && (
            <Caption
              size="smaller"
              color={
                accountWarning(testResult)
                  ? "warning"
                  : testResult.status === "valid"
                  ? "success"
                  : testResult.status === "invalid"
                    ? "error"
                    : undefined
              }
              sx={{
                lineHeight: 1.5,
                maxWidth: 280,
                overflowWrap: "anywhere"
              }}
            >
              {testResult.message}
            </Caption>
          )}
        </FlexColumn>

        <FlexRow
          align="center"
          gap={SPACING.md}
          wrap
          sx={{ justifyContent: "flex-end" }}
        >
          {meta.oauth &&
            (oauth.isConnected ? (
              oauth.canDisconnect && (
                <EditorButton
                  density="compact"
                  variant="text"
                  size="small"
                  startIcon={<LinkOffIcon />}
                  onClick={oauth.disconnect}
                >
                  {t("i18n-cont-settings-01.apiKeys.disconnect")}
                </EditorButton>
              )
            ) : (
              <EditorButton
                density="compact"
                variant="outlined"
                size="small"
                startIcon={<LoginIcon />}
                onClick={oauth.connect}
                loading={oauth.isConnecting}
              >
                {oauth.isConnecting
                  ? t("i18n-cont-settings-01.apiKeys.connecting")
                  : t("i18n-cont-settings-01.apiKeys.signInWith", { provider: meta.name })}
              </EditorButton>
            ))}

          {meta.oauth && oauth.isConnecting && (
            <EditorButton
              density="compact"
              variant="text"
              size="small"
              onClick={oauth.cancelManual}
            >
              {t("common.cancel")}
            </EditorButton>
          )}

          {meta.oauthOnly ? null : hasKey ? (
            <>
              <EditorButton
                density="compact"
                variant="text"
                size="small"
                onClick={handleTest}
                loading={testing}
              >
                {testing ? t("i18n-cont-settings-01.apiKeys.testing") : t("i18n-cont-settings-01.apiKeys.test")}
              </EditorButton>
              <EditorButton
                density="compact"
                variant="outlined"
                size="small"
                onClick={handleManage}
              >
                {t("i18n-cont-settings-01.apiKeys.manage")}
              </EditorButton>
              <ToolbarIconButton
                tooltip={t("i18n-cont-settings-01.apiKeys.deleteKey")}
                icon={<DeleteIcon fontSize="small" />}
                size="small"
                color="error"
                onClick={handleDelete}
                aria-label={t("i18n-cont-settings-01.apiKeys.deleteProviderKey", { provider: meta.name })}
              />
            </>
          ) : (
            <EditorButton
              density="compact"
              variant="outlined"
              size="small"
              onClick={handleConnect}
            >
              {t("i18n-cont-settings-01.apiKeys.connect")}
            </EditorButton>
          )}
        </FlexRow>
      </FlexRow>
      <OAuthCallbackAddress url={oauth.callbackUrl} />
      <OAuthManualCompletionDialog
        prompt={oauth.manualPrompt}
        label={oauth.label}
        isSubmitting={oauth.isSubmittingManual}
        onSubmit={oauth.submitManualCode}
        onCancel={oauth.cancelManual}
      />
    </FlexColumn>
  );
});

const ProviderHero = memo(function ProviderHero() {
  const { t } = useTranslation();
  return (
    <FlexColumn gap={SPACING.md}>
      <Text component="h2" size="big">
        {t("i18n-cont-settings-01.apiKeys.modelsAndProviders")}
      </Text>
      <Text color="secondary" sx={{ maxWidth: "65ch" }}>
        {t("i18n-cont-settings-01.apiKeys.heroDescription")}
      </Text>
    </FlexColumn>
  );
});

/* ------------------------------------------------------------------ */
//  Section title with count
/* ------------------------------------------------------------------ */

const SectionTitle = memo(function SectionTitle({
  title,
  count
}: {
  title: string;
  count?: number;
}) {
  return (
    <SectionHeader
      title={title}
      titleComponent="h3"
      size="large"
      count={count}
      sx={{ justifyContent: "flex-start", py: SPACING.none, mb: SPACING.lg }}
    />
  );
});

/* ------------------------------------------------------------------ */
//  Constants
/* ------------------------------------------------------------------ */

const PROVIDER_ICON_CHIP_PX = 40;
const PROVIDER_ICON_GLYPH_PX = 24;
const STATUS_DOT_PX = 6;

// Web search keys live under Integrations > Search provider, so this tab
// lists only what makes something. GPU rental (compute) folds into the
// collapsed "Services and advanced" group.
const SECTION_ORDER = ["popular", "language", "media", "gateways", "advanced"] as const;
type ListedSection = (typeof SECTION_ORDER)[number];
const listedSection = (section: ProviderMeta["section"]): ListedSection | null =>
  section === "search" ? null : section === "compute" ? "advanced" : section;
/** Search words that find the ComfyUI-on-this-computer card. */
const LOCAL_COMFY_KEYWORDS = "comfyui comfy local server checkpoints";
const SECTION_TITLE_KEYS = {
  popular: "popular",
  language: "languageModels",
  media: "mediaGeneration",
  gateways: "gatewaysAndHubs",
  advanced: "servicesAndAdvanced"
} as const;

/* ------------------------------------------------------------------ */
//  Local models and defaults (review F1)
/* ------------------------------------------------------------------ */

/** "ComfyUI on this computer" as one row of the media list. */
const LocalComfyRow = memo(function LocalComfyRow() {
  const theme = useTheme();
  return (
    <Box
      sx={{
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": { borderBottom: 0 }
      }}
    >
      <LocalComfyConnect />
    </Box>
  );
});

/**
 * Models that run on this computer: the local model manager and the
 * addresses of local model servers, which used to sit under More and under
 * Integrations.
 */
const OnThisComputerSection = memo(function OnThisComputerSection({
  search
}: {
  search: string;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  // The cloud has no model caches to fill (see LOCAL_ONLY_PAGES in PageSurface).
  const showLocalModels =
    !isCloudProfile() && matchesAnyKeywords([LOCAL_MODELS_KEYWORDS], search);
  const handleOpen = useCallback(() => openPageTab("models"), []);
  return (
    <FlexColumn gap={SPACING.lg} id="on-this-computer">
      {showLocalModels && (
        <div>
          <SectionTitle
            title={t("i18n-cont-settings-01.apiKeys.sections.onThisComputer")}
          />
          <FlexRow
            align="center"
            gap={SPACING.lg}
            wrap
            sx={{
              padding: SPACING.xl,
              border: `1px solid ${theme.vars.palette.divider}`,
              borderRadius: BORDER_RADIUS.lg,
              backgroundColor: theme.vars.palette.background.paper
            }}
          >
            <FlexColumn sx={{ flex: 1, minWidth: 0 }} gap={SPACING.micro}>
              <Text>{t("i18n-cont-settings-01.apiKeys.localModels.title")}</Text>
              <Caption size="small" sx={{ lineHeight: 1.5 }}>
                {t("i18n-cont-settings-01.apiKeys.localModels.description")}
              </Caption>
            </FlexColumn>
            <EditorButton
              density="compact"
              variant="outlined"
              size="small"
              onClick={handleOpen}
            >
              {t("i18n-cont-settings-01.apiKeys.localModels.open")}
            </EditorButton>
          </FlexRow>
        </div>
      )}
      <RemoteSettingsMenu search={search} only={["local-model-servers"]} />
    </FlexColumn>
  );
});

/** The saved default for each model kind, folded until asked for. */
const DefaultModelsSection = memo(function DefaultModelsSection({
  search
}: {
  search: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!matchesAnyKeywords([DEFAULT_MODELS_KEYWORDS], search)) {
    return null;
  }
  return (
    <CollapsibleSection
      title={
        <SectionTitle
          title={t("screens4_3.defaultModels.heading")}
        />
      }
      open={open || search.length > 0}
      onToggle={setOpen}
    >
      <DefaultModelsMenu showHeading={false} />
    </CollapsibleSection>
  );
});

/* ------------------------------------------------------------------ */
//  Main content
/* ------------------------------------------------------------------ */

interface APIKeysTabContentProps {
  searchTerm?: string;
}

export const APIKeysTabContent = memo(function APIKeysTabContent({
  searchTerm = ""
}: APIKeysTabContentProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const secrets = useSecretsStore((state) => state.secrets);
  const safeSecrets = useMemo(() => secrets ?? [], [secrets]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<SecretResponse | null>(null);
  const [formValue, setFormValue] = useState("");
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [rejectedKeyValue, setRejectedKeyValue] = useState<string | null>(null);
  const [savingSecret, setSavingSecret] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [secretToDelete, setSecretToDelete] = useState<SecretResponse | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [onePasswordOpen, setOnePasswordOpen] = useState(false);
  const [onePasswordLabel, setOnePasswordLabel] = useState<string | null>(null);
  const onePasswordStatus = useOnePasswordStatus(dialogOpen);

  const handleOnePasswordPick = useCallback((pick: OnePasswordPick) => {
    setFormValue(pick.reference);
    setOnePasswordLabel(pick.label);
    setFormError(null);
    setRejectedKeyValue(null);
  }, []);

  const addNotification = useNotificationStore((state) => state.addNotification);
  const updateSecret = useSecretsStore((state) => state.updateSecret);
  const validateSecret = useSecretsStore((state) => state.validateSecret);
  const deleteSecret = useSecretsStore((state) => state.deleteSecret);

  const lowerSearch = searchTerm.toLowerCase().trim();

  const configuredKeys = useMemo(
    // The server also returns unconfigured placeholders for every known key.
    () => new Set(safeSecrets.filter((s) => s.is_configured).map((s) => s.key)),
    [safeSecrets]
  );

  // Match providers that should be displayed (excluding child fields of multi-field providers)
  const matchedProviders = useMemo(() => {
    const results: { secret: SecretResponse; meta: ProviderMeta }[] = [];
    const processed = new Set<string>();

    for (const secret of safeSecrets) {
      // For multi-field providers, only process the parent
      const meta = getParentProviderMeta(secret.key);
      if (
        !meta ||
        processed.has(meta.key) ||
        !isProviderAvailable(meta) ||
        listedSection(meta.section) === null
      ) {
        continue;
      }

      // If it's a multi-field provider, create a synthetic secret that represents all fields
      if (meta.fields) {
        const isConfigured = areAllFieldsConfigured(meta, configuredKeys);
        if (providerMatchesSearch(meta, lowerSearch)) {
          results.push({
            secret: {
              key: meta.key,
              is_configured: isConfigured,
              description: meta.description,
              user_id: null,
              created_at: null,
              updated_at: null
            } as SecretResponse,
            meta
          });
          processed.add(meta.key);
        }
      } else {
        // Single-field provider
        if (providerMatchesSearch(meta, lowerSearch)) {
          results.push({ secret, meta });
          processed.add(meta.key);
        }
      }
    }

    return results;
  }, [safeSecrets, lowerSearch, configuredKeys]);

  // Connected providers float to their own section at the top.
  const connected = useMemo(
    () => matchedProviders.filter((p) => p.secret.is_configured),
    [matchedProviders]
  );

  // Unconfigured providers from our meta list that aren't in secrets. The
  // server's placeholder rows are already in `matchedProviders`, so skip those
  // or each one is listed twice.
  const unconfiguredMeta = useMemo(() => {
    const listed = new Set(matchedProviders.map((p) => p.meta.key));
    return PROVIDER_META.filter(
      (p) =>
        isProviderAvailable(p) &&
        listedSection(p.section) !== null &&
        !listed.has(p.key) &&
        !areAllFieldsConfigured(p, configuredKeys) &&
        providerMatchesSearch(p, lowerSearch)
    );
  }, [configuredKeys, lowerSearch, matchedProviders]);

  const unconfiguredBySection = useMemo(() => {
    const groups: Record<ListedSection, ProviderMeta[]> = {
      popular: [],
      language: [],
      media: [],
      gateways: [],
      advanced: []
    };
    for (const meta of unconfiguredMeta) {
      const section = listedSection(meta.section);
      if (section) groups[section].push(meta);
    }
    return groups;
  }, [unconfiguredMeta]);

  const configuredBySection = useMemo(() => {
    const groups: Record<ListedSection, Array<{ secret: SecretResponse; meta: ProviderMeta }>> = {
      popular: [],
      language: [],
      media: [],
      gateways: [],
      advanced: []
    };
    for (const item of matchedProviders.filter((p) => !p.secret.is_configured)) {
      const section = listedSection(item.meta.section);
      if (section) groups[section].push(item);
    }
    return groups;
  }, [matchedProviders]);

  const handleConnect = useCallback((secret: SecretResponse) => {
    const meta = getParentProviderMeta(secret.key);
    setEditingSecret(secret);
    setFormValue("");
    setOnePasswordLabel(null);
    setFormError(null);
    setRejectedKeyValue(null);
    if (meta?.fields) {
      setFormValues({});
    }
    setDialogOpen(true);
  }, []);

  const handleManage = useCallback((secret: SecretResponse) => {
    const meta = getParentProviderMeta(secret.key);
    setEditingSecret(secret);
    setFormValue("");
    setOnePasswordLabel(null);
    setFormError(null);
    setRejectedKeyValue(null);
    if (meta?.fields) {
      setFormValues({});
    }
    setDialogOpen(true);
  }, []);

  const handleDelete = useCallback((secret: SecretResponse) => {
    setSecretToDelete(secret);
    setDeleteDialogOpen(true);
  }, []);

  const handleSave = useCallback(async () => {
    if (!editingSecret || savingSecret) return;

    const meta = getParentProviderMeta(editingSecret.key);

    setSavingSecret(true);
    let accountNote: string | null = null;
    let regionNote: string | null = null;
    try {
      if (meta?.fields) {
        // Multi-field provider: update all fields
        const combinedValues = meta.combinedCredential?.parse(formValue);
        if (meta.combinedCredential && !combinedValues) {
          setFormError(meta.combinedCredential.errorMessage);
          return;
        }
        if (
          !combinedValues &&
          !requiredFields(meta).every((f) => formValues[f.key]?.trim())
        ) {
          setFormError(t("i18n-cont-settings-01.apiKeys.allFieldsRequired"));
          return;
        }
        for (const field of meta.fields) {
          const value = (
            combinedValues?.[field.key] ??
            formValues[field.key] ??
            ""
          ).trim();
          // An empty optional field stays unset rather than stored as "".
          if (field.optional && !value) continue;
          await updateSecret(field.key, value);
        }
      } else {
        // Single-field provider
        const trimmed = formValue.trim();
        if (!trimmed) {
          setFormError(t("i18n-cont-settings-01.apiKeys.secretRequired"));
          return;
        }
        if (rejectedKeyValue !== trimmed) {
          const validation = await validateSecret(editingSecret.key, trimmed);
          if (validation.status === "invalid") {
            setRejectedKeyValue(trimmed);
            setFormError(t("i18n-next33.provider.keyRejected"));
            return;
          }
          accountNote = accountWarning(validation);
          if (validation.region) {
            regionNote = t("i18n-next33.provider.regionSwitched", {
              provider: meta?.name ?? editingSecret.key
            });
          }
        }
        await updateSecret(editingSecret.key, trimmed);
      }
      noteProviderKeySaved(editingSecret.key, "settings");

      // A key that works on an empty account is saved, and the user hears
      // now that the first call would fail, not from a failed run.
      addNotification({
        type: accountNote ? "warning" : "success",
        content:
          accountNote ??
          regionNote ??
          t("i18n-cont-settings-01.apiKeys.apiKeyUpdated", { provider: meta?.name || editingSecret.key }),
        alert: true
      });
      setDialogOpen(false);
      setEditingSecret(null);
      setFormValue("");
      setFormValues({});
      setRejectedKeyValue(null);
    } catch (err) {
      addNotification({
        type: "error",
        content: t("i18n-cont-settings-01.apiKeys.updateSecretError", { error: err instanceof Error ? err.message : String(err) }),
        dismissable: true
      });
    } finally {
      setSavingSecret(false);
    }
  }, [editingSecret, savingSecret, formValue, formValues, rejectedKeyValue, validateSecret, updateSecret, addNotification, t]);

  const confirmDelete = useCallback(async () => {
    if (!secretToDelete) return;
    try {
      const meta = getParentProviderMeta(secretToDelete.key);
      if (meta?.fields) {
        // Multi-field provider: delete all fields
        // Only stored fields exist server-side; deleting the rest is NOT_FOUND.
        for (const field of meta.fields) {
          if (configuredKeys.has(field.key)) {
            await deleteSecret(field.key);
          }
        }
      } else {
        // Single-field provider
        await deleteSecret(secretToDelete.key);
      }
      addNotification({
        type: "success",
        content: t("i18n-cont-settings-01.apiKeys.apiKeyDeleted", { provider: meta?.name || secretToDelete.key }),
        alert: true
      });
    } catch (err) {
      addNotification({
        type: "error",
        content: t("i18n-cont-settings-01.apiKeys.deleteSecretError", { error: err instanceof Error ? err.message : String(err) }),
        dismissable: true
      });
    }
    setDeleteDialogOpen(false);
    setSecretToDelete(null);
  }, [secretToDelete, deleteSecret, addNotification, configuredKeys, t]);

  const handleCloseDialog = useCallback(() => {
    setDialogOpen(false);
    setEditingSecret(null);
    setFormValue("");
    setFormValues({});
    setFormError(null);
    setRejectedKeyValue(null);
    setOnePasswordLabel(null);
  }, []);

  const handleCloseDelete = useCallback(() => {
    setDeleteDialogOpen(false);
    setSecretToDelete(null);
  }, []);

  // Force advanced section open while searching
  const forceAdvancedOpen = lowerSearch.length > 0;
  const showLocalComfy =
    !lowerSearch || LOCAL_COMFY_KEYWORDS.includes(lowerSearch);

  const hasContent = useMemo(() => {
    if (connected.length > 0) return true;
    for (const sectionKey of SECTION_ORDER) {
      const configured = configuredBySection[sectionKey] || [];
      const unconfigured = unconfiguredBySection[sectionKey] || [];
      if (configured.length > 0 || unconfigured.length > 0) return true;
    }
    return false;
  }, [connected, configuredBySection, unconfiguredBySection]);

  return (
    <FlexColumn gap={SPACING.xxl}>
      <ProviderHero />

      {/* Google Workspace has no API key — access rides on the Google login.
          Renders nothing when the backend does not offer the integration. */}
      <GoogleWorkspaceCard />


      {!hasContent && lowerSearch && (
        <EmptyState
          variant="no-results"
          title={t("i18n-cont-settings-01.apiKeys.noProvidersFound")}
          description={t("i18n-cont-settings-01.apiKeys.noProvidersMatch", { searchTerm })}
        />
      )}

      {connected.length > 0 && (
        <div>
          <SectionTitle
            title={t("i18n-cont-settings-01.apiKeys.connectedProviders")}
            count={connected.length}
          />
          <FlexColumn
            sx={{
              border: `1px solid ${theme.vars.palette.divider}`,
              borderRadius: BORDER_RADIUS.lg,
              backgroundColor: theme.vars.palette.background.paper,
              overflow: "hidden"
            }}
          >
            {connected.map(({ secret, meta }) => (
              <ProviderCard
                key={meta.key}
                secret={secret}
                meta={meta}
                onConnect={handleConnect}
                onManage={handleManage}
                onDelete={handleDelete}
              />
            ))}
          </FlexColumn>
        </div>
      )}

      {SECTION_ORDER.map((sectionKey) => {
        const configured = configuredBySection[sectionKey] || [];
        const unconfigured = unconfiguredBySection[sectionKey] || [];
        const allInSection = [
          ...configured,
          ...unconfigured.map((meta) => ({
            secret: {
              key: meta.key,
              is_configured: false,
              description: meta.description,
              user_id: null,
              created_at: null,
              updated_at: null
            } as SecretResponse,
            meta
          }))
        ];

        // "ComfyUI on this computer" sits beside Comfy Cloud (study-18-I1).
        const withLocalComfy = sectionKey === "media" && showLocalComfy;
        const isAdvanced = sectionKey === "advanced";
        const beforeAdvanced = isAdvanced ? (
          <>
            <OnThisComputerSection search={lowerSearch} />
            <DefaultModelsSection search={lowerSearch} />
          </>
        ) : null;

        if (allInSection.length === 0 && !withLocalComfy) {
          return beforeAdvanced ? (
            <Fragment key={sectionKey}>{beforeAdvanced}</Fragment>
          ) : null;
        }

        const comfyCloudIndex = allInSection.findIndex(
          ({ meta }) => meta.key === "COMFY_API_KEY"
        );
        const localComfyAt = comfyCloudIndex >= 0 ? comfyCloudIndex + 1 : 0;
        const renderRows = () =>
          allInSection.flatMap(({ secret, meta }, index) => {
            const card = (
              <ProviderCard
                key={meta.key}
                secret={secret}
                meta={meta}
                onConnect={handleConnect}
                onManage={handleManage}
                onDelete={handleDelete}
              />
            );
            return withLocalComfy && index === localComfyAt - 1
              ? [card, <LocalComfyRow key="local-comfy" />]
              : [card];
          });

        const sectionTitle = t(`i18n-cont-settings-01.apiKeys.sections.${SECTION_TITLE_KEYS[sectionKey]}`);
        const section = (
          <div key={sectionKey}>
            <SectionTitle
              title={sectionTitle}
              count={allInSection.length}
            />
            <FlexColumn
              sx={{
                border: `1px solid ${theme.vars.palette.divider}`,
                borderRadius: BORDER_RADIUS.lg,
                backgroundColor: theme.vars.palette.background.paper,
                overflow: "hidden"
              }}
            >
              {withLocalComfy && localComfyAt === 0 && (
                <LocalComfyRow />
              )}
              {renderRows()}
            </FlexColumn>
          </div>
        );

        if (isAdvanced) {
          return (
            <Fragment key={sectionKey}>
            {beforeAdvanced}
            <CollapsibleSection
              title={
                <SectionTitle
                  title={sectionTitle}
                  count={allInSection.length}
                />
              }
              open={forceAdvancedOpen || advancedOpen}
              onToggle={setAdvancedOpen}
            >
              <FlexColumn
                sx={{
                  border: `1px solid ${theme.vars.palette.divider}`,
                  borderRadius: BORDER_RADIUS.lg,
                  backgroundColor: theme.vars.palette.background.paper,
                  overflow: "hidden"
                }}
              >
                {renderRows()}
              </FlexColumn>
            </CollapsibleSection>
            </Fragment>
          );
        }

        return section;
      })}

      <CustomProvidersSection />

      {/* Edit / Connect dialog */}
      {editingSecret &&
        (() => {
          const meta = getParentProviderMeta(editingSecret.key);
          const isMultiField = !!meta?.fields && meta.fields.length > 0;
          const allFieldsFilled =
            meta?.combinedCredential
              ? formValue.trim()
              : isMultiField && meta
              ? requiredFields(meta).every((f) => formValues[f.key]?.trim())
              : formValue.trim();
          const isRejectedSingleKey =
            !meta?.fields &&
            rejectedKeyValue !== null &&
            rejectedKeyValue === formValue.trim();

          return (
            <Dialog
              open={dialogOpen}
              onClose={handleCloseDialog}
              fullWidth
              title={`${t(editingSecret?.is_configured ? "i18n-cont-settings-01.apiKeys.update" : "i18n-cont-settings-01.apiKeys.connect")} ${
                meta?.name || editingSecret.key
              }`}
              onConfirm={handleSave}
              confirmText={
                isRejectedSingleKey
                  ? t("i18n-next33.provider.saveAnyway")
                  : t(editingSecret?.is_configured ? "i18n-cont-settings-01.apiKeys.update" : "i18n-cont-settings-01.apiKeys.connect")
              }
              isLoading={savingSecret}
              confirmDisabled={!allFieldsFilled || savingSecret}
            >
              <FlexColumn gap={SPACING.lg}>
                {meta?.combinedCredential ? (
                  <TextInput
                    label={meta.combinedCredential.label}
                    type="password"
                    value={formValue}
                    onChange={(e) => {
                      setFormValue(e.target.value);
                      setFormError(null);
                    }}
                    fullWidth
                    placeholder={meta.combinedCredential.placeholder}
                    autoFocus
                    variant="outlined"
                    size="small"
                    helperText={t("i18n-cont-settings-01.apiKeys.higgsfieldCredentialHelp")}
                    errorMessage={formError ?? undefined}
                  />
                ) : isMultiField ? (
                  <>
                    {meta?.fields?.map((field, index, fields) => (
                      <TextInput
                        key={field.key}
                        label={field.label}
                        type={field.secret ? "password" : "text"}
                        value={formValues[field.key] || ""}
                        onChange={(e) => {
                          setFormValues((prev) => ({
                            ...prev,
                            [field.key]: e.target.value
                          }));
                          setFormError(null);
                        }}
                        fullWidth
                        placeholder={t("i18n-cont-settings-01.apiKeys.fieldPlaceholder", { label: field.label.toLowerCase() })}
                        autoFocus={field.key === meta.fields?.[0]?.key}
                        variant="outlined"
                        size="small"
                        helperText={
                          index === fields.length - 1
                            ? t("i18n-cont-settings-01.apiKeys.multiFieldHelp")
                            : undefined
                        }
                        errorMessage={
                          formError && !field.optional && !formValues[field.key]
                            ? formError
                            : undefined
                        }
                      />
                    ))}
                  </>
                ) : (
                  <FlexColumn gap={SPACING.sm}>
                    <TextInput
                      label={t("i18n-cont-settings-01.apiKeys.apiKey")}
                      // A 1Password reference is not a secret, so it stays readable.
                      type={formValue.startsWith("op://") ? "text" : "password"}
                      value={formValue}
                      onChange={(e) => {
                        setFormValue(e.target.value);
                        setOnePasswordLabel(null);
                        setFormError(null);
                        setRejectedKeyValue(null);
                      }}
                      fullWidth
                      placeholder={t("i18n-cont-settings-01.apiKeys.apiKeyPlaceholder")}
                      autoFocus
                      variant="outlined"
                      size="small"
                      helperText={
                        onePasswordLabel
                          ? t("onePassword.pickedHelp", { path: onePasswordLabel })
                          : t("i18n-cont-settings-01.apiKeys.apiKeyHelp")
                      }
                      errorMessage={formError ?? undefined}
                    />
                    {onePasswordStatus.data?.available && (
                      <FlexRow justify="flex-start">
                        <EditorButton
                          density="compact"
                          variant="text"
                          size="small"
                          onClick={() => setOnePasswordOpen(true)}
                        >
                          {t("onePassword.useOnePassword")}
                        </EditorButton>
                      </FlexRow>
                    )}
                  </FlexColumn>
                )}
                {meta?.docsUrl && (
                  <FlexRow justify="flex-start">
                    <EditorButton
                      density="compact"
                      variant="text"
                      size="small"
                      endIcon={<OpenInNewIcon />}
                      onClick={() =>
                        window.open(meta.docsUrl, "_blank", "noopener,noreferrer")
                      }
                    >
                      {t("i18n-next33.provider.getKey", { provider: meta.name })}
                    </EditorButton>
                  </FlexRow>
                )}
              </FlexColumn>
            </Dialog>
          );
        })()}

      {/* Delete confirmation */}
      <OnePasswordPicker
        open={onePasswordOpen}
        onClose={() => setOnePasswordOpen(false)}
        onPick={handleOnePasswordPick}
      />
      <ConfirmDialog
        open={deleteDialogOpen}
        onClose={handleCloseDelete}
        onConfirm={confirmDelete}
        title={t("i18n-cont-settings-01.apiKeys.deleteApiKeyTitle")}
        content={t("i18n-cont-settings-01.apiKeys.deleteApiKeyConfirmation", { provider: secretToDelete ? getParentProviderMeta(secretToDelete.key)?.name || secretToDelete.key : "" })}
        confirmText={t("i18n-cont-settings-01.apiKeys.delete")}
        cancelText={t("i18n-cont-settings-01.apiKeys.cancel")}
        destructive
      />
    </FlexColumn>
  );
});

/* ------------------------------------------------------------------ */
//  Security notice (rendered in left sidebar footer)
/* ------------------------------------------------------------------ */

export const SecurityNotice = memo(function SecurityNotice() {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <Card
      variant="outlined"
      padding="normal"
      sx={{
        borderRadius: BORDER_RADIUS.lg,
        border: `1px solid ${theme.vars.palette.divider}`,
        backgroundColor: `rgba(${theme.vars.palette.success.mainChannel} / 0.06)`
      }}
    >
      <FlexRow align="flex-start" gap={SPACING.xs}>
        <ShieldIcon
          sx={{
            fontSize: "1.2em",
            color: theme.vars.palette.success.main,
            marginTop: theme.spacing(SPACING.micro),
            flexShrink: 0
          }}
        />
        <FlexColumn sx={{ minWidth: 0 }}>
          <Text size="small">{t("i18n-cont-settings-01.apiKeys.secretsSafe")}</Text>
          <Caption
            size="smaller"
            sx={{ lineHeight: 1.4, marginTop: theme.spacing(SPACING.micro) }}
          >
            {t("i18n-cont-settings-01.apiKeys.secretsSafeDescription")}
          </Caption>
          <EditorButton
            density="compact"
            variant="text"
            size="small"
            endIcon={<OpenInNewIcon />}
            onClick={() =>
              window.open(
                "https://github.com/nodetool-ai/nodetool/blob/main/docs/security.md",
                "_blank",
                "noopener,noreferrer"
              )
            }
            sx={{ alignSelf: "flex-start", marginTop: theme.spacing(SPACING.xs) }}
          >
          {t("i18n-cont-settings-01.apiKeys.learnMore")}
          </EditorButton>
        </FlexColumn>
      </FlexRow>
    </Card>
  );
});
