#include "backend/ClaudeAgentChatBackend.h"
namespace nt::chat {
namespace {
CliChatBackend::Profile claudeProfile(ClaudeAgentChatBackend::Options options) {
  if (options.program.isEmpty()) {
    options.program = qEnvironmentVariable("CLAUDE_CLI_PATH", QStringLiteral("claude"));
  }
  return {.provider = QStringLiteral("claude_agent"),
          .name = QStringLiteral("Claude Agent"),
          .threadTitle = QStringLiteral("Claude Agent chat"),
          .program = options.program,
          .workingDirectory = options.workingDirectory};
}
} // namespace

ClaudeAgentChatBackend::ClaudeAgentChatBackend(Options options, QObject *parent)
    : CliChatBackend(claudeProfile(std::move(options)), parent) {}

QStringList ClaudeAgentChatBackend::models() {
  return {QStringLiteral("sonnet"), QStringLiteral("opus"), QStringLiteral("haiku")};
}

QStringList ClaudeAgentChatBackend::allowedTools() {
  return {QStringLiteral("Read"), QStringLiteral("Grep"), QStringLiteral("Glob"),
          QStringLiteral("WebSearch"), QStringLiteral("WebFetch")};
}

QProcessEnvironment
ClaudeAgentChatBackend::childEnvironment(const QProcessEnvironment &parent) {
  // Drop nested-session variables, keep the credential and cloud-routing
  // settings.
  auto env = withoutNestedSessions(parent);
  env.insert(QStringLiteral("ENABLE_CLAUDEAI_MCP_SERVERS"), QStringLiteral("false"));
  return env;
}

QProcessEnvironment ClaudeAgentChatBackend::environment() const {
  return childEnvironment(QProcessEnvironment::systemEnvironment());
}

void ClaudeAgentChatBackend::listModels(Reply reply) {
  ModelRows rows;
  for (const auto &model : models()) {
    rows.append({model, model.at(0).toUpper() + model.mid(1)});
  }
  later(std::move(reply), modelRows(rows), {});
}

QStringList ClaudeAgentChatBackend::arguments(const QJsonObject &message,
                                              const QString &sessionId) const {
  QStringList args{QStringLiteral("-p"),
                   QStringLiteral("--output-format"), QStringLiteral("stream-json"),
                   QStringLiteral("--verbose"),
                   QStringLiteral("--include-partial-messages"),
                   QStringLiteral("--allowedTools"), allowedTools().join(',')};
  const auto model = message["model"].toString();
  if (models().contains(model)) {
    args << QStringLiteral("--model") << model;
  }
  if (!sessionId.isEmpty()) {
    args << QStringLiteral("--resume") << sessionId;
  }
  return args;
}

void ClaudeAgentChatBackend::readEvent(const QString &threadId,
                                       const QJsonObject &line) {
  const auto type = line["type"].toString();
  setSession(threadId, line["session_id"].toString());
  if (type == "stream_event") {
    const auto event = line["event"].toObject();
    const auto delta = event["delta"].toObject();
    if (event["type"] == "content_block_delta" && delta["type"] == "text_delta") {
      streamText(threadId, delta["text"].toString());
    } else if (event["type"] == "content_block_delta" &&
               delta["type"] == "thinking_delta") {
      streamText(threadId, delta["thinking"].toString(), true);
    }
  } else if (type == "assistant") {
    for (const auto value : line["message"].toObject()["content"].toArray()) {
      const auto block = value.toObject();
      if (block["type"] == "tool_use") {
        toolCall(threadId, block["id"], block["name"].toString(), block["input"]);
      }
    }
  } else if (type == "user") {
    for (const auto value : line["message"].toObject()["content"].toArray()) {
      const auto block = value.toObject();
      if (block["type"] != "tool_result") {
        continue;
      }
      // A tool_result content is a string or a list of text blocks.
      const auto content = block["content"];
      toolResult(threadId, block["tool_use_id"],
                 content.isString() ? content.toString() : promptText(content),
                 block["is_error"].toBool());
    }
  } else if (type == "result") {
    if (line["is_error"].toBool() || line["subtype"].toString() != "success") {
      settle(threadId, line["result"].toString(line["subtype"].toString()), {});
    } else {
      settle(threadId, {}, line["result"].toString());
    }
  }
}
} // namespace nt::chat
