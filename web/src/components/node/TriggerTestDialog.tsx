import React, { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Checkbox,
  Dialog,
  FieldError,
  FlexColumn,
  FlexRow,
  SelectField,
  SPACING,
  TextArea,
  TextInput,
  type SelectOption
} from "../ui_primitives";

export type TriggerTestKind = "webhook" | "email" | "file_watch";

export interface TriggerTestDraft {
  method: string;
  path: string;
  body: string;
  headers: string;
  query: string;
  emailFrom: string;
  emailSubject: string;
  emailBody: string;
  emailMessageId: string;
  fileEvent: string;
  filePath: string;
  fileDestPath: string;
  fileIsDirectory: boolean;
}

export type TriggerTestPayload =
  | {
      method: string;
      path: string;
      body: unknown;
      headers: Record<string, unknown>;
      query: Record<string, unknown>;
    }
  | {
      source: "email";
      email: {
        from: string;
        subject: string;
        body: string;
        date: string;
        message_id: string;
      };
    }
  | {
      event: string;
      path: string;
      dest_path: string;
      is_directory: boolean;
    };

export function triggerTestKindForNodeType(
  nodeType: string
): TriggerTestKind | null {
  if (nodeType === "nodetool.triggers.WebhookTrigger") {
    return "webhook";
  }
  if (nodeType === "lib.mail.EmailTrigger") {
    return "email";
  }
  if (nodeType === "nodetool.triggers.FileWatchTrigger") {
    return "file_watch";
  }
  return null;
}

function makeDefaultDraft(defaultFilePath?: string): TriggerTestDraft {
  const cleaned = (defaultFilePath ?? "").trim();
  const initialFilePath =
    cleaned && cleaned !== "."
      ? `${cleaned.replace(/\/+$/, "")}/sample.txt`
      : "/tmp/sample.txt";
  return {
    method: "POST",
    path: "/webhook",
    body: "{}",
    headers: "{}",
    query: "{}",
    emailFrom: "sender@example.com",
    emailSubject: "Test email",
    emailBody: "Hello from test trigger",
    emailMessageId: "",
    fileEvent: "created",
    filePath: initialFilePath,
    fileDestPath: "",
    fileIsDirectory: false
  };
}

const METHOD_OPTIONS: readonly SelectOption[] = [
  { value: "POST", label: "POST" },
  { value: "GET", label: "GET" },
  { value: "PUT", label: "PUT" },
  { value: "PATCH", label: "PATCH" },
  { value: "DELETE", label: "DELETE" }
];

const FILE_EVENT_OPTIONS: readonly SelectOption[] = [
  { value: "created", label: "created" },
  { value: "modified", label: "modified" },
  { value: "deleted", label: "deleted" },
  { value: "moved", label: "moved" }
];

const MONO_INPUT_SX = {
  "& textarea": { fontFamily: "var(--fontFamilyMono, monospace)" }
} as const;

const METHOD_FIELD_SX = {
  minWidth: 112,
  flexShrink: 0
} as const;

const GROW_SX = {
  flex: 1,
  minWidth: 0
} as const;

const DIALOG_CONTENT_SX = {
  paddingTop: SPACING.sm
} as const;

/** Remember the last test payload per trigger node across dialog opens. */
const draftsByNodeId = new Map<string, TriggerTestDraft>();

export function parseWebhookBody(
  raw: string
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: {} };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown };
  } catch (err) {
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `Body is not valid JSON: ${message}` };
    }
    return { ok: true, value: raw };
  }
}

export function parseWebhookJsonObject(
  raw: string,
  label: string
):
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: `${label} must be a JSON object.` };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `${label} is not valid JSON: ${message}` };
  }
}

interface TriggerTestDialogProps {
  open: boolean;
  nodeId: string;
  kind: TriggerTestKind;
  defaultFilePath?: string;
  onClose: () => void;
  onFire: (payload: TriggerTestPayload) => void;
}

const DIALOG_TITLE_BY_KIND: Record<TriggerTestKind, string> = {
  webhook: "Test webhook payload",
  email: "Test email payload",
  file_watch: "Test file watch event"
};

const TriggerTestDialogInner: React.FC<TriggerTestDialogProps> = ({
  open,
  nodeId,
  kind,
  defaultFilePath,
  onClose,
  onFire
}) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<TriggerTestDraft>(
    () => draftsByNodeId.get(nodeId) ?? makeDefaultDraft(defaultFilePath)
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setDraft(draftsByNodeId.get(nodeId) ?? makeDefaultDraft(defaultFilePath));
    setError(null);
  }, [open, nodeId, defaultFilePath]);

  const updateDraft = useCallback(
    <K extends keyof TriggerTestDraft>(key: K, value: TriggerTestDraft[K]) => {
      setDraft((prev) => ({ ...prev, [key]: value }));
      setError(null);
    },
    []
  );

  const handleConfirm = useCallback(() => {
    if (kind === "email") {
      const from = draft.emailFrom.trim();
      if (!from) {
        setError("From address is required.");
        return;
      }
      const messageId =
        draft.emailMessageId.trim() || `test-${Date.now()}`;
      draftsByNodeId.set(nodeId, { ...draft, emailFrom: from });
      setError(null);
      onFire({
        source: "email",
        email: {
          from,
          subject: draft.emailSubject,
          body: draft.emailBody,
          date: new Date().toISOString(),
          message_id: messageId
        }
      });
      onClose();
      return;
    }

    if (kind === "file_watch") {
      const filePath = draft.filePath.trim();
      if (!filePath) {
        setError("Path is required.");
        return;
      }
      const fileEvent = draft.fileEvent || "created";
      const destPath =
        fileEvent === "moved" ? draft.fileDestPath.trim() : "";
      draftsByNodeId.set(nodeId, {
        ...draft,
        fileEvent,
        filePath,
        fileDestPath: draft.fileDestPath.trim()
      });
      setError(null);
      onFire({
        event: fileEvent,
        path: filePath,
        dest_path: destPath,
        is_directory: draft.fileIsDirectory
      });
      onClose();
      return;
    }

    const bodyResult = parseWebhookBody(draft.body);
    if (!bodyResult.ok) {
      setError(bodyResult.error);
      return;
    }
    const headersResult = parseWebhookJsonObject(draft.headers, "Headers");
    if (!headersResult.ok) {
      setError(headersResult.error);
      return;
    }
    const queryResult = parseWebhookJsonObject(draft.query, "Query");
    if (!queryResult.ok) {
      setError(queryResult.error);
      return;
    }
    const normalizedPath = draft.path.trim() || "/webhook";
    const normalizedMethod = draft.method || "POST";
    draftsByNodeId.set(nodeId, {
      ...draft,
      method: normalizedMethod,
      path: normalizedPath
    });
    setError(null);
    onFire({
      method: normalizedMethod,
      path: normalizedPath,
      body: bodyResult.value,
      headers: headersResult.value,
      query: queryResult.value
    });
    onClose();
  }, [draft, kind, nodeId, onClose, onFire]);

  const handleMethodChange = useCallback(
    (value: string) => updateDraft("method", value),
    [updateDraft]
  );
  const handlePathChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      updateDraft("path", event.target.value),
    [updateDraft]
  );
  const handleBodyChange = useCallback(
    (value: string) => updateDraft("body", value),
    [updateDraft]
  );
  const handleHeadersChange = useCallback(
    (value: string) => updateDraft("headers", value),
    [updateDraft]
  );
  const handleQueryChange = useCallback(
    (value: string) => updateDraft("query", value),
    [updateDraft]
  );
  const handleEmailFromChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      updateDraft("emailFrom", event.target.value),
    [updateDraft]
  );
  const handleEmailMessageIdChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      updateDraft("emailMessageId", event.target.value),
    [updateDraft]
  );
  const handleEmailSubjectChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      updateDraft("emailSubject", event.target.value),
    [updateDraft]
  );
  const handleEmailBodyChange = useCallback(
    (value: string) => updateDraft("emailBody", value),
    [updateDraft]
  );
  const handleFileEventChange = useCallback(
    (value: string) => updateDraft("fileEvent", value),
    [updateDraft]
  );
  const handleFilePathChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      updateDraft("filePath", event.target.value),
    [updateDraft]
  );
  const handleFileDestPathChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      updateDraft("fileDestPath", event.target.value),
    [updateDraft]
  );
  const handleFileIsDirChange = useCallback(
    (_event: React.ChangeEvent<HTMLInputElement>, checked: boolean) =>
      updateDraft("fileIsDirectory", checked),
    [updateDraft]
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={DIALOG_TITLE_BY_KIND[kind]}
      onConfirm={handleConfirm}
      confirmText={t("i18n-next5.triggers.fireNow")}
      maxWidth="sm"
      fullWidth
    >
      <FlexColumn gap={SPACING.md} sx={DIALOG_CONTENT_SX}>
        {kind === "webhook" && (
          <>
            <FlexRow gap={SPACING.md} align="flex-start">
              <div style={METHOD_FIELD_SX}>
                <SelectField
                  label="Method"
                  value={draft.method}
                  onChange={handleMethodChange}
                  options={METHOD_OPTIONS}
                  size="small"
                />
              </div>
              <div style={GROW_SX}>
                <TextInput
                  label="Path"
                  value={draft.path}
                  onChange={handlePathChange}
                  placeholder="/webhook"
                  fullWidth
                />
              </div>
            </FlexRow>

            <TextArea
              label="Body (JSON or text)"
              value={draft.body}
              onChange={handleBodyChange}
              minRows={5}
              maxRows={12}
              assist={false}
              placeholder='{"event": "test"}'
              fullWidth
              sx={MONO_INPUT_SX}
            />

            <FlexRow gap={SPACING.md} align="flex-start">
              <div style={GROW_SX}>
                <TextArea
                  label="Headers (JSON)"
                  value={draft.headers}
                  onChange={handleHeadersChange}
                  minRows={3}
                  maxRows={6}
                  assist={false}
                  placeholder='{"content-type": "application/json"}'
                  fullWidth
                  sx={MONO_INPUT_SX}
                />
              </div>
              <div style={GROW_SX}>
                <TextArea
                  label="Query (JSON)"
                  value={draft.query}
                  onChange={handleQueryChange}
                  minRows={3}
                  maxRows={6}
                  assist={false}
                  placeholder="{}"
                  fullWidth
                  sx={MONO_INPUT_SX}
                />
              </div>
            </FlexRow>
          </>
        )}

        {kind === "email" && (
          <>
            <FlexRow gap={SPACING.md} align="flex-start">
              <div style={GROW_SX}>
                <TextInput
                  label="From"
                  value={draft.emailFrom}
                  onChange={handleEmailFromChange}
                  placeholder="sender@example.com"
                  fullWidth
                />
              </div>
              <div style={GROW_SX}>
                <TextInput
                  label="Message ID (optional)"
                  value={draft.emailMessageId}
                  onChange={handleEmailMessageIdChange}
                  placeholder="Auto-generated"
                  fullWidth
                />
              </div>
            </FlexRow>

            <TextInput
              label="Subject"
              value={draft.emailSubject}
              onChange={handleEmailSubjectChange}
              placeholder="Test email"
              fullWidth
            />

            <TextArea
              label="Body"
              value={draft.emailBody}
              onChange={handleEmailBodyChange}
              minRows={5}
              maxRows={12}
              assist={false}
              placeholder="Message content..."
              fullWidth
            />
          </>
        )}

        {kind === "file_watch" && (
          <>
            <SelectField
              label="Event"
              value={draft.fileEvent}
              onChange={handleFileEventChange}
              options={FILE_EVENT_OPTIONS}
              size="small"
            />

            <TextInput
              label="Path"
              value={draft.filePath}
              onChange={handleFilePathChange}
              placeholder="/path/to/file.txt"
              fullWidth
            />

            {draft.fileEvent === "moved" && (
              <TextInput
                label="Destination path"
                value={draft.fileDestPath}
                onChange={handleFileDestPathChange}
                placeholder="/path/to/renamed.txt"
                fullWidth
              />
            )}

            <Checkbox
              label="Is directory"
              checked={draft.fileIsDirectory}
              onChange={handleFileIsDirChange}
            />
          </>
        )}

        {error && <FieldError>{error}</FieldError>}
      </FlexColumn>
    </Dialog>
  );
};

export const TriggerTestDialog = memo(TriggerTestDialogInner);
TriggerTestDialog.displayName = "TriggerTestDialog";

export default TriggerTestDialog;
