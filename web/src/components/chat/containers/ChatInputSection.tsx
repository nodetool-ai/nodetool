import { memo, type ReactNode } from "react";
import MediaChatComposer from "../composer/MediaChatComposer";
import { LanguageModel, MessageContent } from "../../../stores/ApiTypes";
import {
  type ChatCommand,
  type ChatStatus
} from "../types/chat.types";
import type { MediaGenerationRequest } from "../types/media.types";
import "./ChatInputSection.css";

type ChatInputSectionProps = {
  status: ChatStatus;
  onSendMessage: (
    content: MessageContent[],
    prompt: string,
    mediaGeneration?: MediaGenerationRequest
  ) => Promise<void | boolean> | void | boolean;
  /** Thread commands the composer's `/` menu offers. */
  commands?: readonly ChatCommand[];
  onStop?: () => void;
  selectedModel?: LanguageModel;
  onModelChange?: (model: LanguageModel) => void;
  allowedProviders?: string[];
  requireToolSupport?: boolean;
  /** Override the composer's textarea placeholder. */
  placeholder?: string;
  hideModelPicker?: boolean;
  /** Thread this composer writes to; used to pick up a seeded prompt. */
  threadId?: string | null;
  /** Docked on the composer's top edge, such as the task list. */
  aboveComposer?: ReactNode;
};

const ChatInputSection = ({
  status,
  onSendMessage,
  commands,
  onStop,
  selectedModel,
  onModelChange,
  allowedProviders,
  requireToolSupport,
  placeholder,
  hideModelPicker,
  threadId,
  aboveComposer
}: ChatInputSectionProps) => {
  const isLoading = status === "loading";
  const isStreaming = status === "streaming";
  return (
    <div className="chat-input-section">
      {aboveComposer}
      <div className="chat-composer-wrapper">
        <MediaChatComposer
          isLoading={isLoading}
          isStreaming={isStreaming}
          onSendMessage={onSendMessage}
          commands={commands}
          onStop={onStop}
          selectedModel={selectedModel}
          onModelChange={onModelChange}
          allowedProviders={allowedProviders}
          requireToolSupport={requireToolSupport}
          placeholder={placeholder}
          hideModelPicker={hideModelPicker}
          threadId={threadId}
        />
      </div>
    </div>
  );
};

export default memo(ChatInputSection);
