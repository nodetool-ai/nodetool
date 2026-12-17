/**
 * Chat and editor-assistant adapter over the shared `PromptBar`.
 *
 * Exposes Chat alongside Image / Video / Audio generation, document & asset
 * attachments, `/` commands, voice dictation, prompt history, and message
 * queuing while keeping the existing `MediaChatComposer` prop contract for
 * `ChatInputSection`, `AssistantChatPanel`, and `CanvasMediaComposer`.
 */
import React, { memo, useCallback } from "react";
import type { LanguageModel, MessageContent } from "../../../stores/ApiTypes";
import type { MediaGenerationRequest } from "../../../stores/MediaGenerationStore";
import type { ChatCommand } from "../types/chat.types";
import PromptBar, { type PromptSubmitPayload } from "./PromptBar";

export interface MediaChatComposerProps {
  isLoading: boolean;
  isStreaming: boolean;
  onSendMessage: (
    content: MessageContent[],
    prompt: string,
    mediaGeneration?: MediaGenerationRequest
  ) => void | boolean | Promise<void | boolean>;
  /** Thread commands the `/` menu offers next to `/model` and `/mode`. */
  commands?: readonly ChatCommand[];
  onStop?: () => void;
  disabled?: boolean;
  selectedModel?: LanguageModel;
  onModelChange?: (model: LanguageModel) => void;
  allowedProviders?: string[];
  /** Hide non-tool-capable models in the language model picker. */
  requireToolSupport?: boolean;
  /** Focus the prompt textarea on mount. Defaults to true (chat panel). */
  autoFocus?: boolean;
  /** Override the auto-generated textarea placeholder. */
  placeholder?: string;
  /**
   * Hide model and mode controls. The Studio beginner shell pins the assistant
   * to a curated model, so there is nothing to pick.
   */
  hideModelPicker?: boolean;
  /** Thread this composer writes to (draft seeding, permissions, model). */
  threadId?: string | null;
}

const MediaChatComposer: React.FC<MediaChatComposerProps> = ({
  isLoading,
  isStreaming,
  onSendMessage,
  commands,
  onStop,
  disabled = false,
  selectedModel,
  onModelChange,
  allowedProviders,
  requireToolSupport,
  autoFocus = true,
  placeholder,
  hideModelPicker = false,
  threadId
}) => {
  const handleSubmit = useCallback(
    (payload: PromptSubmitPayload) => {
      if (payload.mode === "chat") {
        return onSendMessage(payload.content, payload.prompt);
      }
      return onSendMessage(
        payload.content,
        payload.prompt,
        payload.mediaGeneration
      );
    },
    [onSendMessage]
  );

  return (
    <PromptBar
      allowChat
      defaultMode="chat"
      allowDocuments
      selectedLanguageModel={selectedModel}
      onLanguageModelChange={onModelChange}
      allowedProviders={allowedProviders}
      requireToolSupport={requireToolSupport}
      hideModelPicker={hideModelPicker}
      commands={commands}
      threadId={threadId}
      autoFocus={autoFocus}
      placeholder={placeholder}
      isLoading={isLoading}
      isStreaming={isStreaming}
      onStop={onStop}
      disabled={disabled}
      enableQueue
      clearOnSubmit
      surface="card"
      onSubmit={handleSubmit}
    />
  );
};

export default memo(MediaChatComposer);
