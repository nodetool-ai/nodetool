/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Asset } from "../../stores/ApiTypes";
import {
  LoadingSpinner,
  ScrollArea,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import MarkdownRenderer from "../../utils/MarkdownRenderer";
import { previewKind } from "../../utils/assetLanguage";

import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
interface TextViewerProps {
  asset?: Asset;
  url?: string;
}

const styles = (theme: Theme) =>
  css({
    "&.text-viewer": {
      width: "100%",
      height: "calc(90vh - 120px)",
      padding: `${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xxl)} ${getSpacingPx(SPACING.lg)}`,
      margin: `${getSpacingPx(SPACING.xl)} auto`,
      maxWidth: "1000px",
      backgroundColor: theme.vars.palette.background.paper
    },
    p: {
      fontFamily: theme.fontFamily1
    },
    pre: {
      whiteSpace: "pre-wrap",
      wordWrap: "break-word",
      fontFamily: theme.fontFamily1
    },
    ".progress": {
      position: "absolute",
      top: getSpacingPx(SPACING.xl),
      left: getSpacingPx(SPACING.xl)
    }
  });

const TextViewer: React.FC<TextViewerProps> = ({ asset, url }) => {
  const { t } = useTranslation();
  const theme = useTheme();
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
    <ScrollArea className="output text-viewer" css={styles(theme)} direction="vertical">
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
