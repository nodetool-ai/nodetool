import React, { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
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

export interface WebhookTestDraft {
  method: string;
  path: string;
  body: string;
  headers: string;
  query: string;
}

export interface WebhookTestPayload {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, unknown>;
  query: Record<string, unknown>;
}

const DEFAULT_DRAFT: WebhookTestDraft = {
  method: "POST",
  path: "/webhook",
  body: "{}",
  headers: "{}",
  query: "{}"
};

const METHOD_OPTIONS: readonly SelectOption[] = [
  { value: "POST", label: "POST" },
  { value: "GET", label: "GET" },
  { value: "PUT", label: "PUT" },
  { value: "PATCH", label: "PATCH" },
  { value: "DELETE", label: "DELETE" }
];

const BODY_INPUT_SX = {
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

/** Remember the last test payload per webhook node across dialog opens. */
const draftsByNodeId = new Map<string, WebhookTestDraft>();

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

interface WebhookTestDialogProps {
  open: boolean;
  nodeId: string;
  onClose: () => void;
  onFire: (payload: WebhookTestPayload) => void;
}

const WebhookTestDialogInner: React.FC<WebhookTestDialogProps> = ({
  open,
  nodeId,
  onClose,
  onFire
}) => {
  const { t } = useTranslation();
  const initial = draftsByNodeId.get(nodeId) ?? DEFAULT_DRAFT;
  const [method, setMethod] = useState(initial.method);
  const [path, setPath] = useState(initial.path);
  const [body, setBody] = useState(initial.body);
  const [headers, setHeaders] = useState(initial.headers);
  const [query, setQuery] = useState(initial.query);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const saved = draftsByNodeId.get(nodeId) ?? DEFAULT_DRAFT;
    setMethod(saved.method);
    setPath(saved.path);
    setBody(saved.body);
    setHeaders(saved.headers);
    setQuery(saved.query);
    setError(null);
  }, [open, nodeId]);

  const handleConfirm = useCallback(() => {
    const bodyResult = parseWebhookBody(body);
    if (!bodyResult.ok) {
      setError(bodyResult.error);
      return;
    }
    const headersResult = parseWebhookJsonObject(headers, "Headers");
    if (!headersResult.ok) {
      setError(headersResult.error);
      return;
    }
    const queryResult = parseWebhookJsonObject(query, "Query");
    if (!queryResult.ok) {
      setError(queryResult.error);
      return;
    }
    const normalizedPath = path.trim() || "/webhook";
    const normalizedMethod = method || "POST";
    draftsByNodeId.set(nodeId, {
      method: normalizedMethod,
      path: normalizedPath,
      body,
      headers,
      query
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
  }, [body, headers, method, nodeId, onClose, onFire, path, query]);

  const handlePathChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setPath(event.target.value);
      setError(null);
    },
    []
  );

  const handleBodyChange = useCallback((value: string) => {
    setBody(value);
    setError(null);
  }, []);

  const handleHeadersChange = useCallback((value: string) => {
    setHeaders(value);
    setError(null);
  }, []);

  const handleQueryChange = useCallback((value: string) => {
    setQuery(value);
    setError(null);
  }, []);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Test webhook payload"
      onConfirm={handleConfirm}
      confirmText={t("i18n-next5.triggers.fireNow")}
      maxWidth="sm"
      fullWidth
    >
      <FlexColumn gap={SPACING.md} sx={DIALOG_CONTENT_SX}>
        <FlexRow gap={SPACING.md} align="flex-start">
          <div style={METHOD_FIELD_SX}>
            <SelectField
              label="Method"
              value={method}
              onChange={setMethod}
              options={METHOD_OPTIONS}
              size="small"
            />
          </div>
          <div style={GROW_SX}>
            <TextInput
              label="Path"
              value={path}
              onChange={handlePathChange}
              placeholder="/webhook"
              fullWidth
            />
          </div>
        </FlexRow>

        <TextArea
          label="Body (JSON or text)"
          value={body}
          onChange={handleBodyChange}
          minRows={5}
          maxRows={12}
          assist={false}
          placeholder='{"event": "test"}'
          fullWidth
          sx={BODY_INPUT_SX}
        />

        <FlexRow gap={SPACING.md} align="flex-start">
          <div style={GROW_SX}>
            <TextArea
              label="Headers (JSON)"
              value={headers}
              onChange={handleHeadersChange}
              minRows={3}
              maxRows={6}
              assist={false}
              placeholder='{"content-type": "application/json"}'
              fullWidth
              sx={BODY_INPUT_SX}
            />
          </div>
          <div style={GROW_SX}>
            <TextArea
              label="Query (JSON)"
              value={query}
              onChange={handleQueryChange}
              minRows={3}
              maxRows={6}
              assist={false}
              placeholder="{}"
              fullWidth
              sx={BODY_INPUT_SX}
            />
          </div>
        </FlexRow>

        {error && <FieldError>{error}</FieldError>}
      </FlexColumn>
    </Dialog>
  );
};

export const WebhookTestDialog = memo(WebhookTestDialogInner);
WebhookTestDialog.displayName = "WebhookTestDialog";

export default WebhookTestDialog;
