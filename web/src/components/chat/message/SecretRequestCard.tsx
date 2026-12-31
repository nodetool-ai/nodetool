import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRoundedIcon, CloseOutlinedIcon } from "@nodetool-ai/ui/icons";
import { EditorButton } from "../../editor_ui";
import ErrorBanner from "../../support/ErrorBanner";
import { FlexRow, Text, TextInput, Card, CardBody, CardHeader } from "../../ui_primitives";
import useSecretsStore from "../../../stores/SecretsStore";
import { noteProviderKeySaved } from "../../../lib/funnelAnalytics";
import type {
  PendingSecretRequest,
  SecretRequestOutcome
} from "../../../stores/GlobalChatStore";
import "./SecretRequestCard.css";

interface SecretRequestCardProps {
  approvalId: string;
  request: PendingSecretRequest;
  onResolve: (approvalId: string, outcome: SecretRequestOutcome) => void;
}

/** Only an https link is rendered as one; anything else stays inert text. */
function safeHelpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/**
 * The bespoke dialog behind the `request_secret` capability.
 *
 * Sandboxed code can ask for a credential but cannot supply one. What it sends
 * is a name and a reason; the user types the value here, and this card saves it
 * with the ordinary `settings.secrets.upsert` call before answering the request
 * with `saved` or `declined`. The value goes to the secret store and nowhere
 * else — not into the websocket frame, the thread, or the model's context.
 */
const SecretRequestCard: React.FC<SecretRequestCardProps> = ({
  approvalId,
  request,
  onResolve
}) => {
  const { t } = useTranslation();
  const updateSecret = useSecretsStore((s) => s.updateSecret);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const helpUrl = safeHelpUrl(request.help_url);
  const canSave = value.trim().length > 0 && !saving;

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setValue(e.target.value);
      setError(null);
    },
    []
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await updateSecret(request.key, value.trim());
      noteProviderKeySaved(request.key, "chat_request");
      setValue("");
      onResolve(approvalId, "saved");
    } catch (err) {
      // The request stays open: the run is still waiting, and the user can
      // correct a paste and try again rather than losing the turn.
      setError(
        err instanceof Error
          ? err.message
          : t("i18n-next108.secretRequestCard.couldNotSaveKey")
      );
      setSaving(false);
    }
  }, [approvalId, onResolve, request.key, t, updateSecret, value]);

  const handleDecline = useCallback(() => {
    setValue("");
    onResolve(approvalId, "declined");
  }, [approvalId, onResolve]);

  return (
    <Card
      variant="inline"
     
      className="secret-request-card nt-web-secret-request-card-3bc134-styles"
      role="group"
    >
      <CardHeader
        divided
        icon={<KeyRoundedIcon fontSize="small" />}
        title={t("i18n-next108.secretRequestCard.enterCredential")}
        subtitle={t("i18n-next108.secretRequestCard.credentialSubtitle")}
        trailing={<span className="secret-request-key">{request.key}</span>}
      />
      <CardBody className="secret-request-body">
        {request.reason && (
          <Text size="small" color="secondary">
            {request.reason}
          </Text>
        )}
        {request.description && (
          <Text size="smaller" color="secondary">
            {request.description}
          </Text>
        )}
        {helpUrl && (
          <a
            className="secret-request-link"
            href={helpUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            {t("i18n-next108.secretRequestCard.whereToGetKey")}
          </a>
        )}
      </CardBody>
      <div className="secret-request-footer">
        <TextInput
          size="small"
          compact
          type="password"
          autoComplete="off"
          label={request.key}
          placeholder={t("i18n-next108.secretRequestCard.pasteKey")}
          value={value}
          onChange={handleChange}
          disabled={saving}
        />
        {error && (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: t("i18n-next108.secretRequestCard.saveFailed"),
              errorText: error
            }}
          >
            {error}
          </ErrorBanner>
        )}
        <FlexRow gap={1} align="center" justify="flex-end">
          <EditorButton
            variant="outlined"
            density="normal"
            onClick={handleDecline}
            startIcon={<CloseOutlinedIcon />}
          >
            {t("i18n-next108.secretRequestCard.notNow")}
          </EditorButton>
          <EditorButton
            variant="contained"
            color="primary"
            density="normal"
            disabled={!canSave}
            loading={saving}
            onClick={handleSave}
            startIcon={<KeyRoundedIcon />}
          >
            {saving
              ? t("i18n-next108.secretRequestCard.saving")
              : t("i18n-next108.secretRequestCard.saveKey")}
          </EditorButton>
        </FlexRow>
      </div>
    </Card>
  );
};

export default memo(SecretRequestCard);
