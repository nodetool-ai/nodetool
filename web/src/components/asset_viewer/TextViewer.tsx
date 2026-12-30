
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Asset } from "../../stores/ApiTypes";
import { LoadingSpinner, ScrollArea } from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import MarkdownRenderer from "../../utils/MarkdownRenderer";
import { previewKind } from "../../utils/assetLanguage";

import "./TextViewer.css";
interface TextViewerProps {
  asset?: Asset;
  url?: string;
}

const TextViewer: React.FC<TextViewerProps> = ({ asset, url }) => {
  const { t } = useTranslation();
  const kind = previewKind(asset ?? {});
  const textUrl = asset?.get_url || url;

  const {
    data: document,
    isLoading,
    isError,
    error,
    refetch
  } = useQuery({
    queryKey: ["asset-text", textUrl],
    queryFn: async () => {
      const response = await fetch(textUrl!);
      if (!response.ok) {
        throw new Error(
          t("i18n-next68.assetViewer.textViewer.fetchFailed", {
            status: response.status
          })
        );
      }
      return response.text();
    },
    enabled: !!textUrl,
    staleTime: Infinity
  });

  return (
    <ScrollArea className="output text-viewer nt-web-text-viewer-46ecc5-styles" direction="vertical">
      {isLoading && <LoadingSpinner className="progress" />}
      {isError && (
        <ErrorBanner
          onRetry={() => void refetch()}
          report={{
            source: "operation-failure",
            summary: t("i18n-next68.assetViewer.textViewer.fetchFailed", {
              status: ""
            }),
            errorText: error instanceof Error ? error.message : String(error)
          }}
        >
          {error instanceof Error ? error.message : String(error)}
        </ErrorBanner>
      )}
      {document !== undefined &&
        (kind === "markdown" ? (
          <MarkdownRenderer content={document} fillContainer />
        ) : (
          <pre>{document}</pre>
        ))}
    </ScrollArea>
  );
};

export default TextViewer;
