/**
 * What a flow host shows while the document its steps are read from is not
 * in memory: a wait while it loads, and the failure with a way to ask again.
 * A guided tab restored after a reload holds the document's id before its
 * row, and a host with no row has no stage to show a step for.
 */

import React from "react";
import { useTranslation } from "react-i18next";

import ErrorBanner from "../support/ErrorBanner";
import { FlexColumn, PADDING, ThinkingIndicator } from "../ui_primitives";

export interface SetupLoadStateProps {
  status: "loading" | "failed";
  /** What is loading, in the creator's words. */
  loadingLabel: string;
  onRetry: () => void;
  workflowId?: string;
}

export const SetupLoadState: React.FC<SetupLoadStateProps> = ({
  status,
  loadingLabel,
  onRetry,
  workflowId
}) => {
  const { t } = useTranslation();
  if (status === "failed") {
    return (
      <FlexColumn sx={{ padding: PADDING.section }}>
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t("flowShell.host.loadFailedSummary"),
            ...(workflowId && { workflowId })
          }}
          onRetry={onRetry}
        >
          {t("flowShell.host.loadFailed")}
        </ErrorBanner>
      </FlexColumn>
    );
  }
  return (
    <FlexColumn align="center" justify="center" sx={{ padding: PADDING.section }}>
      <ThinkingIndicator label={loadingLabel} announce />
    </FlexColumn>
  );
};

export default SetupLoadState;
