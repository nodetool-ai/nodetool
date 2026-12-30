import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useRouteError } from "react-router-dom";
import { CopyButton, Text, EditorButton, Box } from "./components/ui_primitives";
import { openBugReport } from "./stores/BugReportStore";
import { reportClientError } from "./utils/errorTraceReporting";
import { DISCORD_INVITE_URL } from "./config/constants";
import "./ErrorBoundary.css";

const ErrorBoundary: React.FC = () => {
  const { t } = useTranslation();
  const error = useRouteError();
  const [showDetails, setShowDetails] = useState(false);
  const [copied, setCopied] = useState(false);

  const errorMessage =
    error instanceof Error
      ? error.message
      : t("screen_remaining.errorBoundary.unknownError") + JSON.stringify(error);
  const stackTrace =
    error instanceof Error ? error.stack : t("screen_remaining.errorBoundary.noStack");

  const fullErrorText = `${errorMessage}\n\n${stackTrace}`;

  useEffect(() => {
    reportClientError(error, "route");
  }, [error]);

  const handleReport = () => {
    openBugReport({
      source: "app-crash",
      summary: errorMessage,
      errorText: errorMessage,
      stackTrace: stackTrace ?? undefined
    });
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(fullErrorText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <Box className="nt-error-boundary">
      <Box className="hero">
        <img src="/logo192.png" alt={t("screen_remaining.errorBoundary.logoAlt")} className="logo" />
        <Text className="heading">{t("screen_remaining.errorBoundary.heading")}</Text>
        <Text className="subtext">
          {t("screen_remaining.errorBoundary.description")}
        </Text>
      </Box>

      <Box className="actions">
        <Box className="button-row">
          <EditorButton
            variant="contained"
            size="large"
            onClick={() => window.location.reload()}
            className="reload-button"
          >
            {t("screen_remaining.errorBoundary.reload")}
          </EditorButton>
          <EditorButton
            variant="outlined"
            size="large"
            onClick={handleReport}
            className="copy-error-button"
          >
            {t("screen_remaining.errorBoundary.reportBug")}
          </EditorButton>
          <EditorButton
            variant="outlined"
            size="large"
            onClick={handleCopy}
            className="copy-error-button"
          >
            {copied ? t("screen_remaining.errorBoundary.copied") : t("screen_remaining.errorBoundary.copyError")}
          </EditorButton>
        </Box>
        <Box className="contact-row">
          <a
            href={DISCORD_INVITE_URL}
            className="contact-link"
            target="_blank"
            rel="noreferrer"
          >
            {t("screen_remaining.errorBoundary.discord")}
          </a>
          <a href="mailto:hello@nodetool.ai" className="contact-link">
            {t("screen_remaining.errorBoundary.email")}
          </a>
        </Box>
      </Box>

      <Box className="details-section">
        <EditorButton
          className="details-toggle"
          disableRipple
          onClick={() => setShowDetails((prev) => !prev)}
        >
          {showDetails ? t("screen_remaining.errorBoundary.hideDetails") : t("screen_remaining.errorBoundary.showDetails")}
        </EditorButton>

        {showDetails && (
          <>
            <Text className="error-summary">
              {errorMessage}
            </Text>
            <Box className="stack-wrapper">
              <CopyButton
                value={stackTrace}
                tooltipPlacement="top"
                buttonSize="medium"
                className="nt-web-error-boundary-93f162-sx-1"
              />
              <Text component="pre" className="error-stack-trace">
                {stackTrace}
              </Text>
            </Box>
          </>
        )}
      </Box>
    </Box>
  );
};

export default ErrorBoundary;
