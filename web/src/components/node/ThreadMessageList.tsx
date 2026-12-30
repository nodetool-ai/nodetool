import React, { memo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Message, ToolCall } from "../../stores/ApiTypes";
import MarkdownRenderer from "../../utils/MarkdownRenderer";
import { MessageContentRenderer } from "../chat/message/MessageContentRenderer";
import isEqual from "../../utils/isEqual";
import { formatToolName } from "../../utils/formatUtils";
import { isString } from "../../utils/typePredicates";
import "./ThreadMessageList.css";

type ChatViewProps = {
  messages: Array<Message>;
};

const ToolCallsView: React.FC<{ toolCalls?: ToolCall[] | null }> = memo(({
  toolCalls
}) => {
  const { t } = useTranslation();
  if (!toolCalls || toolCalls.length === 0) {return null;}
  return (
    <div className="tool-calls">
      {toolCalls.map((tc, idx) => {
        const stableKey = tc.id || `tool-${tc.name}-${idx}`;
        return (
          <div key={stableKey} className="tool-call">
            <div className="tool-call__header">
              <span className="tool-call__badge">{t("i18n-next112.threadMessage.agentTask")}</span>
              <span className="tool-call__name">
                {tc.name ? formatToolName(tc.name) : t("i18n-next112.threadMessage.agentTask")}
              </span>
            </div>
            {tc.message && (
              <div className="tool-call__message">
                <MarkdownRenderer content={tc.message} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

const renderTextContent = (text: string, index: number) => (
  <MarkdownRenderer key={`text-${index}`} content={text} />
);

const MessageView: React.FC<{ msg: Message }> = memo(({ msg }) => {
  let messageClass = "chat-message";

  if (msg.role === "user") {
    messageClass += " user";
  } else if (msg.role === "assistant") {
    messageClass += " assistant";
  } else if (msg.role === "tool") {
    messageClass += " tool";
  }
  return (
    <li className={messageClass}>
      {msg.role === "assistant" && msg.tool_calls && (
        <ToolCallsView toolCalls={msg.tool_calls} />
      )}
      {isString(msg.content) && (
        <MarkdownRenderer content={msg.content} />
      )}
      {Array.isArray(msg.content) &&
        msg.content.map((c, i) =>
          // `thought` blocks belong to the chat's reasoning UI, which this
          // node-output list does not render, and they are outside the
          // `MessageContent` union the renderer takes.
          c.type === "thought" ? null : (
            <MessageContentRenderer
              key={`content-${i}`}
              content={c}
              index={i}
              renderTextContent={renderTextContent}
            />
          )
        )}
    </li>
  );
});

const ThreadMessageList: React.FC<ChatViewProps> = ({ messages }) => {
  const messagesListRef = useRef<HTMLUListElement | null>(null);

  return (
    <div className="nt-thread-message-list">
      <ul className="messages" ref={messagesListRef}>
        {messages.map((msg) => (
          <MessageView key={msg.id} msg={msg} />
        ))}
      </ul>
    </div>
  );
};

export default memo(ThreadMessageList, isEqual);
