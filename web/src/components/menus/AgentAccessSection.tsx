import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AddCircleOutlineIcon, RemoveCircleOutlineIcon } from "@nodetool-ai/ui/icons";
import type { agentAccess } from "@nodetool-ai/protocol/api-schemas";
import {
  AlertBanner,
  Box,
  Caption,
  Card,
  Code,
  CodeBlock,
  CopyButton,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  FormField,
  LoadingSpinner,
  SectionHeader,
  SelectField,
  SPACING,
  Text,
  TextInput
} from "../ui_primitives";
import { useNotificationStore } from "../../stores/NotificationStore";
import { trpcClient } from "../../trpc/client";
import "./AgentAccessSection.css";

type Connection = agentAccess.McpConnectionOutput;
type TokenSummary = agentAccess.AccessTokenSummary;
type OauthGrant = agentAccess.OauthGrantSummary;

/**
 * The URL an external client points at. The server's own answer wins when the
 * operator configured a public address; otherwise this page's origin is used,
 * which is by construction an address that reaches the server.
 */
function resolveMcpUrl(connection: Connection | undefined): string {
  if (connection?.url) return connection.url;
  return `${window.location.origin}/mcp`;
}

/** The `claude mcp add` line, and the JSON block for editors that take one. */
function configSnippets(url: string, token: string | null) {
  const header = token ? ` --header "Authorization: Bearer ${token}"` : "";
  const cli = `claude mcp add --transport http nodetool ${url}${header}`;
  const server: {
    type: string;
    url: string;
    headers?: Record<string, string>;
  } = { type: "http", url };
  if (token) {
    server.headers = { Authorization: `Bearer ${token}` };
  }
  const json = JSON.stringify({ mcpServers: { nodetool: server } }, null, 2);
  return { cli, json };
}

function formatStamp(value: string | null, locale: string, neverLabel: string): string {
  if (!value) return neverLabel;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Intl.DateTimeFormat(locale).format(new Date(parsed));
}

const AgentAccessSection = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState<string>("never");
  // The plaintext of the token just minted. Held for this render only — the
  // server keeps a hash, so once this is gone it is gone everywhere.
  const [freshToken, setFreshToken] = useState<string | null>(null);
  // The grant pending a revoke confirmation, or null when the dialog is closed.
  const [grantToRevoke, setGrantToRevoke] = useState<OauthGrant | null>(null);

  const { data: connection } = useQuery({
    queryKey: ["mcp-connection"],
    queryFn: () => trpcClient.agentAccess.mcpConnection.query(),
    refetchOnWindowFocus: false
  });

  const { data: tokenList, isLoading: tokensLoading } = useQuery({
    queryKey: ["access-tokens"],
    queryFn: () => trpcClient.agentAccess.listTokens.query(),
    refetchOnWindowFocus: false
  });

  const createToken = useMutation({
    mutationFn: (input: agentAccess.CreateTokenInput) =>
      trpcClient.agentAccess.createToken.mutate(input),
    onSuccess: (result) => {
      setFreshToken(result.token);
      setName("");
      queryClient.invalidateQueries({ queryKey: ["access-tokens"] });
    },
    onError: (err) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("screens4_1.agentAccess.createTokenError", { error: String(err) })
      });
    }
  });

  const revokeToken = useMutation({
    mutationFn: (id: string) =>
      trpcClient.agentAccess.revokeToken.mutate({ id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["access-tokens"] });
      addNotification({
        type: "info",
        alert: true,
        content: t("screens4_1.agentAccess.tokenRevoked")
      });
    }
  });

  const { data: grantList, isLoading: grantsLoading } = useQuery({
    queryKey: ["oauth-grants"],
    queryFn: () => trpcClient.agentAccess.listOauthGrants.query(),
    refetchOnWindowFocus: false
  });

  const revokeGrant = useMutation({
    mutationFn: (grantId: string) =>
      trpcClient.agentAccess.revokeOauthGrant.mutate({ grant_id: grantId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["oauth-grants"] });
      addNotification({
        type: "info",
        alert: true,
        content: t("screens4_1.agentAccess.clientDisconnected")
      });
    },
    onError: (err) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("screens4_1.agentAccess.disconnectClientError", { error: String(err) })
      });
    },
    onSettled: () => setGrantToRevoke(null)
  });

  const handleCreate = useCallback(() => {
    const trimmed = name.trim();
    if (!trimmed) return;
    createToken.mutate({
      name: trimmed,
      expires_in_days: expiry === "never" ? null : Number(expiry)
    });
  }, [name, expiry, createToken]);

  const url = resolveMcpUrl(connection);
  const tokens = tokenList?.tokens ?? [];
  const grants = grantList?.grants ?? [];
  const snippets = useMemo(
    () => configSnippets(url, freshToken),
    [url, freshToken]
  );
  const expiryOptions = [
    { value: "never", label: t("screens4_1.agentAccess.noExpiry") },
    { value: "30", label: t("screens4_1.agentAccess.days", { count: 30 }) },
    { value: "90", label: t("screens4_1.agentAccess.days", { count: 90 }) },
    { value: "365", label: t("screens4_1.agentAccess.year", { count: 1 }) }
  ];

  return (
    <FlexColumn gap={SPACING.lg} className="settings-section agent-access-section">
      <FlexColumn gap={SPACING.xs}>
        <Text size="big" id="agent-access" className="settings-heading">
          {t("screens4_1.agentAccess.title")}
        </Text>
        <Caption color="secondary">{t("screens4_1.agentAccess.description")}</Caption>
      </FlexColumn>

      {connection && !connection.enabled && (
        <AlertBanner severity="warning">
          {t("screens4_1.agentAccess.mcpDisabled", { path: "/mcp" })}{" "}
          <Code>{connection.enable_flag}=1</Code>{" "}
          {t("screens4_1.agentAccess.mcpDisabledEnd")}
        </AlertBanner>
      )}

      {connection?.auth_mode === "none" && (
        <AlertBanner severity="info">
          {t("screens4_1.agentAccess.noAuthWarning")}
        </AlertBanner>
      )}

      <Card variant="outlined" padding="comfortable">
        <FlexColumn gap={SPACING.lg}>
          <FormField label={t("screens4_1.agentAccess.serverUrl")}>
            <FlexRow align="center" gap={SPACING.sm}>
              <CodeBlock className="nt-web-agent-access-section-905f11-sx-1">{url}</CodeBlock>
              <CopyButton
                value={url}
                tooltip={t("screens4_1.agentAccess.copyServerUrl")}
              />
            </FlexRow>
          </FormField>

          <FlexColumn gap={SPACING.sm}>
            <FlexRow align="flex-end" gap={SPACING.md} wrap>
              <Box className="nt-web-agent-access-section-905f11-sx-2">
                <TextInput
                  label={t("screens4_1.agentAccess.tokenName")}
                  placeholder={t("screens4_1.agentAccess.tokenNamePlaceholder")}
                  value={name}
                  size="small"
                  fullWidth
                  onChange={(event) => setName(event.target.value)}
                />
              </Box>
              <Box className="nt-web-agent-access-section-905f11-sx-3">
                <SelectField
                  label={t("screens4_1.agentAccess.expires")}
                  value={expiry}
                  options={expiryOptions}
                  size="small"
                  onChange={setExpiry}
                />
              </Box>
              <EditorButton
                variant="contained"
                color="primary"
                size="small"
                startIcon={<AddCircleOutlineIcon />}
                loading={createToken.isPending}
                disabled={!name.trim() || createToken.isPending}
                onClick={handleCreate}
                className="nt-web-agent-access-section-905f11-sx-4"
              >
                {t("screens4_1.agentAccess.createToken")}
              </EditorButton>
            </FlexRow>
            <Caption color="secondary">
              {t(
                "screens4_1.agentAccess.tokenHint",
                "Give each client or computer its own name so you can revoke one token without disconnecting the others."
              )}
            </Caption>
          </FlexColumn>

          {freshToken && (
            <FlexColumn gap={SPACING.md}>
              <AlertBanner severity="success">
                {t("screens4_1.agentAccess.tokenShownOnce")}
              </AlertBanner>
              <FlexRow align="center" gap={SPACING.sm}>
                <CodeBlock className="nt-web-agent-access-section-905f11-sx-1">{freshToken}</CodeBlock>
                <CopyButton
                  value={freshToken}
                  tooltip={t("screens4_1.agentAccess.copyToken")}
                />
              </FlexRow>

              <Caption color="secondary">
                {t("screens4_1.agentAccess.runInClaudeCode")}
              </Caption>
              <FlexRow align="center" gap={SPACING.sm}>
                <CodeBlock className="nt-web-agent-access-section-905f11-sx-1">{snippets.cli}</CodeBlock>
                <CopyButton
                  value={snippets.cli}
                  tooltip={t("screens4_1.agentAccess.copyCommand")}
                />
              </FlexRow>

              <Caption color="secondary">
                {t("screens4_1.agentAccess.pasteMcpConfig")}
              </Caption>
              <FlexRow align="flex-start" gap={SPACING.sm}>
                <CodeBlock className="nt-web-agent-access-section-905f11-sx-1">{snippets.json}</CodeBlock>
                <CopyButton
                  value={snippets.json}
                  tooltip={t("screens4_1.agentAccess.copyConfiguration")}
                />
              </FlexRow>
            </FlexColumn>
          )}
        </FlexColumn>
      </Card>

      {tokensLoading && (
        <LoadingSpinner
          size="small"
          text={t("screens4_1.agentAccess.loadingTokens")}
        />
      )}

      {tokens.length > 0 && (
        <FlexColumn gap={SPACING.sm}>
          <SectionHeader
            size="small"
            title={t("screens4_1.agentAccess.yourTokens")}
            subtitle={t(
              "screens4_1.agentAccess.revokeWarning",
              "Revoking a token immediately cuts off any client using it."
            )}
          />
          <FlexColumn gap={SPACING.sm}>
            {tokens.map((token: TokenSummary) => (
              <Card key={token.id} variant="outlined" padding="compact">
                <FlexRow
                  align="center"
                  justify="space-between"
                  gap={SPACING.md}
                  wrap
                >
                  <FlexColumn gap={SPACING.micro} className="nt-web-agent-access-section-905f11-sx-5">
                    <Text size="small" weight={500}>
                      {token.name}
                    </Text>
                    <Caption color="secondary">
                      {t("screens4_1.agentAccess.created", {
                        date: formatStamp(
                          token.created_at,
                          i18n.language,
                          t("screens4_1.agentAccess.never")
                        )
                      })}{" "}
                      ·{" "}
                      {t("screens4_1.agentAccess.lastUsed", {
                        date: formatStamp(
                          token.last_used_at,
                          i18n.language,
                          t("screens4_1.agentAccess.never")
                        )
                      })}{" "}
                      ·{" "}
                      {token.expires_at
                        ? t("screens4_1.agentAccess.expiresOn", {
                            date: formatStamp(
                              token.expires_at,
                              i18n.language,
                              t("screens4_1.agentAccess.never")
                            )
                          })
                        : t("screens4_1.agentAccess.noExpiry")}
                    </Caption>
                  </FlexColumn>
                  <EditorButton
                    variant="outlined"
                    color="inherit"
                    density="compact"
                    startIcon={<RemoveCircleOutlineIcon />}
                    disabled={revokeToken.isPending}
                    onClick={() => revokeToken.mutate(token.id)}
                    className="nt-web-agent-access-section-905f11-sx-6"
                  >
                    {t("screens4_1.agentAccess.revoke")}
                  </EditorButton>
                </FlexRow>
              </Card>
            ))}
          </FlexColumn>
        </FlexColumn>
      )}

      <FlexColumn gap={SPACING.sm}>
        <SectionHeader
          size="small"
          title={t("screens4_1.agentAccess.connectedClients")}
        />
        {grantsLoading && <LoadingSpinner size="small" />}
        {!grantsLoading && grants.length === 0 && (
          <Caption color="secondary">{t("screens4_1.agentAccess.noClients")}</Caption>
        )}
        {grants.length > 0 && (
          <FlexColumn gap={SPACING.sm}>
            {grants.map((grant: OauthGrant) => (
              <Card key={grant.id} variant="outlined" padding="compact">
                <FlexRow
                  align="center"
                  justify="space-between"
                  gap={SPACING.md}
                  wrap
                >
                  <FlexColumn gap={SPACING.micro} className="nt-web-agent-access-section-905f11-sx-5">
                    <Text size="small" weight={500}>
                      {grant.client_name}
                    </Text>
                    <Caption color="secondary">
                      {t("screens4_1.agentAccess.connected", {
                        date: formatStamp(
                          grant.created_at,
                          i18n.language,
                          t("screens4_1.agentAccess.never")
                        )
                      })}{" "}
                      · {grant.client_id}
                    </Caption>
                  </FlexColumn>
                  <EditorButton
                    variant="outlined"
                    color="inherit"
                    density="compact"
                    startIcon={<RemoveCircleOutlineIcon />}
                    disabled={revokeGrant.isPending}
                    onClick={() => setGrantToRevoke(grant)}
                    className="nt-web-agent-access-section-905f11-sx-6"
                  >
                    {t("screens4_1.agentAccess.revoke")}
                  </EditorButton>
                </FlexRow>
              </Card>
            ))}
          </FlexColumn>
        )}
      </FlexColumn>

      <Dialog
        open={grantToRevoke !== null}
        onClose={() => setGrantToRevoke(null)}
        title={t("screens4_1.agentAccess.disconnectTitle")}
        confirmText={t("screens4_1.agentAccess.disconnect")}
        destructive
        isLoading={revokeGrant.isPending}
        onConfirm={() => {
          if (grantToRevoke) revokeGrant.mutate(grantToRevoke.id);
        }}
      >
        <Text>
          {t("screens4_1.agentAccess.disconnectConfirmation", {
            client: grantToRevoke?.client_name ?? ""
          })}
        </Text>
      </Dialog>
    </FlexColumn>
  );
};

export default memo(AgentAccessSection);
