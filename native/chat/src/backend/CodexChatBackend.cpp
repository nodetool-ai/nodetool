#include "backend/CodexChatBackend.h"
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QRegularExpression>
namespace nt::chat {
namespace {
constexpr QLatin1StringView kProvider("codex");
constexpr QLatin1StringView kDefaultModel("default");
constexpr qint64 kModelCacheLimit = qint64{8} * 1024 * 1024;

CliChatBackend::Profile codexProfile(CodexChatBackend::Options options) {
  if (options.program.isEmpty()) {
    options.program = CliChatBackend::findProgram(
        "CODEX_CLI_PATH", QStringLiteral("codex"), CliChatBackend::installFolders());
  }
  if (options.program.isEmpty()) {
    options.program = QStringLiteral("codex");
  }
  return {.provider = kProvider,
          .name = QStringLiteral("Codex"),
          .threadTitle = QStringLiteral("Codex chat"),
          .program = options.program,
          .workingDirectory = options.workingDirectory};
}

bool isSignInFailure(const QString &text) {
  static const QRegularExpression pattern(
      QStringLiteral("auth|sign(ed)?[ -]?in|log(ged)?[ -]?in|credential|401|unauthori[sz]ed"),
      QRegularExpression::CaseInsensitiveOption);
  return pattern.match(text).hasMatch();
}

QString failure(const QString &summary, const QString &detail) {
  if (isSignInFailure(detail)) {
    return QStringLiteral("Codex sign-in required: %1. Run `codex login` in a "
                          "terminal.")
        .arg(detail);
  }
  return detail.isEmpty() ? summary : summary + ": " + detail;
}

// An MCP tool result: the text blocks of its content, else the JSON.
QString mcpResultText(const QJsonValue &result) {
  QStringList texts;
  for (const auto block : result.toObject()["content"].toArray()) {
    if (block.toObject()["type"] == "text") {
      texts.append(block.toObject()["text"].toString());
    }
  }
  if (!texts.isEmpty()) {
    return texts.join('\n');
  }
  return result.isObject()
             ? QString::fromUtf8(QJsonDocument(result.toObject()).toJson(QJsonDocument::Compact))
             : result.toString();
}
} // namespace

CodexChatBackend::CodexChatBackend(Options options, QObject *parent)
    : CliChatBackend(codexProfile(std::move(options)), parent) {}

QProcessEnvironment CodexChatBackend::childEnvironment(const QProcessEnvironment &parent) {
  // A Codex session marks its own sandbox in these. A nested CLI that sees
  // them assumes it already runs inside that sandbox.
  static const QRegularExpression nested(
      QStringLiteral("^CODEX_(SANDBOX[A-Z_]*|THREAD_ID|SESSION_ID)$"));
  auto env = withoutNestedSessions(parent);
  for (const auto &key : env.keys()) {
    if (nested.match(key).hasMatch()) {
      env.remove(key);
    }
  }
  appendInstallFolders(env);
  return env;
}

QProcessEnvironment CodexChatBackend::environment() const {
  return childEnvironment(QProcessEnvironment::systemEnvironment());
}

QStringList CodexChatBackend::arguments(const QJsonObject &message,
                                        const QString &sessionId) const {
  // The exec options go before `resume`, so both forms share them.
  QStringList args{QStringLiteral("exec"),          QStringLiteral("--json"),
                   QStringLiteral("--sandbox"),     QStringLiteral("read-only"),
                   QStringLiteral("--skip-git-repo-check")};
  static const QRegularExpression slug(QStringLiteral("^[A-Za-z0-9][A-Za-z0-9._:-]*$"));
  const auto model = message["model"].toString();
  if (message["provider"].toString() == kProvider && model != kDefaultModel &&
      slug.match(model).hasMatch()) {
    args << QStringLiteral("--model") << model;
  }
  if (!sessionId.isEmpty()) {
    args << QStringLiteral("resume") << sessionId;
  }
  // '-' reads the prompt from stdin.
  args << QStringLiteral("-");
  return args;
}

void CodexChatBackend::listModels(Reply reply) {
  ModelRows rows{{kDefaultModel, QStringLiteral("Default")}};
  auto home = qEnvironmentVariable("CODEX_HOME");
  if (home.isEmpty()) {
    home = QDir::homePath() + QStringLiteral("/.codex");
  }
  // The CLI caches the models the account can use here.
  QFile cache(home + QStringLiteral("/models_cache.json"));
  if (cache.size() <= kModelCacheLimit && cache.open(QIODevice::ReadOnly)) {
    for (const auto value : QJsonDocument::fromJson(cache.readAll())["models"].toArray()) {
      const auto model = value.toObject();
      const auto id = model["slug"].toString();
      if (!id.isEmpty() && model["visibility"].toString() == "list") {
        rows.append({id, model["display_name"].toString(id)});
      }
    }
  }
  later(std::move(reply), modelRows(rows), {});
}

void CodexChatBackend::readEvent(const QString &threadId, const QJsonObject &event) {
  const auto type = event["type"].toString();
  if (type == "thread.started") {
    m_lastErrors.remove(threadId);
    setSession(threadId, event["thread_id"].toString());
  } else if (type.startsWith("item.")) {
    readItem(threadId, type, event["item"].toObject());
  } else if (type == "turn.completed") {
    m_lastErrors.remove(threadId);
    settle(threadId, {}, {});
  } else if (type == "turn.failed") {
    m_lastErrors.remove(threadId);
    settle(threadId, failure(QStringLiteral("Codex turn failed"),
                             event["error"].toObject()["message"].toString()),
           {});
  } else if (type == "error") {
    m_lastErrors[threadId] = event["message"].toString();
  }
}

void CodexChatBackend::readItem(const QString &threadId, const QString &eventType,
                                const QJsonObject &item) {
  const auto type = item["type"].toString();
  const auto id = item["id"];
  const bool completed = eventType == "item.completed";
  if (type == "agent_message") {
    if (completed) {
      const auto text = item["text"].toString();
      // Codex sends each message whole. Separate a later one from the first.
      streamText(threadId, streamedText(threadId).isEmpty() || text.isEmpty()
                               ? text
                               : QStringLiteral("\n\n") + text);
    }
    return;
  }
  if (type == "reasoning") {
    if (completed) {
      streamText(threadId, item["text"].toString(), true);
    }
    return;
  }
  QString name;
  QJsonObject args;
  if (type == "command_execution") {
    name = QStringLiteral("shell");
    args = {{"command", item["command"]}};
  } else if (type == "mcp_tool_call") {
    name = item["tool"].toString();
    args = item["arguments"].toObject();
  } else if (type == "web_search") {
    name = QStringLiteral("web_search");
    args = {{"query", item["query"]}};
  } else if (type == "file_change") {
    name = QStringLiteral("apply_patch");
    args = {{"changes", item["changes"]}};
  } else {
    return;
  }
  toolCall(threadId, id, name, args);
  if (!completed) {
    return;
  }
  const bool failed = item["status"].toString() == "failed" ||
                      (item["exit_code"].isDouble() && item["exit_code"].toInt() != 0) ||
                      item["error"].isObject();
  QString text;
  if (type == "command_execution") {
    text = item["aggregated_output"].toString();
  } else if (type == "mcp_tool_call") {
    text = item["error"].isObject() ? item["error"].toObject()["message"].toString()
                                    : mcpResultText(item["result"]);
  } else {
    text = item["status"].toString();
  }
  toolResult(threadId, id, text, failed);
}

QString CodexChatBackend::exitError(const QString &threadId, int exitCode,
                                    const QString &stderrTail) {
  // The event stream's error explains a failed run better than stderr.
  auto detail = m_lastErrors.take(threadId);
  if (detail.isEmpty()) {
    detail = stderrTail;
  }
  return failure(QStringLiteral("codex exited with code %1").arg(exitCode), detail);
}

QString CodexChatBackend::startError(const QString &reason) const {
  if (!QFileInfo::exists(program())) {
    return QStringLiteral("Codex CLI (codex) not found. Install it, then run "
                          "`codex login` in a terminal to sign in.");
  }
  return QStringLiteral("Cannot start %1: %2").arg(program(), reason);
}
} // namespace nt::chat
