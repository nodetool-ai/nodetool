/**
 * Unified UI for connecting local coding agents (Claude Code, Codex,
 * Antigravity) to NodeTool via MCP and using them in NodeTool chat.
 *
 * Shared by:
 * - `LocalAgentsDialog` (opened from Home's `Set up` menu)
 * - `MCPSettingsMenu` (Settings -> Agents & tools -> MCP integration)
 *
 * Reuses `AgentRow` and `useLocalAgents` so both entry points share one
 * detection, one-click connect, chat model selection, and ChatGPT sign-in flow.
 */

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import ErrorBanner from "../support/ErrorBanner";
import { openSettingsTab } from "../workspace/openPageTab";
import {
  BORDER_RADIUS,
  Caption,
  Card,
  Code,
  CopyButton,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  LoadingSpinner,
  PADDING,
  SPACING,
  Text
} from "../ui_primitives";
import { AgentRow, joinLabels } from "./LocalAgentsCard";
import {
  useAgentChatModels,
  useLocalAgents,
  type LocalAgent
} from "./useLocalAgents";

/** Registers the stdio MCP server from any terminal with no global install. */
const TERMINAL_INSTALL_COMMAND =
  "npx -y --package=@nodetool-ai/cli nodetool mcp install";

export interface LocalAgentsSectionProps {
  /**
   * `"dialog"` renders a terminal fallback when zero local agents are detected.
   * `"embedded"` renders inside Settings -> MCP integration and returns `null`
   * when no local coding agents are detected (Settings already shows its own
   * full terminal & client cards below).
   */
  variant?: "dialog" | "embedded";
}

export const LocalAgentsSection: React.FC<LocalAgentsSectionProps> = memo(
  ({ variant = "dialog" }) => {
    const { t, i18n } = useTranslation();
    const { agents, isLoading, connect, connecting } = useLocalAgents();
    const targets = useMemo(() => agents.map((agent) => agent.target), [agents]);
    const chatModels = useAgentChatModels(targets);
    const [justConnected, setJustConnected] = useState<LocalAgent[] | null>(
      null
    );
    const [error, setError] = useState<string | null>(null);

    const pending = useMemo(
      () => agents.filter((agent) => !agent.connected),
      [agents]
    );

    const handleConnect = useCallback(async () => {
      setError(null);
      try {
        setJustConnected(await connect(pending.map((agent) => agent.target)));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }, [connect, pending]);

    const examplePrompt = t("localAgents.examplePrompt");

    if (variant === "embedded") {
      if (isLoading || agents.length === 0) {
        return null;
      }
      return (
        <Card variant="outlined" padding="comfortable">
          <FlexColumn gap={SPACING.lg}>
            <FlexColumn gap={GAP.micro}>
              <Text size="small" weight={500}>
                {t("localAgents.heading", {
                  agents: joinLabels(agents, i18n.language)
                })}
              </Text>
              <Caption color="secondary">{t("localAgents.description")}</Caption>
            </FlexColumn>

            <FlexColumn
              component="ul"
              gap={GAP.comfortable}
              sx={{ m: 0, p: 0 }}
            >
              {agents.map((agent) => (
                <AgentRow
                  key={agent.target}
                  agent={agent}
                  chat={chatModels[agent.target]}
                />
              ))}
            </FlexColumn>

            {error !== null && (
              <ErrorBanner
                compact
                report={{
                  source: "operation-failure",
                  summary: t("localAgents.connectFailed"),
                  errorText: error
                }}
                onRetry={() => void handleConnect()}
              >
                {t("localAgents.connectFailed")}
              </ErrorBanner>
            )}

            {justConnected !== null ? (
              <FlexColumn gap={GAP.compact}>
                <Text size="small">
                  {t("localAgents.connectedHeading", {
                    agents: joinLabels(justConnected, i18n.language)
                  })}
                </Text>
                <Caption color="secondary">
                  {t("localAgents.nextStep", {
                    agents: joinLabels(justConnected, i18n.language)
                  })}
                </Caption>
                <FlexRow align="center" gap={GAP.compact}>
                  <Text component="q" sx={{ flex: 1, minWidth: 0 }}>
                    {examplePrompt}
                  </Text>
                  <CopyButton
                    value={examplePrompt}
                    tooltip={t("localAgents.copyPrompt")}
                  />
                </FlexRow>
              </FlexColumn>
            ) : (
              pending.length > 0 && (
                <FlexColumn gap={GAP.compact} align="flex-start">
                  <EditorButton
                    variant="contained"
                    loading={connecting}
                    onClick={() => void handleConnect()}
                  >
                    {t("localAgents.connect", {
                      agents: joinLabels(pending, i18n.language)
                    })}
                  </EditorButton>
                  <Caption color="secondary">
                    {t("localAgents.connectHint")}
                  </Caption>
                </FlexColumn>
              )
            )}
          </FlexColumn>
        </Card>
      );
    }

    return (
      <FlexColumn gap={SPACING.xl}>
        {isLoading ? (
          <LoadingSpinner size="small" text={t("screens4_4.mcp.loading")} />
        ) : agents.length > 0 ? (
          <>
            <FlexColumn gap={GAP.micro}>
              <Text size="small">
                {t("localAgents.heading", {
                  agents: joinLabels(agents, i18n.language)
                })}
              </Text>
              <Caption color="secondary">{t("localAgents.description")}</Caption>
            </FlexColumn>

            <FlexColumn
              component="ul"
              gap={GAP.comfortable}
              sx={{
                m: 0,
                p: PADDING.comfortable,
                border: "1px solid",
                borderColor: "divider",
                borderRadius: BORDER_RADIUS.lg
              }}
            >
              {agents.map((agent) => (
                <AgentRow
                  key={agent.target}
                  agent={agent}
                  chat={chatModels[agent.target]}
                />
              ))}
            </FlexColumn>

            {error !== null && (
              <ErrorBanner
                compact
                report={{
                  source: "operation-failure",
                  summary: t("localAgents.connectFailed"),
                  errorText: error
                }}
                onRetry={() => void handleConnect()}
              >
                {t("localAgents.connectFailed")}
              </ErrorBanner>
            )}

            {justConnected !== null ? (
              <FlexColumn gap={GAP.compact}>
                <Text size="small">
                  {t("localAgents.connectedHeading", {
                    agents: joinLabels(justConnected, i18n.language)
                  })}
                </Text>
                <Caption color="secondary">
                  {t("localAgents.nextStep", {
                    agents: joinLabels(justConnected, i18n.language)
                  })}
                </Caption>
                <FlexRow align="center" gap={GAP.compact}>
                  <Text component="q" sx={{ flex: 1, minWidth: 0 }}>
                    {examplePrompt}
                  </Text>
                  <CopyButton
                    value={examplePrompt}
                    tooltip={t("localAgents.copyPrompt")}
                  />
                </FlexRow>
              </FlexColumn>
            ) : (
              pending.length > 0 && (
                <FlexColumn gap={GAP.compact} align="flex-start">
                  <EditorButton
                    variant="contained"
                    loading={connecting}
                    onClick={() => void handleConnect()}
                  >
                    {t("localAgents.connect", {
                      agents: joinLabels(pending, i18n.language)
                    })}
                  </EditorButton>
                  <Caption color="secondary">
                    {t("localAgents.connectHint")}
                  </Caption>
                </FlexColumn>
              )
            )}
          </>
        ) : (
          <>
            <Text color="secondary">
              {t("screens4_4.mcp.descriptionLead")}{" "}
              {t("screens4_4.mcp.modelContextProtocol")}
              {t("screens4_4.mcp.descriptionTail")}
            </Text>

            <FlexColumn
              gap={GAP.compact}
              sx={{
                p: PADDING.comfortable,
                border: "1px solid",
                borderColor: "divider",
                borderRadius: BORDER_RADIUS.lg
              }}
            >
              <Text size="small">
                {t("screens4_4.mcp.installFromTerminal")}
              </Text>
              <Caption color="secondary">
                {t("screens4_4.mcp.terminalDescription")}
              </Caption>
              <FlexRow align="center" gap={GAP.compact}>
                <Code sx={{ flex: 1, minWidth: 0 }}>
                  {TERMINAL_INSTALL_COMMAND}
                </Code>
                <CopyButton
                  value={TERMINAL_INSTALL_COMMAND}
                  tooltip={t("screens4_4.mcp.copyCommand")}
                />
              </FlexRow>
            </FlexColumn>
          </>
        )}
      </FlexColumn>
    );
  }
);
LocalAgentsSection.displayName = "LocalAgentsSection";

export interface LocalAgentsDialogProps {
  open: boolean;
  onClose: () => void;
}

const OpenLocalAgentsDialog: React.FC<{ onClose: () => void }> = ({
  onClose
}) => {
  const { t } = useTranslation();

  const handleOpenSettings = useCallback(() => {
    onClose();
    openSettingsTab("agents", "mcp-integration");
  }, [onClose]);

  const title = t("localAgents.menuLabel", {
    defaultValue: "Use NodeTool from Claude Code or Codex"
  });

  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      title={title}
      actions={
        <>
          <EditorButton
            variant="text"
            color="inherit"
            density="normal"
            onClick={handleOpenSettings}
            sx={{ mr: "auto" }}
          >
            {t("batch2_7.providerOnboarding.setUpInSettings")}
          </EditorButton>
          <EditorButton variant="contained" density="normal" onClick={onClose}>
            {t("localAgents.done")}
          </EditorButton>
        </>
      }
    >
      <LocalAgentsSection variant="dialog" />
    </Dialog>
  );
};

const LocalAgentsDialog: React.FC<LocalAgentsDialogProps> = ({
  open,
  onClose
}) => {
  // Run local-agent and chat-model queries only while the dialog is open.
  return open ? <OpenLocalAgentsDialog onClose={onClose} /> : null;
};

export default memo(LocalAgentsDialog);
