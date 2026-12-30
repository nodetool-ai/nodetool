/** @jsxImportSource @emotion/react */
import { memo, useCallback, useMemo, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/AddOutlined";
import DeleteIcon from "@mui/icons-material/DeleteOutline";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import LoginIcon from "@mui/icons-material/Login";
import RefreshIcon from "@mui/icons-material/Refresh";
import {
  MCP_OAUTH_PRESETS,
  MCP_SERVER_ID_PATTERN,
  MCP_TOOL_PREFIX,
  isCloudProvider,
  type McpOAuthPreset,
  type McpServerConfig
} from "@nodetool-ai/protocol";
import {
  BORDER_RADIUS,
  Caption,
  Card,
  Chip,
  ConfirmDialog,
  Dialog,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  ICON_SIZE,
  LabeledSwitch,
  MOTION,
  reducedMotion,
  SPACING,
  SelectField,
  Text,
  TextInput
} from "../ui_primitives";
import {
  EXTERNAL_MCP_SERVERS_QUERY_KEY,
  useExternalMcpConnections,
  type McpConnectionSafe,
  type McpConnectionTestResult
} from "../../hooks/useExternalMcpConnections";
import { isCloudProfile } from "../../lib/runtimeConfig";
import { OAuthManualCompletionDialog } from "../oauth/OAuthManualCompletionDialog";
import { useNotificationStore } from "../../stores/NotificationStore";
import { trpcClient, type RouterOutputs } from "../../trpc/client";

type ProbeResult = RouterOutputs["externalMcp"]["probe"];

const QUERY_KEY = EXTERNAL_MCP_SERVERS_QUERY_KEY;

interface DraftState {
  id: string;
  name: string;
  enabled: boolean;
  type: "stdio" | "http";
  command: string;
  args: string;
  env: string;
  cwd: string;
  url: string;
  authType: "headers" | "oauth";
  oauthScopes: string;
  headers: string;
}

const EMPTY_DRAFT: DraftState = {
  id: "",
  name: "",
  enabled: true,
  type: "stdio",
  command: "",
  args: "",
  env: "",
  cwd: "",
  url: "",
  authType: "headers",
  oauthScopes: "",
  headers: ""
};

/** `KEY=value` lines → record. Blank lines and lines without `=` are skipped. */
function parseKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function formatKeyValues(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

function parseScopes(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function hasAuthorizationHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some(
    (key) => key.toLowerCase() === "authorization"
  );
}

function draftFrom(server: McpServerConfig): DraftState {
  const t = server.transport;
  const httpAuth =
    t.type === "http" && "auth" in t && t.auth ? t.auth : { type: "headers" as const };
  return {
    id: server.id,
    name: server.name,
    enabled: server.enabled,
    type: t.type,
    command: t.type === "stdio" ? t.command : "",
    args: t.type === "stdio" ? t.args.join("\n") : "",
    env: t.type === "stdio" ? formatKeyValues(t.env) : "",
    cwd: t.type === "stdio" ? (t.cwd ?? "") : "",
    url: t.type === "http" ? t.url : "",
    authType: httpAuth.type,
    oauthScopes: httpAuth.type === "oauth" ? httpAuth.scopes.join(" ") : "",
    headers: t.type === "http" ? formatKeyValues(t.headers) : ""
  };
}

function configFrom(draft: DraftState): McpServerConfig {
  const base = {
    id: draft.id,
    name: draft.name.trim() || draft.id,
    enabled: draft.enabled
  };
  if (draft.type === "http") {
    const parsedHeaders = parseKeyValues(draft.headers);
    return {
      ...base,
      transport: {
        type: "http",
        url: draft.url.trim(),
        headers: parsedHeaders,
        auth:
          draft.authType === "oauth"
            ? { type: "oauth", scopes: parseScopes(draft.oauthScopes) }
            : { type: "headers" }
      }
    };
  }
  const transport: McpServerConfig["transport"] = {
    type: "stdio",
    command: draft.command.trim(),
    args: draft.args
      .split("\n")
      .map((a) => a.trim())
      .filter(Boolean),
    env: parseKeyValues(draft.env)
  };
  const cwd = draft.cwd.trim();
  if (cwd) transport.cwd = cwd;
  return { ...base, transport };
}

function idError(id: string): "required" | "format" | null {
  if (!id) return "required";
  if (!MCP_SERVER_ID_PATTERN.test(id)) {
    return "format";
  }
  return null;
}

function urlError(url: string): "required" | "protocol" | "invalid" | null {
  if (!url.trim()) return "required";
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "protocol";
    }
    return null;
  } catch {
    return "invalid";
  }
}

const connectionStateChip = (
  state: McpConnectionSafe["state"] | undefined,
  t: ReturnType<typeof useTranslation>["t"]
): { label: string; color: "success" | "warning" | "default" } => {
  if (state === "connected") {
    return {
      label: t("externalMcpOAuth.stateConnected", { defaultValue: "Connected" }),
      color: "success"
    };
  }
  if (state === "reconnect_required") {
    return {
      label: t("externalMcpOAuth.stateReconnectRequired", {
        defaultValue: "Reconnect required"
      }),
      color: "warning"
    };
  }
  return {
    label: t("externalMcpOAuth.stateDisconnected", {
      defaultValue: "Disconnected"
    }),
    color: "default"
  };
};

interface PresetConnectionRowProps {
  preset: McpOAuthPreset;
  connection?: McpConnectionSafe;
  isConnecting: boolean;
  isTesting: boolean;
  testResult?: McpConnectionTestResult;
  plainLanguage?: boolean;
  canSignIn: boolean;
  onConnect: (preset: McpOAuthPreset) => void;
  onTest: (serverId: string) => void;
  onDisconnect: (preset: McpOAuthPreset) => void;
  onRequestGenerationToggle: (
    preset: McpOAuthPreset,
    nextEnabled: boolean
  ) => void;
  onBackgroundToggle: (preset: McpOAuthPreset, nextEnabled: boolean) => void;
}

const PresetConnectionRow = memo(function PresetConnectionRow({
  preset,
  connection,
  isConnecting,
  isTesting,
  testResult,
  plainLanguage = false,
  canSignIn,
  onConnect,
  onTest,
  onDisconnect,
  onRequestGenerationToggle,
  onBackgroundToggle
}: PresetConnectionRowProps) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const isConnected = connection?.state === "connected";
  const needsReconnect = connection?.state === "reconnect_required";
  const hasConnection = isConnected || needsReconnect;
  const chip = connectionStateChip(connection?.state, t);

  const handleConnect = useCallback(() => onConnect(preset), [onConnect, preset]);
  const handleTest = useCallback(() => onTest(preset.id), [onTest, preset.id]);
  const handleDisconnect = useCallback(
    () => onDisconnect(preset),
    [onDisconnect, preset]
  );
  const handleGenerationChange = useCallback(
    (checked: boolean) => onRequestGenerationToggle(preset, checked),
    [onRequestGenerationToggle, preset]
  );
  const handleBackgroundChange = useCallback(
    (checked: boolean) => onBackgroundToggle(preset, checked),
    [onBackgroundToggle, preset]
  );

  return (
    <Card
      component="article"
      aria-label={preset.displayName}
      variant="outlined"
      padding="normal"
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: SPACING.md,
        borderRadius: BORDER_RADIUS.lg,
        border: `1px solid ${theme.vars.palette.divider}`,
        transition: MOTION.border,
        ...reducedMotion({ transition: MOTION.none })
      }}
    >
      <FlexRow align="center" justify="space-between" gap={SPACING.lg} wrap>
        <FlexColumn gap={SPACING.micro} sx={{ flex: 1, minWidth: 0 }}>
          <FlexRow align="center" gap={SPACING.sm} wrap>
            <Text size="small" weight={600}>
              {plainLanguage
                ? `${preset.displayName} (your account)`
                : preset.displayName}
            </Text>
            <Chip
              label={chip.label}
              color={chip.color}
              compact
              variant="outlined"
            />
          </FlexRow>
          {connection?.account_label && (
            <Caption color="secondary">
              {t("externalMcpOAuth.accountLabel", {
                account: connection.account_label,
                defaultValue: "Account: {{account}}"
              })}
            </Caption>
          )}
          {!plainLanguage && (
            <Caption color="muted" sx={{ wordBreak: "break-all" }}>
              {preset.mcpUrl}
            </Caption>
          )}
          {testResult && (
            <Caption
              color={testResult.ok ? "success" : "error"}
              sx={{ lineHeight: 1.5 }}
            >
              {testResult.ok
                ? testResult.tools.length === 0
                  ? t("screens4_3.externalMcp.connectedNoTools")
                  : t("screens4_3.externalMcp.toolsFound", {
                      count: testResult.tools.length,
                      formattedCount: new Intl.NumberFormat(i18n.language).format(
                        testResult.tools.length
                      ),
                      tools: testResult.tools.map((tool) => tool.name).join(", ")
                    })
                : (testResult.error ??
                  t("screens4_3.externalMcp.couldNotConnect"))}
            </Caption>
          )}
        </FlexColumn>

        <FlexRow align="center" gap={SPACING.xs} wrap sx={{ flexShrink: 0 }}>
          {hasConnection && (
            <EditorButton
              density="compact"
              variant="text"
              color="inherit"
              size="small"
              onClick={handleTest}
              loading={isTesting}
            >
              {t("screens4_3.customProviders.test")}
            </EditorButton>
          )}
          {canSignIn && (
            <EditorButton
              density="compact"
              variant="outlined"
              color="inherit"
              size="small"
              startIcon={hasConnection ? <RefreshIcon /> : <LoginIcon />}
              onClick={handleConnect}
              loading={isConnecting}
            >
              {isConnecting
                ? t("i18n-cont-settings-01.apiKeys.connecting")
                : hasConnection
                  ? t("externalMcpOAuth.reconnect", {
                      defaultValue: "Reconnect"
                    })
                  : t("externalMcpOAuth.signIn", { defaultValue: "Sign in" })}
            </EditorButton>
          )}
          {hasConnection && (
            <EditorButton
              density="compact"
              variant="outlined"
              color="inherit"
              size="small"
              startIcon={<LinkOffIcon />}
              onClick={handleDisconnect}
            >
              {t("i18n-cont-settings-01.apiKeys.disconnect")}
            </EditorButton>
          )}
        </FlexRow>
      </FlexRow>

      {hasConnection && preset.supportsGenerationProfile && (
        <FlexColumn
          gap={SPACING.xs}
          sx={{
            pt: SPACING.sm,
            borderTop: `1px solid ${theme.vars.palette.divider}`
          }}
        >
          <FlexRow align="center" gap={SPACING.xl} wrap>
            <LabeledSwitch
              label={t("externalMcpOAuth.useForGeneration", {
                defaultValue: "Use for generation"
              })}
              checked={Boolean(connection?.generation_enabled)}
              onChange={handleGenerationChange}
              size="small"
            />
            <LabeledSwitch
              label={t("externalMcpOAuth.allowInBackgroundRuns", {
                defaultValue: "Allow in background runs"
              })}
              checked={Boolean(connection?.background_enabled)}
              disabled={!connection?.generation_enabled}
              onChange={handleBackgroundChange}
              size="small"
            />
          </FlexRow>
          <Caption color="muted">
            {t("externalMcpOAuth.consentHelp", {
              service: preset.displayName,
              defaultValue:
                "Generations spend credits from your {{service}} account. Unattended triggers and schedules stay off unless background runs are enabled."
            })}
          </Caption>
        </FlexColumn>
      )}
    </Card>
  );
});

export interface McpOAuthPresetCardsProps {
  /** Use plain "account" / "sign in" language without MCP/OAuth jargon (D9). */
  plainLanguage?: boolean;
  /** Optional heading rendered only when at least one preset card is visible. */
  heading?: React.ReactNode;
  /** Optional preset filter (e.g. only presets matching search or generation profiles). */
  searchTerm?: string;
  /** Optional allowlist of preset service slugs (e.g. ["kling"]). */
  services?: readonly McpOAuthPreset["service"][];
  /** Show only presets whose generation profile is verified and enabled (D3). */
  generationOnly?: boolean;
  /** Shared connection state when rendered inside ExternalMcpServersSection. */
  oauthState?: ReturnType<typeof useExternalMcpConnections>;
}

/**
 * Connected account preset cards for Kling, ElevenLabs, Higgsfield, Runway,
 * Pika, and Krea — rendered in both External MCP Servers and Models & Providers.
 */
export const McpOAuthPresetCards = memo(function McpOAuthPresetCards({
  plainLanguage = false,
  heading,
  searchTerm = "",
  services,
  generationOnly = false,
  oauthState
}: McpOAuthPresetCardsProps) {
  const { t } = useTranslation();
  const localOAuth = useExternalMcpConnections({ enabled: !oauthState });
  const oauth = oauthState ?? localOAuth;
  const [pendingGenerationConsent, setPendingGenerationConsent] =
    useState<McpOAuthPreset | null>(null);
  const [selectedScopes, setSelectedScopes] = useState<string>("");

  const cloud = isCloudProfile();
  const needle = searchTerm.trim().toLowerCase();

  const visiblePresets = useMemo(
    () =>
      MCP_OAUTH_PRESETS.filter((preset) => {
        if (services && !services.includes(preset.service)) {
          return false;
        }
        const conn = oauth.connectionByServerId.get(preset.id);
        const hasConn =
          conn?.state === "connected" || conn?.state === "reconnect_required";
        // Rollout gate (D3): unverified presets are never offered for new
        // sign-in in Settings, while already-saved connections stay visible
        // in External MCP Servers so the user can still disconnect them.
        if (!preset.supportsGenerationProfile) {
          if (generationOnly || !hasConn) {
            return false;
          }
        }
        const cloudExcluded =
          cloud &&
          Boolean(preset.providerId && !isCloudProvider(preset.providerId));
        if (cloudExcluded && !hasConn) {
          return false;
        }
        if (needle) {
          const hay =
            `${preset.displayName} ${preset.service} ${preset.id} ${preset.mcpUrl}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      }),
    [cloud, generationOnly, services, needle, oauth.connectionByServerId]
  );

  const handleConnect = useCallback(
    (preset: McpOAuthPreset) => {
      void oauth.startConnect({
        serverId: preset.id,
        mcpUrl: preset.mcpUrl,
        name: preset.displayName,
        scopes: preset.scopes,
        providerId: preset.providerId
      });
    },
    [oauth]
  );

  const handleDisconnect = useCallback(
    (preset: McpOAuthPreset) => {
      void oauth.disconnectConnection(
        preset.id,
        preset.displayName,
        preset.providerId
      );
    },
    [oauth]
  );

  const handleRequestGenerationToggle = useCallback(
    (preset: McpOAuthPreset, nextEnabled: boolean) => {
      if (nextEnabled) {
        setPendingGenerationConsent(preset);
        return;
      }
      oauth.updateConsent({
        serverId: preset.id,
        generationEnabled: false,
        backgroundEnabled: false,
        providerId: preset.providerId
      });
    },
    [oauth]
  );

  const confirmEnableGeneration = useCallback(() => {
    if (!pendingGenerationConsent) return;
    oauth.updateConsent({
      serverId: pendingGenerationConsent.id,
      generationEnabled: true,
      providerId: pendingGenerationConsent.providerId
    });
    setPendingGenerationConsent(null);
  }, [oauth, pendingGenerationConsent]);

  const handleBackgroundToggle = useCallback(
    (preset: McpOAuthPreset, nextEnabled: boolean) => {
      oauth.updateConsent({
        serverId: preset.id,
        backgroundEnabled: nextEnabled,
        providerId: preset.providerId
      });
    },
    [oauth]
  );

  if (visiblePresets.length === 0) {
    return null;
  }

  return (
    <FlexColumn gap={SPACING.md}>
      {heading}
      {visiblePresets.map((preset) => {
        const connection = oauth.connectionByServerId.get(preset.id);
        const cloudExcluded =
          cloud &&
          Boolean(preset.providerId && !isCloudProvider(preset.providerId));
        const canSignIn = !cloudExcluded && preset.supportsGenerationProfile;
        return (
          <PresetConnectionRow
            key={preset.id}
            preset={preset}
            connection={connection}
            isConnecting={oauth.connectingServerId === preset.id}
            isTesting={oauth.testingServerId === preset.id}
            testResult={oauth.testResults[preset.id]}
            plainLanguage={plainLanguage}
            canSignIn={canSignIn}
            onConnect={handleConnect}
            onTest={oauth.testConnection}
            onDisconnect={handleDisconnect}
            onRequestGenerationToggle={handleRequestGenerationToggle}
            onBackgroundToggle={handleBackgroundToggle}
          />
        );
      })}

      <ConfirmDialog
        open={Boolean(pendingGenerationConsent)}
        title={t("externalMcpOAuth.enableGenerationTitle", {
          service: pendingGenerationConsent?.displayName ?? "",
          defaultValue: "Use {{service}} account for generation?"
        })}
        content={t("externalMcpOAuth.enableGenerationNotice", {
          service: pendingGenerationConsent?.displayName ?? "",
          defaultValue:
            "Prompts and selected media will be sent to {{service}}, and generations will spend credits from your {{service}} account."
        })}
        confirmText={t("externalMcpOAuth.enableGenerationConfirm", {
          defaultValue: "Enable generation"
        })}
        cancelText={t("screens4_3.common.cancel")}
        onConfirm={confirmEnableGeneration}
        onClose={() => setPendingGenerationConsent(null)}
      />

      <OAuthManualCompletionDialog
        prompt={oauth.manualPrompt}
        label={oauth.connectingServerId ?? "MCP"}
        isSubmitting={oauth.isSubmittingManual}
        onSubmit={oauth.submitManualCode}
        onCancel={oauth.cancelManual}
      />

      <Dialog
        open={Boolean(oauth.scopePrompt)}
        onClose={oauth.dismissScopePrompt}
        fullWidth
        title={t("externalMcpOAuth.selectScopesTitle", {
          defaultValue: "Choose permissions to request"
        })}
        onConfirm={() => {
          if (!oauth.scopePrompt) return;
          const chosen = parseScopes(selectedScopes);
          const prompt = oauth.scopePrompt;
          oauth.dismissScopePrompt();
          void oauth.startConnect({
            serverId: prompt.serverId,
            mcpUrl: prompt.mcpUrl,
            name: prompt.name,
            scopes: chosen
          });
        }}
        confirmText={t("externalMcpOAuth.continueSignIn", {
          defaultValue: "Continue sign-in"
        })}
        confirmDisabled={parseScopes(selectedScopes).length === 0}
      >
        <FlexColumn gap={SPACING.md}>
          <Caption color="secondary">
            {t("externalMcpOAuth.selectScopesHelp", {
              defaultValue:
                "This server advertises multiple scopes. Enter the specific scopes you want to grant instead of requesting all scopes."
            })}
          </Caption>
          {oauth.scopePrompt && (
            <Caption color="muted" sx={{ wordBreak: "break-word" }}>
              {oauth.scopePrompt.scopesSupported.join(", ")}
            </Caption>
          )}
          <TextInput
            label={t("externalMcpOAuth.scopesLabel", {
              defaultValue: "Scopes"
            })}
            value={selectedScopes}
            onChange={(e) => setSelectedScopes(e.target.value)}
            fullWidth
            size="small"
            variant="outlined"
            placeholder={oauth.scopePrompt?.scopesSupported[0] ?? ""}
          />
        </FlexColumn>
      </Dialog>
    </FlexColumn>
  );
});

const ServerRow = memo(function ServerRow({
  server,
  connection,
  isConnecting,
  onSignIn,
  onDisconnect,
  onEdit,
  onDelete,
  onProbe,
  onToggle,
  probing,
  probe
}: {
  server: McpServerConfig;
  connection?: McpConnectionSafe;
  isConnecting?: boolean;
  onSignIn?: (server: McpServerConfig) => void;
  onDisconnect?: (server: McpServerConfig) => void;
  onEdit: (server: McpServerConfig) => void;
  onDelete: (server: McpServerConfig) => void;
  onProbe: (server: McpServerConfig) => void;
  onToggle: (server: McpServerConfig) => void;
  probing: boolean;
  probe: ProbeResult | null;
}) {
  const { t: translate, i18n } = useTranslation();
  const theme = useTheme();
  const handleEdit = useCallback(() => onEdit(server), [onEdit, server]);
  const handleDelete = useCallback(() => onDelete(server), [onDelete, server]);
  const handleProbe = useCallback(() => onProbe(server), [onProbe, server]);
  const handleToggle = useCallback(() => onToggle(server), [onToggle, server]);
  const handleSignIn = useCallback(() => onSignIn?.(server), [onSignIn, server]);
  const handleDisconnect = useCallback(
    () => onDisconnect?.(server),
    [onDisconnect, server]
  );
  const t = server.transport;
  const isOAuthHttp =
    t.type === "http" && "auth" in t && t.auth?.type === "oauth";
  const hasConnection =
    connection?.state === "connected" ||
    connection?.state === "reconnect_required";
  const chip = isOAuthHttp
    ? connectionStateChip(connection?.state, translate)
    : null;
  const summary =
    t.type === "stdio" ? [t.command, ...t.args].join(" ") : t.url;

  return (
    <Card
      variant="outlined"
      padding="normal"
      sx={{
        display: "flex",
        flexDirection: { xs: "column", sm: "row" },
        alignItems: { xs: "stretch", sm: "center" },
        gap: SPACING.lg,
        borderRadius: BORDER_RADIUS.lg,
        border: `1px solid ${theme.vars.palette.divider}`,
        transition: MOTION.border,
        ...reducedMotion({ transition: MOTION.none })
      }}
    >
      <FlexRow align="center" gap={SPACING.lg} sx={{ flex: 1, minWidth: 0 }}>
        <FlexRow
          align="center"
          justify="center"
          sx={{
            width: 44,
            height: 44,
            minWidth: 44,
            borderRadius: BORDER_RADIUS.lg,
            backgroundColor: theme.vars.palette.background.default,
            color: theme.vars.palette.text.secondary
          }}
        >
          <ExtensionOutlinedIcon sx={{ fontSize: ICON_SIZE.lg }} />
        </FlexRow>
        <FlexColumn gap={SPACING.micro} sx={{ flex: 1, minWidth: 0 }}>
          <FlexRow align="center" gap={SPACING.xs} wrap>
            <Text size="small" weight={600} color={server.enabled ? "primary" : "secondary"}>
              {server.name}
            </Text>
            <Chip label={isOAuthHttp ? "oauth" : t.type} compact variant="outlined" />
            {chip && (
              <Chip
                label={chip.label}
                color={chip.color}
                compact
                variant="outlined"
              />
            )}
            {!server.enabled && (
              <Chip label={translate("screens4_3.externalMcp.disabled")} compact variant="outlined" />
            )}
          </FlexRow>
          {connection?.account_label && (
            <Caption color="secondary">
              {translate("externalMcpOAuth.accountLabel", {
                account: connection.account_label,
                defaultValue: "Account: {{account}}"
              })}
            </Caption>
          )}
          <Caption color="secondary" sx={{ wordBreak: "break-all" }}>
            {summary}
          </Caption>
          <Caption color="muted">
            {translate("screens4_3.externalMcp.toolNameHelp", {
              toolName: `${MCP_TOOL_PREFIX}${server.id}_<tool>`
            })}
          </Caption>
          {probe && (
            <Caption
              color={probe.ok ? "success" : "error"}
              sx={{ lineHeight: 1.5 }}
            >
              {probe.ok
                ? probe.tools.length === 0
                  ? translate("screens4_3.externalMcp.connectedNoTools")
                  : translate("screens4_3.externalMcp.toolsFound", {
                      count: probe.tools.length,
                      formattedCount: new Intl.NumberFormat(i18n.language).format(
                        probe.tools.length
                      ),
                      tools: probe.tools.map((tool) => tool.name).join(", ")
                    })
                : (probe.error ?? translate("screens4_3.externalMcp.couldNotConnect"))}
            </Caption>
          )}
        </FlexColumn>
      </FlexRow>

      <FlexRow align="center" gap={SPACING.xs} wrap sx={{ flexShrink: 0 }}>
        {isOAuthHttp && (
          <>
            <EditorButton
              density="compact"
              variant="outlined"
              color="inherit"
              size="small"
              startIcon={hasConnection ? <RefreshIcon /> : <LoginIcon />}
              onClick={handleSignIn}
              loading={isConnecting}
            >
              {isConnecting
                ? translate("i18n-cont-settings-01.apiKeys.connecting")
                : hasConnection
                  ? translate("externalMcpOAuth.reconnect", {
                      defaultValue: "Reconnect"
                    })
                  : translate("externalMcpOAuth.signIn", {
                      defaultValue: "Sign in"
                    })}
            </EditorButton>
            {hasConnection && (
              <EditorButton
                density="compact"
                variant="outlined"
                color="inherit"
                size="small"
                startIcon={<LinkOffIcon />}
                onClick={handleDisconnect}
              >
                {translate("i18n-cont-settings-01.apiKeys.disconnect")}
              </EditorButton>
            )}
          </>
        )}
        <EditorButton
          density="compact"
          variant="text"
          color="inherit"
          size="small"
          onClick={handleProbe}
          loading={probing}
        >
          {translate("screens4_3.customProviders.test")}
        </EditorButton>
        <EditorButton
          density="compact"
          variant="text"
          color="inherit"
          size="small"
          onClick={handleToggle}
        >
          {server.enabled
            ? translate("screens4_3.externalMcp.disable")
            : translate("screens4_3.externalMcp.enable")}
        </EditorButton>
        <EditorButton
          density="compact"
          variant="outlined"
          color="inherit"
          size="small"
          onClick={handleEdit}
        >
          {translate("screens4_3.common.edit")}
        </EditorButton>
        <EditorButton
          density="compact"
          variant="text"
          size="small"
          color="error"
          startIcon={<DeleteIcon />}
          onClick={handleDelete}
        >
          {translate("screens4_3.common.remove")}
        </EditorButton>
      </FlexRow>
    </Card>
  );
});

/**
 * External MCP servers whose tools join the agent's toolbelt — Blender,
 * Hugging Face, a local script. A stdio server is a command this machine
 * runs; an HTTP server is a URL.
 */
export const ExternalMcpServersSection = memo(
  function ExternalMcpServersSection() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const addNotification = useNotificationStore(
      (state) => state.addNotification
    );
    const mcpOAuth = useExternalMcpConnections();

    const [dialogOpen, setDialogOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
    const [pendingDelete, setPendingDelete] = useState<McpServerConfig | null>(
      null
    );
    const [probingId, setProbingId] = useState<string | null>(null);
    const [probes, setProbes] = useState<Record<string, ProbeResult>>({});

    const { data } = useQuery({
      queryKey: QUERY_KEY,
      queryFn: () => trpcClient.externalMcp.list.query(),
      refetchOnWindowFocus: false
    });

    const saveMutation = useMutation({
      mutationFn: (config: McpServerConfig) =>
        trpcClient.externalMcp.save.mutate(config),
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        setDialogOpen(false);
      },
      onError: (err) => {
        addNotification({
          type: "error",
          alert: true,
          content: t("screens4_3.externalMcp.saveError", { error: err instanceof Error ? err.message : String(err) })
        });
      }
    });

    const deleteMutation = useMutation({
      mutationFn: (id: string) => trpcClient.externalMcp.delete.mutate({ id }),
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        setPendingDelete(null);
      }
    });

    const handleProbe = useCallback(
      async (server: McpServerConfig) => {
        setProbingId(server.id);
        try {
          const result = await trpcClient.externalMcp.probe.mutate(server);
          setProbes((prev) => ({ ...prev, [server.id]: result }));
        } catch (err) {
          setProbes((prev) => ({
            ...prev,
            [server.id]: {
              id: server.id,
              ok: false,
              tools: [],
              error: err instanceof Error ? err.message : String(err)
            }
          }));
        } finally {
          setProbingId(null);
        }
      },
      []
    );

    const handleToggle = useCallback(
      (server: McpServerConfig) => {
        saveMutation.mutate({ ...server, enabled: !server.enabled });
      },
      [saveMutation]
    );

    const handleAdd = useCallback(() => {
      setEditingId(null);
      setDraft(EMPTY_DRAFT);
      setDialogOpen(true);
    }, []);

    const handleEdit = useCallback((server: McpServerConfig) => {
      setEditingId(server.id);
      setDraft(draftFrom(server));
      setDialogOpen(true);
    }, []);

    const handleClose = useCallback(() => setDialogOpen(false), []);

    const field = useCallback(
      (key: keyof DraftState) => (e: ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        setDraft((prev) => ({ ...prev, [key]: value }));
      },
      []
    );

    const handleNameChange = useCallback(
      (e: ChangeEvent<HTMLInputElement>) => {
        const name = e.target.value;
        setDraft((prev) => ({
          ...prev,
          name,
          // The id follows the name until the user types one by hand.
          id: editingId || prev.id !== slugify(prev.name) ? prev.id : slugify(name)
        }));
      },
      [editingId]
    );

    const handleTypeChange = useCallback((value: string) => {
      setDraft((prev) => ({ ...prev, type: value === "http" ? "http" : "stdio" }));
    }, []);

    const handleAuthTypeChange = useCallback((value: string) => {
      setDraft((prev) => ({
        ...prev,
        authType: value === "oauth" ? "oauth" : "headers"
      }));
    }, []);

    const handleEnabledChange = useCallback((enabled: boolean) => {
      setDraft((prev) => ({ ...prev, enabled }));
    }, []);

    const handleServerSignIn = useCallback(
      (server: McpServerConfig) => {
        if (server.transport.type !== "http") return;
        const auth =
          "auth" in server.transport ? server.transport.auth : undefined;
        void mcpOAuth.startConnect({
          serverId: server.id,
          mcpUrl: server.transport.url,
          name: server.name,
          scopes: auth?.type === "oauth" ? auth.scopes : undefined
        });
      },
      [mcpOAuth]
    );

    const handleServerDisconnect = useCallback(
      (server: McpServerConfig) => {
        void mcpOAuth.disconnectConnection(server.id, server.name);
      },
      [mcpOAuth]
    );

    const servers = data?.servers ?? [];
    const stdioEnabled = data?.stdio_enabled ?? true;
    const draftIdError = idError(draft.id);
    const duplicateId =
      !editingId && servers.some((s) => s.id === draft.id);
    const oauthAuthorizationHeaderConflict =
      draft.type === "http" &&
      draft.authType === "oauth" &&
      hasAuthorizationHeader(parseKeyValues(draft.headers));
    const transportError =
      draft.type === "http"
        ? urlError(draft.url)
        : !stdioEnabled
          ? t("screens4_3.externalMcp.stdioUnavailable")
          : draft.command.trim()
            ? null
            : t("screens4_3.externalMcp.commandRequired");
    const translatedIdError = draftIdError ? t(`screens4_3.externalMcp.idErrors.${draftIdError}`) : undefined;
    const translatedUrlError = transportError && draft.type === "http"
      ? t(`screens4_3.externalMcp.urlErrors.${transportError}`)
      : undefined;
    const transportOptions = [
      { value: "stdio", label: t("screens4_3.externalMcp.commandStdio") },
      { value: "http", label: t("screens4_3.externalMcp.httpUrl") }
    ];
    const authOptions = [
      {
        value: "headers",
        label: t("externalMcpOAuth.authHeaders", {
          defaultValue: "Headers / API token"
        })
      },
      {
        value: "oauth",
        label: t("externalMcpOAuth.authOAuth", {
          defaultValue: "OAuth 2.1 sign-in"
        })
      }
    ];

    const handleSave = useCallback(() => {
      saveMutation.mutate(configFrom(draft));
    }, [draft, saveMutation]);

    const confirmDelete = useCallback(() => {
      if (pendingDelete) deleteMutation.mutate(pendingDelete.id);
    }, [deleteMutation, pendingDelete]);

    const handleCancelDelete = useCallback(() => setPendingDelete(null), []);

    return (
      <FlexColumn gap={SPACING.lg} className="settings-section external-mcp-section">
        <Text
          component="h2"
          size="big"
          id="external-mcp-servers"
          className="settings-heading"
        >
          {t("screens4_3.externalMcp.heading")}
        </Text>
        <FlexRow
          align="flex-start"
          justify="space-between"
          gap={SPACING.lg}
          wrap
        >
          <Caption color="secondary" sx={{ flex: 1, minWidth: 0 }}>
            {t("screens4_3.externalMcp.description")}
          </Caption>
          <EditorButton
            variant="outlined"
            color="inherit"
            startIcon={<AddIcon />}
            onClick={handleAdd}
            sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
          >
            {t("screens4_3.externalMcp.addServer")}
          </EditorButton>
        </FlexRow>

        <McpOAuthPresetCards oauthState={mcpOAuth} />

        {servers.length === 0 ? (
          <EmptyState
            variant="no-results"
            title={t("screens4_3.externalMcp.emptyTitle")}
            description={t("screens4_3.externalMcp.emptyDescription")}
          />
        ) : (
          <FlexColumn gap={SPACING.md}>
            {servers.map((server) => (
              <ServerRow
                key={server.id}
                server={server}
                connection={mcpOAuth.connectionByServerId.get(server.id)}
                isConnecting={mcpOAuth.connectingServerId === server.id}
                onSignIn={handleServerSignIn}
                onDisconnect={handleServerDisconnect}
                onEdit={handleEdit}
                onDelete={setPendingDelete}
                onProbe={handleProbe}
                onToggle={handleToggle}
                probing={probingId === server.id}
                probe={probes[server.id] ?? null}
              />
            ))}
          </FlexColumn>
        )}

        <Dialog
          open={dialogOpen}
          onClose={handleClose}
          fullWidth
          title={editingId ? t("screens4_3.externalMcp.editTitle") : t("screens4_3.externalMcp.addTitle")}
          onConfirm={handleSave}
          confirmText={editingId ? t("screens4_3.common.save") : t("screens4_3.common.add")}
          confirmDisabled={
            Boolean(draftIdError) ||
            Boolean(transportError) ||
            duplicateId ||
            oauthAuthorizationHeaderConflict
          }
        >
          <FlexColumn gap={SPACING.lg}>
            <TextInput
              label={t("screens4_3.common.name")}
              value={draft.name}
              onChange={handleNameChange}
              fullWidth
              placeholder="Blender"
              autoFocus
              variant="outlined"
              size="small"
            />
            <TextInput
              label={t("screens4_3.externalMcp.id")}
              value={draft.id}
              onChange={field("id")}
              fullWidth
              disabled={Boolean(editingId)}
              placeholder="blender"
              variant="outlined"
              size="small"
              errorMessage={
                duplicateId
                  ? t("screens4_3.externalMcp.duplicateId")
                  : translatedIdError
              }
              helperText={t("screens4_3.externalMcp.toolNameHelp", { toolName: `${MCP_TOOL_PREFIX}${draft.id || "id"}_<tool>` })}
            />
            <SelectField
              label={t("screens4_3.externalMcp.connection")}
              value={draft.type}
              onChange={handleTypeChange}
              options={transportOptions}
              size="small"
              variant="outlined"
              description={
                stdioEnabled
                  ? undefined
                  : t("screens4_3.externalMcp.httpOnlyDeployment")
              }
            />
            {draft.type === "stdio" ? (
              <>
                <TextInput
                  label={t("screens4_3.externalMcp.command")}
                  value={draft.command}
                  onChange={field("command")}
                  fullWidth
                  placeholder="uvx"
                  variant="outlined"
                  size="small"
                  errorMessage={transportError ?? undefined}
                />
                <TextInput
                  label={t("screens4_3.externalMcp.arguments")}
                  value={draft.args}
                  onChange={field("args")}
                  fullWidth
                  multiline
                  rows={2}
                  placeholder="blender-mcp"
                  variant="outlined"
                  size="small"
                  helperText={t("screens4_3.externalMcp.argumentsHelp")}
                />
                <TextInput
                  label={t("screens4_3.externalMcp.environment")}
                  value={draft.env}
                  onChange={field("env")}
                  fullWidth
                  multiline
                  rows={3}
                  placeholder={"HF_TOKEN=${HF_TOKEN}\nDEBUG=1"}
                  variant="outlined"
                  size="small"
                  helperText={t("screens4_3.externalMcp.secretValuesHelp")}
                />
                <TextInput
                  label={t("screens4_3.externalMcp.workingDirectory")}
                  value={draft.cwd}
                  onChange={field("cwd")}
                  fullWidth
                  placeholder={t("screens4_3.common.optional")}
                  variant="outlined"
                  size="small"
                />
              </>
            ) : (
              <>
                <TextInput
                  label={t("screens4_3.externalMcp.url")}
                  value={draft.url}
                  onChange={field("url")}
                  fullWidth
                  placeholder="https://huggingface.co/mcp"
                  variant="outlined"
                  size="small"
                  errorMessage={translatedUrlError}
                  helperText={t("screens4_3.externalMcp.urlHelp")}
                />
                <SelectField
                  label={t("externalMcpOAuth.authentication", {
                    defaultValue: "Authentication"
                  })}
                  value={draft.authType}
                  onChange={handleAuthTypeChange}
                  options={authOptions}
                  size="small"
                  variant="outlined"
                />
                {draft.authType === "oauth" && (
                  <TextInput
                    label={t("externalMcpOAuth.scopesLabel", {
                      defaultValue: "Scopes (optional)"
                    })}
                    value={draft.oauthScopes}
                    onChange={field("oauthScopes")}
                    fullWidth
                    placeholder="generation.create generation.read"
                    variant="outlined"
                    size="small"
                    helperText={t("externalMcpOAuth.scopesHelp", {
                      defaultValue:
                        "Space-separated scopes to request. Leave blank to choose scopes from the server during sign-in."
                    })}
                  />
                )}
                <TextInput
                  label={t("screens4_3.externalMcp.headers")}
                  value={draft.headers}
                  onChange={field("headers")}
                  fullWidth
                  multiline
                  rows={3}
                  placeholder={
                    draft.authType === "oauth"
                      ? "X-Custom-Header=value"
                      : "Authorization=Bearer ${HF_TOKEN}"
                  }
                  variant="outlined"
                  size="small"
                  errorMessage={
                    oauthAuthorizationHeaderConflict
                      ? t("externalMcpOAuth.noAuthorizationHeaderWithOAuth", {
                          defaultValue:
                            "OAuth MCP servers cannot also define a static Authorization header."
                        })
                      : undefined
                  }
                  helperText={t("screens4_3.externalMcp.secretValuesHelp")}
                />
              </>
            )}
            <LabeledSwitch
              label={t("screens4_3.externalMcp.enabled")}
              checked={draft.enabled}
              onChange={handleEnabledChange}
              size="small"
            />
          </FlexColumn>
        </Dialog>

        <ConfirmDialog
          open={Boolean(pendingDelete)}
          title={t("screens4_3.externalMcp.removeTitle")}
          content={t("screens4_3.externalMcp.removeConfirm", { name: pendingDelete?.name ?? "" })}
          confirmText={t("screens4_3.common.remove")}
          cancelText={t("screens4_3.common.cancel")}
          destructive
          onConfirm={confirmDelete}
          onClose={handleCancelDelete}
        />
      </FlexColumn>
    );
  }
);

export default ExternalMcpServersSection;
