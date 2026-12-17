import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import WarningAmberOutlinedIcon from "@mui/icons-material/WarningAmberOutlined";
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
  fetchExtensionPairInfo,
  resolveExtensionVersionMismatch,
  tryPairChromeExtension,
  useExtensionPairInfo,
  useExtensionStatus,
  useInstallExtensionHost,
  useInvalidateExtensionStatus,
  type ExtensionPairInfo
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

async function openPairingPage(pairUrl: string): Promise<void> {
  if (window.api?.shell?.openExternal) {
    await window.api.shell.openExternal(pairUrl);
    return;
  }
  window.open(pairUrl, "_blank", "noopener");
}

const BrowserExtensionSettingsMenu = () => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const { status: data, isLoading } = useExtensionStatus();
  const host = useInstallExtensionHost();
  const invalidateStatus = useInvalidateExtensionStatus();

  const [isPairing, setIsPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [manualPairingOpen, setManualPairingOpen] = useState(false);
  const [fetchedPairInfo, setFetchedPairInfo] =
    useState<ExtensionPairInfo | null>(null);

  const manualPairQuery = useExtensionPairInfo(
    manualPairingOpen && !fetchedPairInfo
  );
  const pairInfo = fetchedPairInfo ?? manualPairQuery.pairInfo ?? null;

  const connected = data?.connected ?? false;
  const connectedVersion = data?.connectedVersion ?? null;
  const bundledVersion = data?.bundledVersion ?? null;
  const transport = data?.transport ?? null;
  const mismatch = resolveExtensionVersionMismatch(data);
  const hasMismatch = mismatch !== null;
  const isOutdatedOrLegacy = mismatch === "outdated" || mismatch === "legacy";
  const isAhead = mismatch === "ahead";
  const isHostOutdated = mismatch === "host_outdated";
  const distPath = data?.distPath ?? "";
  const distExists = data?.distExists ?? false;
  const canReveal = Boolean(distExists && window.api?.showItemInFolder);
  const downloadUrl = `${BASE_URL}/api/extension/download`;
  const showLegacyBridgeRepair = transport === "native" || isHostOutdated;
  const highlightConnect = !connected || isHostOutdated;
  const highlightDownload =
    !highlightConnect && (isOutdatedOrLegacy || isAhead);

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

  const handleConnectExtension = useCallback(async () => {
    setIsPairing(true);
    setPairError(null);
    try {
      const info = pairInfo ?? (await fetchExtensionPairInfo());
      setFetchedPairInfo(info);
      const direct = await tryPairChromeExtension(info);
      if (direct.paired) {
        await invalidateStatus();
        addNotification({
          type: "success",
          alert: true,
          content: t("screens4_1.browserExtension.pairedSuccess", {
            defaultValue: "Chrome extension connected."
          })
        });
        return;
      }
      await openPairingPage(info.pairUrl);
      addNotification({
        type: "info",
        alert: true,
        content: t("screens4_1.browserExtension.pairPageOpened", {
          defaultValue: "Opened Chrome to finish connecting the extension."
        })
      });
    } catch (error) {
      setPairError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsPairing(false);
    }
  }, [addNotification, invalidateStatus, pairInfo, t]);

  const setupSteps = useMemo(() => {
    const steps: string[] = [];
    if (isHostOutdated) {
      steps.push(
        t("screens4_1.browserExtension.hostOutdatedSteps.upgradeOrRepair", {
          defaultValue:
            "Update to the bundled extension (or use Repair native bridge under Developer details below)."
        }),
        t("screens4_1.browserExtension.updateSteps.openExtensions", {
          defaultValue: "Open chrome://extensions in Chrome."
        }),
        t("screens4_1.browserExtension.hostOutdatedSteps.reloadAndConnect", {
          defaultValue:
            "Click the reload icon on the NodeTool extension, then click “Connect extension” below."
        })
      );
      return steps;
    }
    if (isOutdatedOrLegacy || isAhead) {
      if (isAhead) {
        steps.push(
          t("screens4_1.browserExtension.aheadSteps.choose", {
            defaultValue:
              "Update NodeTool to match your Chrome extension, or load the extension bundled with this NodeTool version below."
          })
        );
      }
      if (canReveal) {
        steps.push(
          t("screens4_1.browserExtension.updateSteps.downloadOrReveal", {
            defaultValue:
              "Download and unzip the updated extension, or use Reveal build folder under Developer details below."
          })
        );
      } else if (distExists) {
        steps.push(
          t("screens4_1.browserExtension.updateSteps.downloadOrCopyPath", {
            defaultValue:
              "Download and unzip the updated extension, or copy the local build path under Developer details below."
          })
        );
      } else {
        steps.push(
          t("screens4_1.browserExtension.updateSteps.downloadOnly", {
            defaultValue: "Download and unzip the updated extension."
          })
        );
      }
      steps.push(
        t("screens4_1.browserExtension.updateSteps.openExtensions", {
          defaultValue: "Open chrome://extensions in Chrome."
        }),
        isAhead
          ? t("screens4_1.browserExtension.aheadSteps.replace", {
              defaultValue:
                "Remove the newer extension entry and click “Load unpacked” to select the matching folder."
            })
          : t("screens4_1.browserExtension.updateSteps.reloadOrReplace", {
              defaultValue:
                "Click the reload icon on the NodeTool extension if you replaced the folder in place, or remove the old entry and click “Load unpacked” to select the new folder."
            })
      );
      if (isOutdatedOrLegacy && (transport === "native" || mismatch === "legacy")) {
        steps.push(
          t("screens4_1.browserExtension.wsSteps.pairAfterUpgrade", {
            defaultValue:
              "Click “Connect extension” below after reloading to pair over the direct local bridge."
          })
        );
      }
      return steps;
    }
    if (canReveal) {
      steps.push(
        t("screens4_1.browserExtension.wsSteps.installOrReveal", {
          defaultValue:
            "Download and unzip the extension (or open the bundled folder under Developer details), then load it unpacked in chrome://extensions with Developer mode on."
        })
      );
    } else if (distExists) {
      steps.push(
        t("screens4_1.browserExtension.wsSteps.installOrCopyPath", {
          defaultValue:
            "Download and unzip the extension (or copy the local build path under Developer details), then load it unpacked in chrome://extensions with Developer mode on."
        })
      );
    } else {
      steps.push(
        t("screens4_1.browserExtension.wsSteps.installOnly", {
          defaultValue:
            "Download and unzip the extension, then load it unpacked in chrome://extensions with Developer mode on."
        })
      );
    }
    steps.push(
      t("screens4_1.browserExtension.wsSteps.connect", {
        defaultValue:
          "Click “Connect extension” below to pair Chrome with this NodeTool server in one click."
      }),
      t("screens4_1.browserExtension.wsSteps.attach", {
        defaultValue:
          "Open a site to automate, click the NodeTool extension, and attach a tab when needed."
      })
    );
    return steps;
  }, [
    canReveal,
    distExists,
    isAhead,
    isHostOutdated,
    isOutdatedOrLegacy,
    mismatch,
    t,
    transport
  ]);

  const setupActions = (
    <FlexRow gap={SPACING.sm} wrap>
      <EditorButton
        variant={highlightConnect ? "contained" : "outlined"}
        color={highlightConnect ? "primary" : "inherit"}
        startIcon={<LinkOutlinedIcon />}
        loading={isPairing}
        onClick={() => void handleConnectExtension()}
      >
        {t("screens4_1.browserExtension.connectExtension", {
          defaultValue: "Connect extension"
        })}
      </EditorButton>
      <EditorButton
        variant={highlightDownload ? "contained" : "outlined"}
        color={highlightDownload ? "primary" : "inherit"}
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

  const statusLabel = isLoading
    ? t("screens4_1.browserExtension.checking")
    : isOutdatedOrLegacy
      ? t("screens4_1.browserExtension.updateAvailable", {
          defaultValue: "Update available"
        })
      : isAhead
        ? t("screens4_1.browserExtension.versionMismatch", {
            defaultValue: "Version mismatch"
          })
        : isHostOutdated
          ? t("screens4_1.browserExtension.reconnectRequired", {
              defaultValue: "Reconnect required"
            })
          : connected
            ? t("screens4_1.browserExtension.connected")
            : t("screens4_1.browserExtension.notConnected");

  const statusHint = (() => {
    if (isHostOutdated) {
      return t("screens4_1.browserExtension.hostOutdatedHint", {
        defaultValue: "Browser bridge is running an older host process"
      });
    }
    if (isAhead) {
      return connectedVersion && bundledVersion
        ? t("screens4_1.browserExtension.aheadHint", {
            current: connectedVersion,
            latest: bundledVersion,
            defaultValue:
              "Extension v{{current}} is newer than this NodeTool build (v{{latest}})"
          })
        : t("screens4_1.browserExtension.aheadGenericHint", {
            defaultValue:
              "The connected extension is newer than this NodeTool build."
          });
    }
    if (isOutdatedOrLegacy) {
      if (connectedVersion && bundledVersion) {
        return t("screens4_1.browserExtension.updateAvailableHint", {
          current: connectedVersion,
          latest: bundledVersion,
          defaultValue:
            "Extension v{{current}} connected · v{{latest}} is available"
        });
      }
      if (bundledVersion) {
        return t("screens4_1.browserExtension.updateAvailableLegacyHint", {
          latest: bundledVersion,
          defaultValue: "Older extension connected · v{{latest}} is available"
        });
      }
      return t("screens4_1.browserExtension.updateAvailableGenericHint", {
        defaultValue: "A newer version of the NodeTool extension is available."
      });
    }
    if (connected) {
      return connectedVersion
        ? t("screens4_1.browserExtension.connectedHintWithVersion", {
            version: connectedVersion,
            defaultValue:
              "Connected to Chrome (v{{version}}). Click the NodeTool extension on any tab to attach it."
          })
        : t("screens4_1.browserExtension.connectedHint", {
            defaultValue:
              "Connected to Chrome. Click the NodeTool extension on any tab to attach it."
          });
    }
    return t("screens4_1.browserExtension.wsInstallHint", {
      defaultValue:
        "Install the extension in Chrome, then click Connect extension below."
    });
  })();

  const manualPairingError = pairError ?? manualPairQuery.error;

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
          : t("screens4_1.browserExtension.wsDescription", {
              defaultValue:
                "The NodeTool browser extension lets the Live Browser Agent drive your logged-in Chrome tabs for media generation, saving results as assets, and uploading assets into pages. Install the extension once, then click Connect extension."
            })}
      </Caption>

      <Card variant="outlined" padding="comfortable">
        <FlexColumn gap={SPACING.lg}>
          <FlexRow gap={SPACING.md} align="center" wrap>
            <Chip
              icon={
                hasMismatch ? (
                  <WarningAmberOutlinedIcon fontSize="small" />
                ) : connected ? (
                  <CheckCircleOutlinedIcon fontSize="small" />
                ) : (
                  <RadioButtonUncheckedIcon fontSize="small" />
                )
              }
              label={statusLabel}
              color={
                hasMismatch ? "warning" : connected ? "success" : "default"
              }
            />
            {!isLoading && <Caption color="secondary">{statusHint}</Caption>}
          </FlexRow>

          {pairError && (
            <ErrorBanner
              hideExtensionLink
              report={{
                source: "operation-failure",
                summary: t("screens4_1.browserExtension.pairFailed", {
                  defaultValue: "Could not pair browser extension"
                }),
                errorText: pairError
              }}
            >
              {pairError}
            </ErrorBanner>
          )}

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

          {connected && !hasMismatch ? (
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

          <CollapsibleSection
            title={
              <Caption color="secondary">
                {t("screens4_1.browserExtension.manualPairingHeading", {
                  defaultValue: "Manual pairing"
                })}
              </Caption>
            }
            open={manualPairingOpen}
            onToggle={setManualPairingOpen}
            compact
            iconPosition="end"
            unmountOnExit
          >
            <FlexColumn gap={SPACING.md} sx={{ pt: SPACING.md }}>
              <Caption color="secondary">
                {t("screens4_1.browserExtension.manualPairingHint", {
                  defaultValue:
                    "Paste these into the extension popup under Connection settings if one-click pairing cannot reach Chrome."
                })}
              </Caption>
              {manualPairQuery.isLoading && !pairInfo && (
                <Caption color="secondary">
                  {t("screens4_1.browserExtension.checking")}
                </Caption>
              )}
              {!pairInfo && manualPairingError && !pairError && (
                <ErrorBanner
                  hideExtensionLink
                  report={{
                    source: "operation-failure",
                    summary: t("screens4_1.browserExtension.pairFailed", {
                      defaultValue: "Could not pair browser extension"
                    }),
                    errorText: manualPairingError
                  }}
                >
                  {manualPairingError}
                </ErrorBanner>
              )}
              {pairInfo && (
                <FlexColumn gap={SPACING.sm}>
                  <FlexRow gap={SPACING.sm} align="center" wrap>
                    <Caption color="secondary">
                      {t("screens4_1.browserExtension.serverUrlLabel", {
                        defaultValue: "Server URL"
                      })}
                    </Caption>
                    <EditorButton
                      variant="outlined"
                      color="inherit"
                      size="small"
                      startIcon={<ContentCopyOutlinedIcon />}
                      onClick={() =>
                        void handleCopy(
                          pairInfo.wsUrl,
                          t("screens4_1.browserExtension.serverUrlLabel", {
                            defaultValue: "Server URL"
                          })
                        )
                      }
                    >
                      {t("screens4_1.browserExtension.copyServerUrl", {
                        defaultValue: "Copy server URL"
                      })}
                    </EditorButton>
                  </FlexRow>
                  <CodeBlock>{pairInfo.wsUrl}</CodeBlock>

                  <FlexRow gap={SPACING.sm} align="center" wrap>
                    <Caption color="secondary">
                      {t("screens4_1.browserExtension.pairingTokenLabel", {
                        defaultValue: "Pairing token"
                      })}
                    </Caption>
                    <EditorButton
                      variant="outlined"
                      color="inherit"
                      size="small"
                      startIcon={<ContentCopyOutlinedIcon />}
                      onClick={() =>
                        void handleCopy(
                          pairInfo.token,
                          t("screens4_1.browserExtension.pairingTokenLabel", {
                            defaultValue: "Pairing token"
                          })
                        )
                      }
                    >
                      {t("screens4_1.browserExtension.copyPairingToken", {
                        defaultValue: "Copy pairing token"
                      })}
                    </EditorButton>
                  </FlexRow>
                  <CodeBlock>{pairInfo.token}</CodeBlock>
                </FlexColumn>
              )}
            </FlexColumn>
          </CollapsibleSection>

          {(distExists || showLegacyBridgeRepair) && (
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
              <FlexColumn gap={SPACING.md} sx={{ pt: SPACING.md }}>
                {distExists && (
                  <FlexColumn gap={SPACING.sm}>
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
                )}

                {showLegacyBridgeRepair && (
                  <FlexColumn gap={SPACING.sm}>
                    <Caption color="secondary">
                      {t("screens4_1.browserExtension.legacyBridgeHint", {
                        defaultValue:
                          "Legacy native messaging bridge (only needed for pre-3.0 extensions)."
                      })}
                    </Caption>
                    <FlexRow gap={SPACING.sm} wrap>
                      <EditorButton
                        variant="outlined"
                        color="inherit"
                        startIcon={<LinkOutlinedIcon />}
                        loading={host.isInstalling}
                        onClick={() => host.install()}
                      >
                        {t("screens4_1.browserExtension.repairNativeBridge", {
                          defaultValue: "Repair native bridge"
                        })}
                      </EditorButton>
                    </FlexRow>
                  </FlexColumn>
                )}
              </FlexColumn>
            </CollapsibleSection>
          )}
        </FlexColumn>
      </Card>
    </FlexColumn>
  );
};

export default memo(BrowserExtensionSettingsMenu);
