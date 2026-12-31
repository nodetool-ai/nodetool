/**
 * Library search state in Settings (docs/plans/library-search.md, D22, D25):
 * one calm status line and one primary action, keeping failures visible and
 * remote-provider transmission explicit only when cloud embeddings are active.
 */
import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";

import {
  useLibrarySearchRebuild,
  useLibrarySearchSetup,
  useLibrarySearchStatus
} from "../../serverState/useLibrarySearch";
import ErrorBanner from "../support/ErrorBanner";
import {
  Caption,
  Card,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  LoadingSpinner,
  Text,
  Tooltip
} from "../ui_primitives";
import "./LibrarySearchStatusPanel.css";

const LOCAL_EMBEDDING_PROVIDERS: ReadonlySet<string> = new Set([
  "transformers_js",
  "node_llama_cpp",
  "llama_cpp",
  "ollama",
  "lmstudio",
  "mlx",
  "local"
]);

const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  openai: "OpenAI",
  google: "Google",
  gemini: "Gemini",
  mistral: "Mistral",
  cohere: "Cohere",
  voyage: "Voyage",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  openrouter: "OpenRouter",
  huggingface: "Hugging Face",
  node_llama_cpp: "Local llama.cpp",
  llama_cpp: "Local llama.cpp",
  mlx: "Local MLX"
};

interface FormattedEmbeddingModel {
  label: string;
  isLocal: boolean;
  rawId: string;
}

function formatEmbeddingSpace(
  space: string,
  builtInLabel: string
): FormattedEmbeddingModel {
  const separator = space.indexOf(":");
  const provider =
    separator >= 0 ? space.slice(0, separator).trim().toLowerCase() : "";
  const model = separator >= 0 ? space.slice(separator + 1).trim() : space;
  const isLocal = LOCAL_EMBEDDING_PROVIDERS.has(provider);

  if (provider === "transformers_js") {
    return { label: builtInLabel, isLocal: true, rawId: space };
  }

  const providerName =
    PROVIDER_DISPLAY_NAMES[provider] ??
    (provider
      ? provider.charAt(0).toUpperCase() + provider.slice(1).replace(/_/g, " ")
      : "");

  const shortModel = model.includes("/") ? model.split("/").pop() || model : model;

  if (providerName && shortModel) {
    return {
      label: `${providerName} (${shortModel})`,
      isLocal,
      rawId: space
    };
  }

  return {
    label: shortModel || space,
    isLocal,
    rawId: space
  };
}

const LibrarySearchStatusPanel: React.FC = () => {
  const { t } = useTranslation();
  const { status, isLoading, isError, refetch } = useLibrarySearchStatus(true);
  const { rebuild, isPending: rebuilding, error: rebuildError } = useLibrarySearchRebuild();
  const { setUp, isPending: settingUp, error: setupError } = useLibrarySearchSetup();

  const rebuildAll = useCallback(() => void rebuild("all"), [rebuild]);
  const embedAgain = useCallback(() => void rebuild("vectors"), [rebuild]);
  const chooseLocalModel = useCallback(() => {
    if (status) {
      void setUp({ provider: status.local_model.provider, model: status.local_model.model });
    }
  }, [setUp, status]);
  const turnOff = useCallback(() => void setUp(null), [setUp]);

  if (isLoading) {
    return <LoadingSpinner size="small" />;
  }
  if (isError || !status) {
    return (
      <ErrorBanner
        onRetry={() => void refetch()}
        report={{ source: "operation-failure", summary: "Library search status failed to load" }}
      >
        {t("librarySearch.status.loadFailed")}
      </ErrorBanner>
    );
  }

  const { items, semantic } = status;
  const textModel = semantic.space
    ? formatEmbeddingSpace(
        semantic.space,
        t("librarySearch.status.builtInLocalModel", {
          defaultValue: "Built-in local model"
        })
      )
    : null;

  const isPartialIndex = items.ready < items.total;
  const summaryLine = textModel
    ? isPartialIndex
      ? t("librarySearch.status.summarySemanticPartial", {
          model: textModel.label,
          ready: items.ready,
          total: items.total,
          defaultValue:
            "Search by meaning active ({{model}}) · {{ready}} of {{total}} items indexed"
        })
      : t("librarySearch.status.summarySemantic", {
          model: textModel.label,
          total: items.total,
          defaultValue:
            "Search by meaning active ({{model}}) · {{total}} items indexed"
        })
    : isPartialIndex
      ? t("librarySearch.status.summaryKeywordPartial", {
          ready: items.ready,
          total: items.total,
          defaultValue:
            "Keyword search active · {{ready}} of {{total}} items indexed"
        })
      : t("librarySearch.status.summaryKeyword", {
          total: items.total,
          defaultValue: "Keyword search active · {{total}} items indexed"
        });

  return (
    <Card variant="outlined" padding="normal">
      <FlexColumn gap={GAP.normal} data-testid="library-search-status">
        {textModel ? (
          <Tooltip title={textModel.rawId} placement="top-start">
            <Text size="small" className="nt-web-library-search-status-panel-bd4637-sx-1">
              {summaryLine}
            </Text>
          </Tooltip>
        ) : (
          <Text size="small">{summaryLine}</Text>
        )}

        {textModel && !textModel.isLocal && (
          <Caption color="secondary">
            {t("librarySearch.status.passagesSentToProvider", {
              count: semantic.embedded,
              defaultValue: "Passages sent to that provider: {{count}}"
            })}
          </Caption>
        )}

        {semantic.collections.length > 1 && (
          <Caption color="secondary">
            {t("librarySearch.status.rebuildingVectors")}
          </Caption>
        )}

        {items.failed > 0 && (
          <FlexColumn gap={GAP.tight}>
            <Caption color="warning">
              {t("librarySearch.status.failed", { count: items.failed })}
            </Caption>
            {status.failures.map((failure) => (
              <Caption key={failure.item_id}>
                {t("librarySearch.status.failure", {
                  title: failure.title,
                  error: failure.error ?? ""
                })}
              </Caption>
            ))}
          </FlexColumn>
        )}

        {setupError && (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Library search setup failed",
              errorText: setupError
            }}
          >
            {setupError}
          </ErrorBanner>
        )}

        {rebuildError && (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Library search rebuild failed",
              errorText: rebuildError
            }}
          >
            {rebuildError}
          </ErrorBanner>
        )}

        <FlexRow gap={GAP.normal} align="center" wrap>
          {status.can_set_up && !semantic.space && (
            <EditorButton
              variant="outlined"
              color="inherit"
              density="compact"
              onClick={chooseLocalModel}
              loading={settingUp}
            >
              {t("librarySearch.setup.local", {
                size: status.local_model.download_megabytes
              })}
            </EditorButton>
          )}
          {semantic.space && (
            <EditorButton
              variant="outlined"
              color="inherit"
              density="compact"
              onClick={embedAgain}
              loading={rebuilding}
            >
              {t("librarySearch.status.embedAgain")}
            </EditorButton>
          )}
          <EditorButton
            variant="text"
            color="inherit"
            density="compact"
            onClick={rebuildAll}
            loading={rebuilding}
          >
            {t("librarySearch.status.rebuild")}
          </EditorButton>
          {status.can_set_up && semantic.space && (
            <EditorButton
              variant="text"
              color="inherit"
              density="compact"
              onClick={turnOff}
              loading={settingUp}
            >
              {t("librarySearch.status.turnOff")}
            </EditorButton>
          )}
        </FlexRow>
      </FlexColumn>
    </Card>
  );
};

export default memo(LibrarySearchStatusPanel);
