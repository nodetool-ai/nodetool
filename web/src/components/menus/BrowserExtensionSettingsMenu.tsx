import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import FolderOpenOutlinedIcon from "@mui/icons-material/FolderOpenOutlined";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import LinkOutlinedIcon from "@mui/icons-material/LinkOutlined";
import ErrorBanner from "../support/ErrorBanner";
import {
  Box,
  Caption,
  Card,
  Chip,
  CodeBlock,
  CollapsibleSection,
  EditorButton,
  FlexColumn,
  FlexRow,
  SPACING,
  Text
} from "../ui_primitives";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  useExtensionStatus,
  useInstallExtensionHost
} from "../../serverState/useExtensionStatus";
import { BASE_URL } from "../../stores/BASE_URL";

const CHROME_EXTENSIONS_URL = "chrome://extensions";

async function copyText(text: string): Promise<void> {
  if (window.api?.clipboard?.writeText) {
    await window.api.clipboard.writeText(text);
    return;
  }
  await navigator.clipboard.writeText(text);
}

const BrowserExtensionSettingsMenu = () => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const { status: data, isLoading } = useExtensionStatus();
  const host = useInstallExtensionHost();

  const connected = data?.connected ?? false;
  const distPath = data?.distPath ?? "";
  const distExists = data?.distExists ?? false;
  const canReveal = Boolean(distExists && window.api?.showItemInFolder);
  const downloadUrl = `${BASE_URL}/api/extension/download`;
  const needsHostInstall = !isLoading && !data?.hostInstalled;

  const handleReveal = useCallback(() => {
    if (distPath && window.api?.showItemInFolder) {
      void window.api.showItemInFolder(distPath);
    }
  }, [distPath]);

  const handleCopy = useCallback(
    async (text: string, what: string) => {
      try {
        await copyText(text);
        addNotification({
          type: "success",
          alert: true,
          content: t("screens4_1.browserExtension.copied", { item: what })
        });
      } catch {
        addNotification({
          type: "error",
          alert: true,
          content: t("screens4_1.browserExtension.copyError", { item: what })
        });
      }
    },
    [addNotification, t]
  );

  const setupSteps = useMemo(() => {
    const steps: string[] = [];
    if (needsHostInstall) {
      steps.push(
        t("screens4_1.browserExtension.steps.1", {
          defaultValue:
            "Click “Connect to Chrome” below once, so Chrome can start NodeTool’s browser bridge."
        })
      );
    }
    if (canReveal) {
      steps.push(
        t("screens4_1.browserExtension.steps.downloadOrReveal", {
          defaultValue:
            "Download and unzip the extension, or use Reveal build folder under Developer details below."
        })
      );
    } else if (distExists) {
      steps.push(
        t("screens4_1.browserExtension.steps.downloadOrCopyPath", {
          defaultValue:
            "Download and unzip the extension, or copy the local build path under Developer details below."
        })
      );
    } else {
      steps.push(
        t("screens4_1.browserExtension.steps.downloadOnly", {
          defaultValue: "Download and unzip the extension."
        })
      );
    }
    steps.push(
      t("screens4_1.browserExtension.steps.3", {
        defaultValue:
          "Open chrome://extensions in the Chrome you use for the target sites."
      }),
      t("screens4_1.browserExtension.steps.4", {
        defaultValue: "Enable “Developer mode” (top-right)."
      }),
      t("screens4_1.browserExtension.steps.5", {
        defaultValue: "Click “Load unpacked” and select the extension folder."
      }),
      t("screens4_1.browserExtension.steps.6", {
        defaultValue:
          "Open a site to automate, click the NodeTool extension, and press “Attach to this tab”."
      })
    );
    return steps;
  }, [canReveal, distExists, needsHostInstall, t]);

  const setupActions = (
    <FlexRow gap={SPACING.sm} wrap>
      {needsHostInstall && (
        <EditorButton
          variant="contained"
          color="primary"
          startIcon={<LinkOutlinedIcon />}
          loading={host.isInstalling}
          onClick={() => host.install()}
        >
          {t("screens4_1.browserExtension.connectToChrome")}
        </EditorButton>
      )}
      <EditorButton
        variant={!connected && !needsHostInstall ? "contained" : "outlined"}
        color={!connected && !needsHostInstall ? "primary" : "inherit"}
        startIcon={<DownloadOutlinedIcon />}
        onClick={() => window.open(downloadUrl, "_blank")}
      >
        {t("screens4_1.browserExtension.downloadExtension")}
      </EditorButton>
      <EditorButton
        variant="outlined"
        color="inherit"
        startIcon={<ContentCopyOutlinedIcon />}
        onClick={() =>
          void handleCopy(CHROME_EXTENSIONS_URL, CHROME_EXTENSIONS_URL)
        }
      >
        {t("screens4_1.browserExtension.copyExtensionsUrl")}
      </EditorButton>
    </FlexRow>
  );

  const setupContent = (
    <FlexColumn gap={SPACING.lg}>
      <FlexColumn gap={SPACING.sm}>
        {setupSteps.map((step, i) => (
          <Text key={step} size="small">
            {i + 1}. {step}
          </Text>
        ))}
      </FlexColumn>
      {setupActions}
    </FlexColumn>
  );

  return (
    <FlexColumn
      gap={SPACING.lg}
      className="settings-section browser-extension-settings"
    >
      <Caption color="secondary">
        {connected
          ? t("screens4_1.browserExtension.connectedDescription", {
              defaultValue:
                "The NodeTool browser extension lets the Live Browser Agent drive your logged-in Chrome tabs, save results as assets, and upload assets into pages."
            })
          : t("screens4_1.browserExtension.description", {
              defaultValue:
                "The NodeTool browser extension lets the Live Browser Agent drive your own logged-in Chrome, automating media-generation sites, saving results as assets, and uploading assets into pages. Chrome cannot install it for you, so load it unpacked once with the steps below."
            })}
      </Caption>

      <Card variant="outlined" padding="comfortable">
        <FlexColumn gap={SPACING.lg}>
          <FlexRow gap={SPACING.md} align="center" wrap>
            <Chip
              icon={
                connected ? (
                  <CheckCircleOutlinedIcon fontSize="small" />
                ) : (
                  <RadioButtonUncheckedIcon fontSize="small" />
                )
              }
              label={
                isLoading
                  ? t("screens4_1.browserExtension.checking")
                  : connected
                    ? t("screens4_1.browserExtension.connected")
                    : t("screens4_1.browserExtension.notConnected")
              }
              color={connected ? "success" : "default"}
            />
            {!isLoading && (
              <Caption color="secondary">
                {connected
                  ? t("screens4_1.browserExtension.connectedHint", {
                      defaultValue:
                        "Connected to Chrome. Click the NodeTool extension on any tab to attach it."
                    })
                  : t("screens4_1.browserExtension.installHint")}
              </Caption>
            )}
          </FlexRow>

          {host.error && (
            <ErrorBanner
              hideExtensionLink
              report={{
                source: "operation-failure",
                summary: t("screens4_1.browserExtension.registrationFailed"),
                errorText: host.error
              }}
            >
              {host.error}
            </ErrorBanner>
          )}

          {connected ? (
            <CollapsibleSection
              title={
                <Text size="small">
                  {t("screens4_1.browserExtension.setupStepsHeading", {
                    defaultValue: "Setup & reinstall steps"
                  })}
                </Text>
              }
              defaultOpen={false}
              compact
              iconPosition="end"
              unmountOnExit
            >
              <Box sx={{ pt: SPACING.md }}>{setupContent}</Box>
            </CollapsibleSection>
          ) : (
            setupContent
          )}

          {distExists && (
            <CollapsibleSection
              title={
                <Caption color="secondary">
                  {t("screens4_1.browserExtension.developerDetails", {
                    defaultValue: "Developer details"
                  })}
                </Caption>
              }
              defaultOpen={false}
              compact
              iconPosition="end"
              unmountOnExit
            >
              <FlexColumn gap={SPACING.sm} sx={{ pt: SPACING.md }}>
                <FlexRow gap={SPACING.sm} wrap>
                  {canReveal ? (
                    <EditorButton
                      variant="outlined"
                      color="inherit"
                      startIcon={<FolderOpenOutlinedIcon />}
                      onClick={handleReveal}
                    >
                      {t("screens4_1.browserExtension.revealBuildFolder")}
                    </EditorButton>
                  ) : (
                    <EditorButton
                      variant="outlined"
                      color="inherit"
                      startIcon={<ContentCopyOutlinedIcon />}
                      onClick={() =>
                        void handleCopy(
                          distPath,
                          t("screens4_1.browserExtension.buildPath")
                        )
                      }
                    >
                      {t("screens4_1.browserExtension.copyBuildPath")}
                    </EditorButton>
                  )}
                </FlexRow>
                <CodeBlock>{distPath}</CodeBlock>
              </FlexColumn>
            </CollapsibleSection>
          )}
        </FlexColumn>
      </Card>
    </FlexColumn>
  );
};

export default memo(BrowserExtensionSettingsMenu);
