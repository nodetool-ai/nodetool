import type React from "react";
import { useMemo, useCallback, memo } from "react";
import { useTranslation } from "react-i18next";

import {
  Box,
  Caption,
  Chip,
  FlexColumn,
  FlexRow,
  SelectField,
  SPACING,
  Text,
  TextInput
} from "../ui_primitives";
import { formatSettingLabel } from "./settingsLabel";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import ExternalLink from "../common/ExternalLink";
import {
  SEARCH_PROVIDER_CONFIGS as PROVIDER_CONFIGS,
  DEFAULT_SERP_PROVIDER,
  type SerpProviderId
} from "../../utils/searchProviders";
import { matchesSearch } from "./settingsSearch";

interface SearchProviderSectionProps {
  settingValues: Record<string, string>;
  onChange: (envVar: string, value: string) => void;
  search?: string;
}

const SearchProviderSection = memo(function SearchProviderSection({
  settingValues,
  onChange,
  search = ""
}: SearchProviderSectionProps) {
  const { t } = useTranslation();
  const selectedProvider = (settingValues["SERP_PROVIDER"] ||
    DEFAULT_SERP_PROVIDER) as SerpProviderId;
  const config = PROVIDER_CONFIGS[selectedProvider];
  const credentialFieldLabel = (field: string): string => {
    switch (field) {
      case "BRAVE_API_KEY":
        return t("screens4_6.searchProvider.credentialFields.braveApiKey");
      case "SERPAPI_API_KEY":
        return t("screens4_6.searchProvider.credentialFields.serpApiKey");
      case "DATA_FOR_SEO_LOGIN":
        return t("screens4_6.searchProvider.credentialFields.dataForSeoLogin");
      case "DATA_FOR_SEO_PASSWORD":
        return t("screens4_6.searchProvider.credentialFields.dataForSeoPassword");
      case "APIFY_API_TOKEN":
        return t("screens4_6.searchProvider.credentialFields.apifyApiToken");
      case "OPENAI_API_KEY":
        return t("screens4_6.searchProvider.credentialFields.openAiApiKey");
      case "GEMINI_API_KEY":
        return t("screens4_6.searchProvider.credentialFields.geminiApiKey");
      default:
        return formatSettingLabel(field);
    }
  };
  const providerDescription = (() => {
    switch (selectedProvider) {
      case "brave":
        return t("screens4_6.searchProvider.providers.brave.description");
      case "serpapi":
        return t("screens4_6.searchProvider.providers.serpapi.description");
      case "dataforseo":
        return t("screens4_6.searchProvider.providers.dataforseo.description");
      case "apify":
        return t("screens4_6.searchProvider.providers.apify.description");
      case "openai":
        return t("screens4_6.searchProvider.providers.openai.description");
      case "gemini":
        return t("screens4_6.searchProvider.providers.gemini.description");
      case "antigravity":
        return t("screens4_6.searchProvider.providers.antigravity.description");
      case "codex":
        return t("screens4_6.searchProvider.providers.codex.description");
      case "claude":
        return t("screens4_6.searchProvider.providers.claude.description");
    }
  })();
  const providerKeyLinkLabel = (() => {
    switch (selectedProvider) {
      case "brave":
        return t("screens4_6.searchProvider.providers.brave.keyLink");
      case "serpapi":
        return t("screens4_6.searchProvider.providers.serpapi.keyLink");
      case "dataforseo":
        return t("screens4_6.searchProvider.providers.dataforseo.keyLink");
      case "apify":
        return t("screens4_6.searchProvider.providers.apify.keyLink");
      case "openai":
        return t("screens4_6.searchProvider.providers.openai.keyLink");
      case "gemini":
        return t("screens4_6.searchProvider.providers.gemini.keyLink");
      case "antigravity":
        return t("screens4_6.searchProvider.providers.antigravity.keyLink");
      case "codex":
        return t("screens4_6.searchProvider.providers.codex.keyLink");
      case "claude":
        return t("screens4_6.searchProvider.providers.claude.keyLink");
    }
  })();

  const requiresCredentials = (config?.credentialFields.length ?? 0) > 0;
  const hasAllCredentials = useMemo(() => {
    if (!config) return false;
    return config.credentialFields.every(
      (field) => settingValues[field] && settingValues[field].trim().length > 0
    );
  }, [config, settingValues]);

  const handleProviderChange = useCallback(
    (value: string) => {
      onChange("SERP_PROVIDER", value);
    },
    [onChange]
  );

  const providerOptions = useMemo(
    () =>
      Object.entries(PROVIDER_CONFIGS).map(([key, cfg]) => ({
        value: key,
        label: cfg.label
      })),
    []
  );

  const handleCredentialChange = useCallback(
    (field: string, value: string) => {
      onChange(field, value);
    },
    [onChange]
  );

  if (
    !matchesSearch(
      "web search provider serp brave serpapi dataforseo apify antigravity codex claude",
      search
    )
  ) {
    return null;
  }

  return (
    <FlexColumn gap={SPACING.lg} className="settings-section">
      <FlexColumn gap={SPACING.xs}>
        <Text size="big" id="search-provider" className="settings-heading">
          {t("screens4_6.searchProvider.webSearchTitle", "Web search")}
        </Text>
        <Caption color="secondary">
          {t(
            "screens4_6.searchProvider.intro",
            "Choose the web search service used by agents and web search nodes to look up live information online. This is separate from Library search below."
          )}
        </Caption>
      </FlexColumn>

      <FlexColumn gap={SPACING.md} className="settings-item">
        <SelectField
          id="provider-select"
          label={t("screens4_6.searchProvider.providerLabel")}
          value={selectedProvider}
          onChange={handleProviderChange}
          options={providerOptions}
          description={providerDescription}
        />

        <FlexRow align="center" gap={SPACING.sm} wrap>
          {!requiresCredentials ? (
            <Chip
              icon={<CheckCircleOutlinedIcon fontSize="small" />}
              label={t("screens4_6.searchProvider.noKeyNeeded", "Ready, no API key needed")}
              compact
              color="success"
            />
          ) : hasAllCredentials ? (
            <Chip
              icon={<CheckCircleOutlinedIcon fontSize="small" />}
              label={t("screens4_6.searchProvider.ready", "Credentials configured")}
              compact
              color="success"
            />
          ) : (
            <>
              <Chip
                label={t("screens4_6.searchProvider.notConfigured", "Not configured")}
                compact
                variant="outlined"
              />
              <Caption color="secondary">
                {t(
                  "screens4_6.searchProvider.optionalHint",
                  "Optional. Add credentials below to use live web search with this provider."
                )}
              </Caption>
            </>
          )}
        </FlexRow>
      </FlexColumn>

      {config && (
        <FlexColumn gap={SPACING.lg} className="settings-item">
          {config.credentialFields.map((field) => {
            const value = settingValues[field] || "";
            const isFilled = value.trim().length > 0;

            return (
              <FlexColumn key={field} gap={SPACING.xs}>
                <TextInput
                  type="password"
                  autoComplete="off"
                  id={`${field.toLowerCase()}-input`}
                  label={t("screens4_6.searchProvider.credentialLabel", {
                    field: credentialFieldLabel(field)
                  })}
                  value={value}
                  onChange={(
                    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
                  ) => {
                    handleCredentialChange(field, e.target.value);
                  }}
                  size="small"
                  fullWidth
                  onKeyDown={(e: React.KeyboardEvent) => e.stopPropagation()}
                />
                {isFilled && (
                  <Box>
                    <Chip
                      icon={<CheckCircleOutlinedIcon fontSize="small" />}
                      label={t("screens4_6.searchProvider.configured")}
                      compact
                      color="success"
                    />
                  </Box>
                )}
              </FlexColumn>
            );
          })}

          <Box>
            <ExternalLink
              href={config.getApiKeyUrl}
              tooltipText={t("screens4_6.searchProvider.getCredentialsTooltip", {
                provider: config.label
              })}
            >
              {providerKeyLinkLabel}
            </ExternalLink>
          </Box>
        </FlexColumn>
      )}
    </FlexColumn>
  );
});

SearchProviderSection.displayName = "SearchProviderSection";

export default SearchProviderSection;
