/**
 * The Create and Home prompt bar adapter.
 *
 * Delegates the entire prompt UI — mode switch, model & setting chips, price
 * line, reference attachments, `@` mentions, paste/drop uploads, voice
 * dictation, prompt history, and Enter-to-send — to the shared `PromptBar`.
 * This wrapper only binds `CreateViewStore` drafts and submits batches via
 * `submitCreateBatch`.
 */
import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import useMediaGenerationStore from "../../stores/MediaGenerationStore";
import {
  createDraftOf,
  useCreateViewStore,
  type CreateKind,
  type CreateMode,
  type CreateReference,
  type InferCreateModeOptions
} from "../../stores/CreateViewStore";
import PromptBar, {
  type PromptAttachment,
  type PromptKind,
  type PromptMode,
  type PromptSubmitPayload
} from "../chat/composer/PromptBar";
import {
  attachmentFromReference,
  attachmentToCreateReference
} from "../chat/composer/promptAttachment";
import ErrorBanner from "../support/ErrorBanner";
import { buildCreateBatch } from "./createRequest";
import { submitCreateBatch } from "./submitCreateBatch";

interface CreatePromptBarProps {
  promptRef: React.Ref<HTMLTextAreaElement>;
  /** The tab's draft key in CreateViewStore. */
  sessionId: string;
  /** Fields every take of this tab carries: its thread and project. */
  requestTags?: Readonly<Record<string, string>>;
  /** Called with the prompt once a press has sent at least one take. */
  onSent?: (prompt: string) => void;
  /**
   * True when anchored to the bottom over the Home feed: variable trays
   * (banners, references) expand above the mode controls so switching modes
   * never shifts the mode buttons, prompt, or Generate row.
   */
  floating?: boolean;
}

const CreatePromptBar = ({
  promptRef,
  sessionId,
  requestTags,
  onSent,
  floating = false
}: CreatePromptBarProps) => {
  const { t } = useTranslation();
  const mode = useCreateViewStore((s) => createDraftOf(s, sessionId).mode);
  const prompt = useCreateViewStore((s) => createDraftOf(s, sessionId).prompt);
  const batch = useCreateViewStore((s) => createDraftOf(s, sessionId).batch);
  const references = useCreateViewStore(
    (s) => createDraftOf(s, sessionId).references
  );

  const setModeAction = useCreateViewStore((s) => s.setMode);
  const setKindAction = useCreateViewStore((s) => s.setKind);
  const setPromptAction = useCreateViewStore((s) => s.setPrompt);
  const setBatchAction = useCreateViewStore((s) => s.setBatch);
  const addReferencesAction = useCreateViewStore((s) => s.addReferences);
  const removeReferenceAction = useCreateViewStore((s) => s.removeReference);

  const [submitting, setSubmitting] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const handleModeChange = useCallback(
    (next: PromptMode) => {
      if (next !== "chat") {
        setModeAction(sessionId, next as CreateMode);
      }
    },
    [setModeAction, sessionId]
  );

  const handleKindChange = useCallback(
    (next: PromptKind, options?: InferCreateModeOptions) => {
      if (next !== "chat") {
        setKindAction(sessionId, next as CreateKind, options);
      }
    },
    [setKindAction, sessionId]
  );

  const handlePromptChange = useCallback(
    (next: string) => setPromptAction(sessionId, next),
    [setPromptAction, sessionId]
  );

  const handleBatchChange = useCallback(
    (next: number) => setBatchAction(sessionId, next),
    [setBatchAction, sessionId]
  );

  const attachments = useMemo<PromptAttachment[]>(
    () => references.map(attachmentFromReference),
    [references]
  );

  const handleAddAttachments = useCallback(
    (added: readonly PromptAttachment[]) => {
      const refs = added
        .map(attachmentToCreateReference)
        .filter((item): item is CreateReference => item !== null);
      if (refs.length > 0) {
        addReferencesAction(sessionId, refs);
      }
    },
    [addReferencesAction, sessionId]
  );

  const handleRemoveAttachment = useCallback(
    (assetId: string) => removeReferenceAction(sessionId, assetId),
    [removeReferenceAction, sessionId]
  );

  const clearError = useCallback(() => setSendError(null), []);

  const handleSubmit = useCallback(
    async (payload: PromptSubmitPayload) => {
      if (payload.mode === "chat") {
        return false;
      }
      setSubmitting(true);
      setSendError(null);
      const settings = useMediaGenerationStore.getState();
      const requests = buildCreateBatch(
        payload.mode,
        settings,
        payload.prompt,
        payload.batch,
        payload.references,
        undefined,
        { imageReferences: payload.supportsImageReferences }
      ).map((request) => ({ ...request, ...requestTags }));
      const result = await submitCreateBatch(requests);
      setSubmitting(false);
      if (result.sent.length > 0) {
        onSent?.(payload.prompt);
      }
      if (result.error) {
        setSendError(
          t("create_view.sendFailed", {
            sent: result.sent.length,
            count: requests.length
          })
        );
      }
      return result.sent.length > 0;
    },
    [requestTags, onSent, t]
  );

  const errorBanner = sendError ? (
    <ErrorBanner
      report={{
        source: "operation-failure",
        summary: "Create view could not start a generation",
        errorText: sendError
      }}
      onDismiss={clearError}
    >
      {sendError}
    </ErrorBanner>
  ) : null;

  return (
    <PromptBar
      allowChat={false}
      mode={mode}
      onModeChange={handleModeChange}
      onKindChange={handleKindChange}
      value={prompt}
      onValueChange={handlePromptChange}
      textareaRef={promptRef}
      autoFocus={false}
      attachments={attachments}
      onAddAttachments={handleAddAttachments}
      onRemoveAttachment={handleRemoveAttachment}
      projectId={requestTags?.project_id}
      batch={batch}
      onBatchChange={handleBatchChange}
      onSubmit={handleSubmit}
      isSubmitting={submitting}
      enableQueue={false}
      clearOnSubmit={false}
      surface="embedded"
      floating={floating}
      errorBanner={errorBanner}
      onClearError={clearError}
      containerClassName="create-prompt-bar"
    />
  );
};

export default memo(CreatePromptBar);
