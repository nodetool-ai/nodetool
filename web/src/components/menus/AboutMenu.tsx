import React, { useState, useEffect, useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CancelIcon from "@mui/icons-material/Cancel";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import {
  VERSION,
  GIT_COMMIT_HASH,
  BUILD_NUMBER,
  DISCORD_INVITE_URL
} from "../../config/constants";
import { isElectron, isProduction } from "../../lib/env";
import { useNotificationStore } from "../../stores/NotificationStore";
import ErrorBanner from "../support/ErrorBanner";
import {
  Box,
  Caption,
  Card,
  Chip,
  CopyButton,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  LoadingSpinner,
  PADDING,
  SPACING,
  Text,
  TextLink,
  getSpacingPx
} from "../ui_primitives";

const LABEL_COLUMN_WIDTH = "180px";

const aboutLinkSx = (theme: Theme) => ({
  color: theme.vars.palette.primary.main,
  alignSelf: "flex-start",
  [theme.getColorSchemeSelector("dark")]: {
    color: theme.vars.palette.primary.light
  }
});

// Note: This interface mirrors the SystemInfo type from window.d.ts
// We use a local copy to avoid type export complexity
interface SystemInfoData {
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  os: string;
  osVersion: string;
  arch: string;
  installPath: string;
  condaEnvPath: string;
  dataPath: string;
  logsPath: string;
  optionalNodePath: string;
  pythonVersion: string | null;
  cudaAvailable: boolean;
  cudaVersion: string | null;
  ollamaInstalled: boolean;
  ollamaVersion: string | null;
}

const InfoRow: React.FC<{
  label: string;
  value: string | null;
  copyable?: boolean;
  onCopySuccess?: () => void;
  onCopyError?: (error: Error) => void;
}> = memo(({ label, value, copyable = false, onCopySuccess, onCopyError }) => {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <FlexRow
      align="flex-start"
      gap={GAP.comfortable}
      sx={{
        flexDirection: { xs: "column", sm: "row" },
        padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.sm)}`,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": {
          borderBottom: "none"
        }
      }}
    >
      <Caption
        color="secondary"
        sx={{
          width: { xs: "100%", sm: LABEL_COLUMN_WIDTH },
          flexShrink: 0,
          paddingTop: { sm: getSpacingPx(SPACING.micro) }
        }}
      >
        {label}
      </Caption>
      <FlexRow
        gap={GAP.normal}
        align="flex-start"
        justify="space-between"
        sx={{
          flex: 1,
          minWidth: 0,
          width: "100%",
          textAlign: "left"
        }}
      >
        <Text
          size="small"
          sx={{
            flex: 1,
            minWidth: 0,
            textAlign: "left",
            overflowWrap: "anywhere",
            fontFamily: "var(--fontFamily2)"
          }}
        >
          {value || t("screens4_1.about.notAvailable")}
        </Text>
        {copyable && value && (
          <CopyButton
            value={value}
            tooltip={t("screens4_1.about.copyValue", { label })}
            buttonSize="small"
            onCopySuccess={onCopySuccess}
            onCopyError={onCopyError}
            sx={{ flexShrink: 0 }}
          />
        )}
      </FlexRow>
    </FlexRow>
  );
});
InfoRow.displayName = "InfoRow";

const FeatureStatus: React.FC<{
  label: string;
  available: boolean;
  version?: string | null;
}> = memo(({ label, available, version }) => {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <FlexRow
      justify="space-between"
      align="center"
      gap={GAP.comfortable}
      sx={{
        padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.sm)}`,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": {
          borderBottom: "none"
        }
      }}
    >
      <Text size="small" color="secondary">
        {label}
      </Text>
      <FlexRow align="center" gap={GAP.tight}>
        {available ? (
          <Chip
            icon={<CheckCircleIcon />}
            label={version || t("screens4_1.about.available")}
            size="small"
            color="success"
            variant="outlined"
            sx={{ fontFamily: "var(--fontFamily2)" }}
          />
        ) : (
          <Chip
            icon={<CancelIcon />}
            label={t("screens4_1.about.notAvailable")}
            size="small"
            color="default"
            variant="outlined"
          />
        )}
      </FlexRow>
    </FlexRow>
  );
});
FeatureStatus.displayName = "FeatureStatus";

const AboutMenu: React.FC = memo(() => {
  const { t } = useTranslation();
  const [systemInfo, setSystemInfo] = useState<SystemInfoData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  useEffect(() => {
    const fetchSystemInfo = async () => {
      if (!isElectron) {
        setSystemInfo(null);
        setLoading(false);
        return;
      }

      try {
        const info = await window.api?.settings?.getSystemInfo();
        setSystemInfo(info ?? null);
      } catch (err) {
        setError(t("screens4_1.about.loadError"));
        console.error("Failed to fetch system info:", err);
      } finally {
        setLoading(false);
      }
    };

    fetchSystemInfo();
  }, [t]);

  const handleCopySuccess = useCallback(() => {
    addNotification({
      type: "info",
      alert: true,
      content: t("screens4_1.about.copied")
    });
  }, [addNotification, t]);

  const handleCopyError = useCallback(
    (copyError: Error) => {
      console.error("Failed to copy to clipboard:", copyError);
      addNotification({
        type: "error",
        alert: true,
        content: t("screens4_1.about.copyError")
      });
    },
    [addNotification, t]
  );

  const handleCopyAll = useCallback(async () => {
    const text = systemInfo
      ? `NodeTool System Details
=======================
Version: ${VERSION}
Git Commit: ${GIT_COMMIT_HASH}
Build: ${BUILD_NUMBER}
${systemInfo.electronVersion ? `Electron: ${systemInfo.electronVersion}` : ""}
${systemInfo.chromeVersion ? `Chrome: ${systemInfo.chromeVersion}` : ""}
${systemInfo.nodeVersion ? `Node.js: ${systemInfo.nodeVersion}` : ""}

Operating System
----------------
OS: ${systemInfo.os}
Version: ${systemInfo.osVersion}
Architecture: ${systemInfo.arch}

Installation Paths
------------------
Application: ${systemInfo.installPath}
Conda Environment: ${systemInfo.condaEnvPath}
Data: ${systemInfo.dataPath}
Logs: ${systemInfo.logsPath}
NPM Packages: ${systemInfo.optionalNodePath}

Features & Versions
-------------------
Python: ${systemInfo.pythonVersion || "Not available"}
CUDA: ${systemInfo.cudaAvailable ? systemInfo.cudaVersion || "Available" : "Not available"}
Ollama: ${systemInfo.ollamaInstalled ? systemInfo.ollamaVersion || "Installed" : "Not installed"}
`
      : `NodeTool System Details
=======================
Version: ${VERSION}
Git Commit: ${GIT_COMMIT_HASH}
Build: ${BUILD_NUMBER}
Platform: ${navigator.platform}
User Agent: ${navigator.userAgent}
`;

    try {
      if (window.api?.clipboard?.writeText) {
        await window.api.clipboard.writeText(text);
      } else {
        await navigator.clipboard.writeText(text);
      }
      addNotification({
        type: "info",
        alert: true,
        content: t("screens4_1.about.systemInfoCopied")
      });
    } catch (error) {
      console.error("Failed to copy to clipboard:", error);
      addNotification({
        type: "error",
        alert: true,
        content: t("screens4_1.about.systemInfoCopyError")
      });
    }
  }, [systemInfo, addNotification, t]);

  if (loading) {
    return (
      <FlexRow
        justify="center"
        align="center"
        sx={{
          padding: PADDING.section
        }}
      >
        <LoadingSpinner size="medium" />
      </FlexRow>
    );
  }

  if (error) {
    return (
      <Box sx={{ padding: PADDING.spacious }}>
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t("screens4_1.about.loadError"),
            errorText: error
          }}
        >
          {error}
        </ErrorBanner>
      </Box>
    );
  }

  return (
    <Box>
      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="application"
      >
        {t("screens4_1.about.application")}
      </Text>
      <div className="settings-section">
        <Card variant="outlined" padding="compact">
          <InfoRow label={t("screens4_1.about.version")} value={VERSION} />
          <InfoRow
            label={t("screens4_1.about.gitCommit")}
            value={GIT_COMMIT_HASH}
            copyable
            onCopySuccess={handleCopySuccess}
            onCopyError={handleCopyError}
          />
          <InfoRow label={t("screens4_1.about.build")} value={BUILD_NUMBER} />
          {systemInfo && (
            <>
              <InfoRow label="Electron" value={systemInfo.electronVersion} />
              <InfoRow label="Chrome" value={systemInfo.chromeVersion} />
              <InfoRow label="Node.js" value={systemInfo.nodeVersion} />
            </>
          )}
        </Card>
      </div>

      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="operating-system"
      >
        {t("screens4_1.about.operatingSystem")}
      </Text>
      <div className="settings-section">
        <Card variant="outlined" padding="compact">
          {systemInfo ? (
            <>
              <InfoRow label="OS" value={systemInfo.os} />
              <InfoRow label={t("screens4_1.about.version")} value={systemInfo.osVersion} />
              <InfoRow label={t("screens4_1.about.architecture")} value={systemInfo.arch} />
            </>
          ) : (
            <>
              <InfoRow label={t("screens4_1.about.platform")} value={navigator.platform} />
              <InfoRow label={t("screens4_1.about.userAgent")} value={navigator.userAgent} />
            </>
          )}
        </Card>
      </div>

      {systemInfo && !isProduction && (
        <>
          <Text
            size="big"
            component="h3"
            className="settings-heading"
            id="installation-paths"
          >
            {t("screens4_1.about.installationPaths")}
          </Text>
          <div className="settings-section">
            <Card variant="outlined" padding="compact">
              <InfoRow
                label={t("screens4_1.about.application")}
                value={systemInfo.installPath}
                copyable
                onCopySuccess={handleCopySuccess}
                onCopyError={handleCopyError}
              />
              <InfoRow
                label={t("screens4_1.about.condaEnvironment")}
                value={systemInfo.condaEnvPath}
                copyable
                onCopySuccess={handleCopySuccess}
                onCopyError={handleCopyError}
              />
              <InfoRow
                label={t("screens4_1.about.data")}
                value={systemInfo.dataPath}
                copyable
                onCopySuccess={handleCopySuccess}
                onCopyError={handleCopyError}
              />
              <InfoRow
                label={t("screens4_1.about.logs")}
                value={systemInfo.logsPath}
                copyable
                onCopySuccess={handleCopySuccess}
                onCopyError={handleCopyError}
              />
              <InfoRow
                label={t("screens4_1.about.npmPackages")}
                value={systemInfo.optionalNodePath}
                copyable
                onCopySuccess={handleCopySuccess}
                onCopyError={handleCopyError}
              />
            </Card>
          </div>
        </>
      )}

      {systemInfo && (
        <>
          <Text
            size="big"
            component="h3"
            className="settings-heading"
            id="features"
          >
            {t("screens4_1.about.featuresAndVersions")}
          </Text>
          <div className="settings-section">
            <Card variant="outlined" padding="compact">
              <InfoRow label="Python" value={systemInfo.pythonVersion} />
              <FeatureStatus
                label="CUDA (GPU)"
                available={systemInfo.cudaAvailable}
                version={systemInfo.cudaVersion}
              />
              <FeatureStatus
                label="Ollama"
                available={systemInfo.ollamaInstalled}
                version={systemInfo.ollamaVersion}
              />
            </Card>
          </div>
        </>
      )}

      <Box sx={{ marginTop: SPACING.xl, marginBottom: SPACING.xl }}>
        <EditorButton
          size="small"
          variant="outlined"
          color="inherit"
          startIcon={<ContentCopyIcon />}
          onClick={handleCopyAll}
        >
          {t("screens4_1.about.copySystemDetails", {
            defaultValue: "Copy system details"
          })}
        </EditorButton>
      </Box>

      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="links"
      >
        {t("screens4_1.about.links")}
      </Text>
      <div className="settings-section">
        <Card variant="outlined" padding="normal">
          <FlexColumn gap={GAP.normal}>
            <TextLink
              href="https://github.com/nodetool-ai/nodetool"
              external
              sx={aboutLinkSx}
            >
              {t("screens4_1.about.githubRepository")}
            </TextLink>
            <TextLink href={DISCORD_INVITE_URL} external sx={aboutLinkSx}>
              {t("screens4_1.about.discord")}
            </TextLink>
            <TextLink href="https://nodetool.ai" external sx={aboutLinkSx}>
              {t("screens4_1.about.website")}
            </TextLink>
            <TextLink href="https://nodetool.ai/privacy" external sx={aboutLinkSx}>
              {t("screens4_1.about.privacyPolicy")}
            </TextLink>
            <TextLink href="https://nodetool.ai/terms" external sx={aboutLinkSx}>
              {t("screens4_1.about.termsOfUse")}
            </TextLink>
          </FlexColumn>
        </Card>
      </div>
    </Box>
  );
});
AboutMenu.displayName = "AboutMenu";

export default memo(AboutMenu);
