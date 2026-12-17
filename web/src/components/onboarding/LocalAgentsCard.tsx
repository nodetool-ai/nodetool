/**
 * Home card that sets up the coding agents installed on this machine, Claude
 * Code, Codex and Antigravity, to work with NodeTool both ways:
 *
 * - Chat: each agent's provider runs it inside NodeTool. "Chat with …" picks
 *   its model for the home composer. Codex first needs a ChatGPT sign-in,
 *   which the row starts with the same flow as Settings → Providers.
 * - Terminal: one click writes the NodeTool MCP entry into each agent's own
 *   config, the entry `nodetool mcp install` writes. The agent then reaches
 *   NodeTool through `execute_code` and the `nodetool.*` object model. After
 *   the write the card says to restart the agent and offers two prompts to
 *   copy: a first request, and one that has the agent author a workflow as a
 *   TypeScript file (`nodetool workflows init`, `tsc`, `nodetool dsl push`).
 *
 * It appears while an installed agent is not connected over MCP or its
 * provider still needs a sign-in. Hidden on a hosted server, where the status
 * procedure refuses, and for good once the person closes it.
 */

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";

import useGlobalChatStore from "../../stores/GlobalChatStore";
import useOnboardingStore from "../../stores/OnboardingStore";
import { useOAuthConnection } from "../../hooks/useOAuthConnection";
import ErrorBanner from "../support/ErrorBanner";
import { OAuthManualCompletionDialog } from "../oauth/OAuthManualCompletionDialog";
import {
  BORDER_RADIUS,
  Caption,
  Chip,
  CloseButton,
  CopyButton,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  PADDING,
  Text
} from "../ui_primitives";
import {
  LOCAL_AGENT_PROVIDERS,
  languageModelsQueryKey,
  useAgentChatModels,
  useLocalAgents,
  type AgentChatModels,
  type LocalAgent
} from "./useLocalAgents";

/** "Claude Code and Codex", in the interface language. */
export const joinLabels = (agents: readonly LocalAgent[], language: string): string =>
  new Intl.ListFormat(language || "en", { style: "long", type: "conjunction" }).format(
    agents.map((agent) => agent.label)
  );

/** Starts the ChatGPT sign-in the `codex` provider needs. */
const CodexSignInButton: React.FC = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const oauth = useOAuthConnection("openai", {
    onConnected: () =>
      void queryClient.invalidateQueries({
        queryKey: languageModelsQueryKey(LOCAL_AGENT_PROVIDERS.codex)
      })
  });
  return (
    <>
      <EditorButton
        variant="outlined"
        color="inherit"
        size="small"
        disabled={oauth.isConnecting}
        onClick={() => void oauth.connect()}
      >
        {oauth.isConnecting
          ? t("localAgents.signingIn")
          : t("localAgents.signInChatGpt")}
      </EditorButton>
      <OAuthManualCompletionDialog
        prompt={oauth.manualPrompt}
        label={oauth.label}
        isSubmitting={oauth.isSubmittingManual}
        onSubmit={oauth.submitManualCode}
        onCancel={oauth.cancelManual}
      />
    </>
  );
};

interface AgentRowProps {
  agent: LocalAgent;
  chat: AgentChatModels | undefined;
}

/** One agent: whether it reaches NodeTool, and how to chat with it here. */
export const AgentRow: React.FC<AgentRowProps> = ({ agent, chat }) => {
  const { t } = useTranslation();
  const selectedModel = useGlobalChatStore((s) => s.selectedModel);
  const setSelectedModel = useGlobalChatStore((s) => s.setSelectedModel);
  const provider = LOCAL_AGENT_PROVIDERS[agent.target];
  const model = chat?.models[0];
  const selected = selectedModel?.provider === provider;

  let chatAction: React.ReactNode = null;
  if (chat && !chat.isLoading) {
    if (model && selected) {
      chatAction = (
        <Chip
          compact
          color="primary"
          icon={<CheckCircleIcon />}
          label={t("localAgents.chatSelected")}
        />
      );
    } else if (model) {
      chatAction = (
        <EditorButton
          variant="outlined"
          color="inherit"
          size="small"
          onClick={() => setSelectedModel(model)}
        >
          {t("localAgents.chatWith", { agent: agent.label })}
        </EditorButton>
      );
    } else if (agent.target === "codex") {
      chatAction = <CodexSignInButton />;
    } else {
      chatAction = (
        <Caption color="secondary">
          {t("localAgents.signInFirst", { agent: agent.label })}
        </Caption>
      );
    }
  }

  return (
    <FlexRow
      component="li"
      align="center"
      gap={GAP.compact}
      wrap
      sx={{ listStyle: "none" }}
    >
      {/* Status chips and the chat action sit beside the name. Pushed to the
          card's far edge they read as belonging to the close button. */}
      <Text weight={500} sx={{ minWidth: 0 }}>
        {agent.label}
      </Text>
      {agent.connected && (
        <Chip
          compact
          color="success"
          icon={<CheckCircleIcon />}
          label={`MCP · ${t("localAgents.connected")}`}
        />
      )}
      {chatAction}
    </FlexRow>
  );
};

const LocalAgentsCard: React.FC = () => {
  const { t, i18n } = useTranslation();
  const dismissed = useOnboardingStore((s) => s.localAgentsDismissed);
  const dismiss = useOnboardingStore((s) => s.dismissLocalAgents);
  const { agents, connect, connecting } = useLocalAgents();
  const targets = useMemo(() => agents.map((agent) => agent.target), [agents]);
  const chatModels = useAgentChatModels(targets);
  // The agents this card just connected. Keeps the next steps on screen after
  // the refreshed status reports every agent connected.
  const [justConnected, setJustConnected] = useState<LocalAgent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = useMemo(
    () => agents.filter((agent) => !agent.connected),
    [agents]
  );
  const needsSignIn = agents.some((agent) => {
    const chat = chatModels[agent.target];
    return chat !== undefined && !chat.isLoading && chat.models.length === 0;
  });

  const handleConnect = useCallback(async () => {
    setError(null);
    try {
      setJustConnected(await connect(pending.map((agent) => agent.target)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [connect, pending]);

  if (
    dismissed ||
    (justConnected === null && pending.length === 0 && !needsSignIn)
  ) {
    return null;
  }

  const prompt = t("localAgents.examplePrompt");
  const codePrompt = t("localAgents.codePrompt");

  return (
    <FlexRow
      component="section"
      aria-label={t("localAgents.ariaLabel")}
      align="flex-start"
      gap={GAP.comfortable}
      sx={{
        width: "100%",
        p: PADDING.comfortable,
        border: "1px solid",
        borderColor: "divider",
        borderRadius: BORDER_RADIUS.lg,
        bgcolor: "background.paper"
      }}
    >
      <TerminalOutlinedIcon color="primary" aria-hidden />
      <FlexColumn gap={GAP.comfortable} sx={{ flex: 1, minWidth: 0 }}>
        <FlexColumn gap={GAP.micro}>
          <Text component="h2" size="big" weight={500}>
            {t("localAgents.heading", {
              agents: joinLabels(agents, i18n.language)
            })}
          </Text>
          <Caption color="secondary">{t("localAgents.description")}</Caption>
        </FlexColumn>

        <FlexColumn component="ul" gap={GAP.compact} sx={{ m: 0, p: 0 }}>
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
            <Text weight={500}>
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
                {prompt}
              </Text>
              <CopyButton value={prompt} tooltip={t("localAgents.copyPrompt")} />
            </FlexRow>
            <Caption color="secondary">
              {t("localAgents.codePromptIntro")}
            </Caption>
            <FlexRow align="center" gap={GAP.compact}>
              <Text component="q" sx={{ flex: 1, minWidth: 0 }}>
                {codePrompt}
              </Text>
              <CopyButton
                value={codePrompt}
                tooltip={t("localAgents.copyPrompt")}
              />
            </FlexRow>
            <FlexRow gap={GAP.compact}>
              <EditorButton variant="outlined" onClick={dismiss}>
                {t("localAgents.done")}
              </EditorButton>
            </FlexRow>
          </FlexColumn>
        ) : (
          pending.length > 0 && (
            <FlexColumn gap={GAP.compact} align="flex-start">
              <EditorButton
                variant="contained"
                disabled={connecting}
                onClick={() => void handleConnect()}
              >
                {connecting
                  ? t("localAgents.connecting")
                  : t("localAgents.connect", {
                      agents: joinLabels(pending, i18n.language)
                    })}
              </EditorButton>
              <Caption color="secondary">{t("localAgents.connectHint")}</Caption>
            </FlexColumn>
          )
        )}
      </FlexColumn>
      <CloseButton onClick={dismiss} tooltip={t("localAgents.dismiss")} />
    </FlexRow>
  );
};

export default memo(LocalAgentsCard);
