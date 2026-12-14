import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutline";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutline";
import InstallDesktopOutlinedIcon from "@mui/icons-material/InstallDesktopOutlined";
import {
  Box,
  Caption,
  Card,
  CodeBlock,
  CollapsibleSection,
  CopyButton,
  EditorButton,
  FlexColumn,
  FlexRow,
  ICON_SIZE,
  LoadingSpinner,
  SectionHeader,
  SPACING,
  Text
} from "../ui_primitives";
import { useNotificationStore } from "../../stores/NotificationStore";
import AgentAccessSection from "./AgentAccessSection";
import ExternalMcpServersSection from "./ExternalMcpServersSection";
import { LocalAgentsSection } from "../onboarding/LocalAgentsDialog";
import { useLocalAgents } from "../onboarding/useLocalAgents";
import { trpcClient } from "../../trpc/client";

interface TargetStatus {
  target: string;
  label: string;
  installed: boolean;
  url: string | null;
  command: string | null;
  configPath: string | null;
}

interface McpStatusResponse {
  targets: TargetStatus[];
  defaultUrl: string;
  defaultLaunch: string;
}

/** Registers the stdio server from any terminal, with no global install. */
const TERMINAL_INSTALL =
  "npx -y --package=@nodetool-ai/cli nodetool mcp install";

type McpTarget = "claude" | "codex" | "opencode" | "antigravity";

async function fetchMcpStatus(): Promise<McpStatusResponse> {
  return trpcClient.mcpConfig.status.query();
}

async function installMcp(
  targets: string[]
): Promise<{ results: { target: string; label: string; success: boolean }[] }> {
  return trpcClient.mcpConfig.install.mutate({
    targets: targets as McpTarget[]
  });
}

async function uninstallMcp(
  targets: string[]
): Promise<{ results: { target: string; label: string; removed: boolean }[] }> {
  return trpcClient.mcpConfig.uninstall.mutate({
    targets: targets as McpTarget[]
  });
}

const MCPSettingsMenu = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  // Installing into a local client config only means something when the
  // server runs on this machine; on a shared host the procedure answers 503.
  // A failure is therefore an answer, not an error to retry or report.
  const { data, isLoading } = useQuery({
    queryKey: ["mcp-status"],
    queryFn: fetchMcpStatus,
    refetchOnWindowFocus: false,
    retry: false
  });
  const { agents: detectedLocalAgents } = useLocalAgents();
  const hasDetectedLocalAgents = detectedLocalAgents.length > 0;

  const installMutation = useMutation({
    mutationFn: installMcp,
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
      const ok = result.results.filter((r) => r.success);
      if (ok.length > 0) {
        addNotification({
          type: "success",
          alert: true,
          content: t("screens4_4.mcp.installed", {
            labels: ok.map((r) => r.label).join(", ")
          })
        });
      }
    },
    onError: (err) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("screens4_4.mcp.installFailed", { error: String(err) })
      });
    }
  });

  const uninstallMutation = useMutation({
    mutationFn: uninstallMcp,
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
      const ok = result.results.filter((r) => r.removed);
      if (ok.length > 0) {
        addNotification({
          type: "info",
          alert: true,
          content: t("screens4_4.mcp.removed", {
            labels: ok.map((r) => r.label).join(", ")
          })
        });
      }
    }
  });

  const handleInstallAll = useCallback(() => {
    const notInstalled =
      data?.targets.filter((t) => !t.installed).map((t) => t.target) ?? [];
    if (notInstalled.length > 0) {
      installMutation.mutate(notInstalled);
    }
  }, [data, installMutation]);

  const handleInstall = useCallback(
    (target: string) => {
      installMutation.mutate([target]);
    },
    [installMutation]
  );

  const handleUninstall = useCallback(
    (target: string) => {
      uninstallMutation.mutate([target]);
    },
    [uninstallMutation]
  );

  const allInstalled = data?.targets.every((t) => t.installed) ?? false;
  const busy = installMutation.isPending || uninstallMutation.isPending;

  // Claude Desktop installs the bundled `.mcpb` extension, which only the
  // desktop app can hand to the OS. Hidden in the browser/remote UI.
  const installBundle = window.api?.mcp?.installBundle;
  const [bundleBusy, setBundleBusy] = useState(false);

  const handleInstallBundle = useCallback(async () => {
    if (!installBundle) return;
    setBundleBusy(true);
    try {
      const result = await installBundle();
      if (!result.ok) {
        addNotification({
          type: "error",
          alert: true,
          content: result.error ?? t("screens4_4.mcp.bundleNotFound")
        });
      } else if (result.opened) {
        addNotification({
          type: "success",
          alert: true,
          content: t("screens4_4.mcp.openingBundle")
        });
      } else {
        addNotification({
          type: "info",
          alert: true,
          content: t("screens4_4.mcp.bundleRevealed")
        });
      }
    } catch (err) {
      addNotification({
        type: "error",
        alert: true,
        content: t("screens4_4.mcp.extensionInstallFailed", {
          error: String(err)
        })
      });
    } finally {
      setBundleBusy(false);
    }
  }, [installBundle, addNotification, t]);

  return (
    <FlexColumn gap={SPACING.xl} className="mcp-settings">
      <FlexColumn gap={SPACING.lg} className="settings-section">
        <Caption color="secondary">
          {t("screens4_4.mcp.descriptionLead")}{" "}
          <strong>{t("screens4_4.mcp.modelContextProtocol")}</strong>
          {t("screens4_4.mcp.descriptionTail")}
        </Caption>

        <LocalAgentsSection variant="embedded" />

        {isLoading && (
          <LoadingSpinner size="small" text={t("screens4_4.mcp.loading")} />
        )}

        {data && (() => {
          const machineInstallContent = (
            <FlexColumn gap={SPACING.lg}>
              <FlexRow align="flex-start" justify="space-between" gap={SPACING.md} wrap>
                {hasDetectedLocalAgents ? (
                  <Caption color="secondary">
                    {data.defaultLaunch.startsWith("http")
                      ? t("screens4_4.mcp.connectToServer")
                      : t("screens4_4.mcp.startNodeTool")}
                  </Caption>
                ) : (
                  <SectionHeader
                    size="small"
                    title={t("screens4_4.mcp.installOnMachine")}
                    subtitle={
                      data.defaultLaunch.startsWith("http")
                        ? t("screens4_4.mcp.connectToServer")
                        : t("screens4_4.mcp.startNodeTool")
                    }
                  />
                )}
                {!allInstalled && (
                  <EditorButton
                    variant={hasDetectedLocalAgents ? "outlined" : "contained"}
                    color={hasDetectedLocalAgents ? "inherit" : "primary"}
                    startIcon={<InstallDesktopOutlinedIcon />}
                    disabled={busy}
                    onClick={handleInstallAll}
                    sx={{ flexShrink: 0 }}
                  >
                    {t("screens4_4.mcp.installAll")}
                  </EditorButton>
                )}
              </FlexRow>

              <CodeBlock>{data.defaultLaunch}</CodeBlock>

              <FlexColumn gap={SPACING.md}>
                {data.targets.map((target, index) => (
                  <FlexRow
                    key={target.target}
                    align="center"
                    justify="space-between"
                    gap={SPACING.md}
                    wrap
                    sx={
                      index > 0
                        ? {
                            pt: SPACING.md,
                            borderTop: "1px solid",
                            borderColor: "divider"
                          }
                        : undefined
                    }
                  >
                    <FlexRow align="center" gap={SPACING.md} sx={{ flex: 1, minWidth: 0 }}>
                      {target.installed ? (
                        <CheckCircleOutlinedIcon
                          sx={{
                            color: theme.vars.palette.success.main,
                            fontSize: ICON_SIZE.md,
                            flexShrink: 0
                          }}
                        />
                      ) : (
                        <RadioButtonUncheckedIcon
                          sx={{
                            color: theme.vars.palette.text.disabled,
                            fontSize: ICON_SIZE.md,
                            flexShrink: 0
                          }}
                        />
                      )}
                      <FlexColumn gap={SPACING.micro} sx={{ minWidth: 0 }}>
                        <Text size="small" weight={500}>
                          {target.label}
                        </Text>
                        {target.installed && (target.command ?? target.url) && (
                          <Caption color="secondary" sx={{ wordBreak: "break-all" }}>
                            {target.command ?? target.url}
                          </Caption>
                        )}
                      </FlexColumn>
                    </FlexRow>
                    {target.installed ? (
                      <EditorButton
                        variant="outlined"
                        color="inherit"
                        density="compact"
                        startIcon={<RemoveCircleOutlineIcon />}
                        disabled={busy}
                        onClick={() => handleUninstall(target.target)}
                        sx={{ flexShrink: 0 }}
                      >
                        {t("screens4_4.mcp.remove")}
                      </EditorButton>
                    ) : (
                      <EditorButton
                        variant="outlined"
                        color="inherit"
                        density="compact"
                        startIcon={<AddCircleOutlineIcon />}
                        disabled={busy}
                        onClick={() => handleInstall(target.target)}
                        sx={{ flexShrink: 0 }}
                      >
                        {t("screens4_4.mcp.install")}
                      </EditorButton>
                    )}
                  </FlexRow>
                ))}
              </FlexColumn>
            </FlexColumn>
          );

          return (
            <Card variant="outlined" padding="comfortable">
              {hasDetectedLocalAgents ? (
                <CollapsibleSection
                  title={
                    <Text size="small" weight={500}>
                      {t("screens4_4.mcp.installOnMachine")}
                    </Text>
                  }
                  defaultOpen={false}
                  compact
                  iconPosition="end"
                  unmountOnExit
                >
                  <Box sx={{ pt: SPACING.md }}>{machineInstallContent}</Box>
                </CollapsibleSection>
              ) : (
                machineInstallContent
              )}
            </Card>
          );
        })()}

        <Card variant="outlined" padding="comfortable">
          <FlexColumn gap={SPACING.md}>
            <SectionHeader
              size="small"
              title={t("screens4_4.mcp.installFromTerminal")}
              subtitle={t("screens4_4.mcp.terminalDescription")}
            />
            <Caption color="secondary">{t("screens4_4.mcp.runThis")}</Caption>
            <FlexRow align="center" gap={SPACING.sm}>
              <CodeBlock sx={{ flex: 1 }}>{TERMINAL_INSTALL}</CodeBlock>
              <CopyButton
                value={TERMINAL_INSTALL}
                tooltip={t("screens4_4.mcp.copyCommand")}
              />
            </FlexRow>
          </FlexColumn>
        </Card>

        {installBundle && (
          <Card variant="outlined" padding="comfortable">
            <FlexColumn gap={SPACING.md}>
              <SectionHeader
                size="small"
                title={t("screens4_4.mcp.claudeDesktop")}
                subtitle={t("screens4_4.mcp.claudeDesktopDescription")}
              />
              <FlexRow justify="flex-start">
                <EditorButton
                  variant="outlined"
                  color="inherit"
                  startIcon={<InstallDesktopOutlinedIcon />}
                  loading={bundleBusy}
                  onClick={() => void handleInstallBundle()}
                >
                  {t("screens4_4.mcp.installExtension")}
                </EditorButton>
              </FlexRow>
            </FlexColumn>
          </Card>
        )}
      </FlexColumn>

      <AgentAccessSection />

      <ExternalMcpServersSection />
    </FlexColumn>
  );
};

export default memo(MCPSettingsMenu);
