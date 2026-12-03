#include "backend/ClaudeAgentChatBackend.h"
#include <QDateTime>
#include <QJsonDocument>
#include <QPointer>
#include <QProcess>
#include <QRegularExpression>
#include <QTimer>
#include <QUuid>
namespace nt::chat {
namespace {
QString newId() { return QUuid::createUuid().toString(QUuid::Id128); }
QString now() {
  return QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);
}
QString promptText(const QJsonValue &content) {
  if (content.isString()) {
    return content.toString();
  }
  QStringList parts;
  for (const auto part : content.toArray()) {
    if (part.toObject()["type"] == "text") {
      parts.append(part.toObject()["text"].toString());
    }
  }
  return parts.join('\n');
}
// A tool_result content is a string or a list of text blocks.
QString resultText(const QJsonValue &content) {
  return content.isString() ? content.toString() : promptText(content);
}
constexpr qsizetype kStderrTail = 4096;
constexpr qsizetype kLineLimit = 16 * 1024 * 1024;
} // namespace

ClaudeAgentChatBackend::ClaudeAgentChatBackend(Options options, QObject *parent)
    : QObject(parent), m_program(options.program),
      m_workDir(options.workingDirectory) {
  if (m_program.isEmpty()) {
    m_program = qEnvironmentVariable("CLAUDE_CLI_PATH", QStringLiteral("claude"));
  }
  if (m_workDir.isEmpty()) {
    m_tempDir = std::make_unique<QTemporaryDir>();
    m_workDir = m_tempDir->path();
  }
  m_initialThread = newId();
  thread(m_initialThread).row["title"] = "Claude Agent chat";
}

ClaudeAgentChatBackend::~ClaudeAgentChatBackend() { close(); }

QStringList ClaudeAgentChatBackend::models() {
  return {QStringLiteral("sonnet"), QStringLiteral("opus"), QStringLiteral("haiku")};
}

QStringList ClaudeAgentChatBackend::allowedTools() {
  return {QStringLiteral("Read"), QStringLiteral("Grep"), QStringLiteral("Glob"),
          QStringLiteral("WebSearch"), QStringLiteral("WebFetch")};
}

QProcessEnvironment
ClaudeAgentChatBackend::childEnvironment(const QProcessEnvironment &parent) {
  // The same rule as the TypeScript Claude Agent provider: drop nested-session
  // variables, keep the credential and cloud-routing settings.
  static const QRegularExpression nested(QStringLiteral(
      "^(CLAUDECODE|CLAUDE_(CODE|SESSION|ENABLE|AFTER|AUTO)_[A-Za-z0-9_]*)$"));
  static const QRegularExpression credential(QStringLiteral(
      "^CLAUDE_CODE_(OAUTH_TOKEN|USE_(BEDROCK|VERTEX|FOUNDRY)|SKIP_(BEDROCK|"
      "VERTEX|FOUNDRY)_AUTH)$"));
  auto env = parent;
  for (const auto &key : parent.keys()) {
    if (nested.match(key).hasMatch() && !credential.match(key).hasMatch()) {
      env.remove(key);
    }
  }
  env.insert(QStringLiteral("ENABLE_CLAUDEAI_MCP_SERVERS"), QStringLiteral("false"));
  return env;
}

QJsonArray ClaudeAgentChatBackend::history(const QString &threadId) const {
  const auto found = m_threads.constFind(threadId);
  return found == m_threads.cend() ? QJsonArray{} : found->history;
}

ClaudeAgentChatBackend::Thread &ClaudeAgentChatBackend::thread(const QString &id) {
  auto &entry = m_threads[id];
  if (entry.row.isEmpty()) {
    entry.row = {{"id", id},          {"title", "New chat"},
                 {"project_id", "default"}, {"created_at", now()},
                 {"updated_at", now()}};
  }
  return entry;
}

void ClaudeAgentChatBackend::open(Events events) {
  ++m_generation;
  m_events = std::move(events);
}

void ClaudeAgentChatBackend::close() {
  ++m_generation;
  m_events = nullptr;
  for (auto &[id, turn] : m_turns) {
    turn.process->disconnect(this);
    turn.process->kill();
    turn.process->waitForFinished(1000);
    delete turn.process;
  }
  m_turns.clear();
}

void ClaudeAgentChatBackend::later(Reply reply, QJsonValue result, QString error) {
  QTimer::singleShot(0, this,
                     [self = QPointer(this), generation = m_generation,
                      reply = std::move(reply), result = std::move(result),
                      error = std::move(error)] {
                       if (self && generation == self->m_generation) {
                         reply(result, error);
                       }
                     });
}

void ClaudeAgentChatBackend::call(const QString &procedure,
                                  const QJsonObject &input, Reply reply) {
  const auto id = input["thread_id"].toString(input["id"].toString());
  if (procedure == "threads.list") {
    QJsonArray rows;
    for (const auto &entry : std::as_const(m_threads)) {
      rows.append(entry.row);
    }
    later(std::move(reply), QJsonObject{{"threads", rows}}, {});
  } else if (procedure == "threads.create") {
    later(std::move(reply), thread(newId()).row, {});
  } else if (procedure == "threads.update" && m_threads.contains(id)) {
    m_threads[id].row["title"] = input["title"];
    later(std::move(reply), m_threads[id].row, {});
  } else if (procedure == "threads.delete" && m_threads.contains(id)) {
    if (const auto found = m_turns.find(id); found != m_turns.end()) {
      found->second.process->disconnect(this);
      found->second.process->kill();
      found->second.process->deleteLater();
      m_turns.erase(found);
    }
    m_threads.remove(id);
    later(std::move(reply), QJsonObject{}, {});
  } else if (procedure == "messages.list" && m_threads.contains(id)) {
    QJsonArray rows;
    const auto stored = m_threads[id].history;
    for (auto it = stored.end(); it != stored.begin();) {
      rows.append(*--it);
    }
    later(std::move(reply), QJsonObject{{"messages", rows}, {"next", QString{}}}, {});
  } else if (procedure == "models.providers") {
    later(std::move(reply),
          QJsonArray{QJsonObject{{"provider", "claude_agent"},
                                 {"display_name", "Claude Agent"},
                                 {"access", "local"},
                                 {"capabilities", QJsonArray{"generate_message"}}}},
          {});
  } else if (procedure == "settings.providerCatalog") {
    later(std::move(reply),
          QJsonArray{QJsonObject{{"provider", "claude_agent"},
                                 {"name", "Claude Agent"},
                                 {"configured", true}}},
          {});
  } else if (procedure == "models.rankedKeys") {
    later(std::move(reply), QJsonArray{}, {});
  } else if (procedure == "models.llmByProvider") {
    QJsonArray rows;
    if (input["provider"].toString() == "claude_agent") {
      for (const auto &model : models()) {
        rows.append(QJsonObject{{"id", model},
                                {"name", model.at(0).toUpper() + model.mid(1)},
                                {"provider", "claude_agent"},
                                {"type", "language_model"},
                                {"supports_tools", true}});
      }
    }
    later(std::move(reply), rows, {});
  } else {
    later(std::move(reply), {},
          QStringLiteral("%1 is not available in the Claude Agent backend")
              .arg(procedure));
  }
}

bool ClaudeAgentChatBackend::send(const QJsonObject &command) {
  if (!m_events) {
    return false;
  }
  const auto name = command["command"].toString();
  const auto data = command["data"].toObject();
  if (name == "chat_message") {
    if (data["thread_id"].toString().isEmpty()) {
      return false;
    }
    startTurn(data);
  } else if (name == "stop") {
    const auto found = m_turns.find(data["thread_id"].toString());
    if (found != m_turns.end() && !found->second.stopping) {
      found->second.stopping = true;
      found->second.process->terminate();
    }
  }
  return true;
}

void ClaudeAgentChatBackend::startTurn(const QJsonObject &message) {
  const auto threadId = message["thread_id"].toString();
  auto &entry = thread(threadId);
  auto stored = message;
  stored["type"] = "message";
  stored["role"] = "user";
  if (stored["id"].toString().isEmpty()) {
    stored["id"] = newId();
  }
  stored["created_at"] = now();
  entry.history.append(stored);
  entry.row["updated_at"] = now();

  // A new turn replaces a running one in the same thread.
  if (const auto found = m_turns.find(threadId); found != m_turns.end()) {
    found->second.process->disconnect(this);
    found->second.process->kill();
    found->second.process->deleteLater();
    m_turns.erase(found);
  }
  QStringList args{QStringLiteral("-p"),
                   QStringLiteral("--output-format"), QStringLiteral("stream-json"),
                   QStringLiteral("--verbose"),
                   QStringLiteral("--include-partial-messages"),
                   QStringLiteral("--allowedTools"), allowedTools().join(',')};
  const auto model = message["model"].toString();
  if (models().contains(model)) {
    args << QStringLiteral("--model") << model;
  }
  if (!entry.sessionId.isEmpty()) {
    args << QStringLiteral("--resume") << entry.sessionId;
  }
  auto *process = new QProcess(this);
  process->setProgram(m_program);
  process->setArguments(args);
  process->setWorkingDirectory(m_workDir);
  process->setProcessEnvironment(
      childEnvironment(QProcessEnvironment::systemEnvironment()));
  m_turns[threadId].process = process;
  connect(process, &QProcess::readyReadStandardOutput, this,
          [this, threadId] { readLines(threadId); });
  connect(process, &QProcess::readyReadStandardError, this, [this, threadId] {
    const auto found = m_turns.find(threadId);
    if (found != m_turns.end()) {
      auto &tail = found->second.stderrTail;
      tail += found->second.process->readAllStandardError();
      tail = tail.right(kStderrTail);
    }
  });
  connect(process, &QProcess::finished, this,
          [this, threadId](int exitCode, QProcess::ExitStatus status) {
            onFinished(threadId, exitCode, status == QProcess::CrashExit);
          });
  connect(process, &QProcess::errorOccurred, this,
          [this, threadId](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) {
              onFinished(threadId, -1, true);
            }
          });
  process->start();
  // The prompt goes on stdin so a prompt that starts with '-' is not a flag.
  process->write(promptText(message["content"]).toUtf8());
  process->closeWriteChannel();
}

void ClaudeAgentChatBackend::readLines(const QString &threadId) {
  auto found = m_turns.find(threadId);
  if (found == m_turns.end()) {
    return;
  }
  auto &buffer = found->second.buffer;
  buffer += found->second.process->readAllStandardOutput();
  qsizetype newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const auto line = buffer.left(newline).trimmed();
    buffer.remove(0, newline + 1);
    const auto document = QJsonDocument::fromJson(line);
    if (document.isObject()) {
      onLine(threadId, document.object());
    }
    // The thread may be gone after an event.
    found = m_turns.find(threadId);
    if (found == m_turns.end()) {
      return;
    }
  }
  if (buffer.size() > kLineLimit) {
    buffer.clear();
  }
}

void ClaudeAgentChatBackend::onLine(const QString &threadId, const QJsonObject &line) {
  auto &turn = m_turns[threadId];
  const auto type = line["type"].toString();
  if (const auto session = line["session_id"].toString(); !session.isEmpty()) {
    thread(threadId).sessionId = session;
  }
  if (type == "stream_event") {
    const auto event = line["event"].toObject();
    const auto delta = event["delta"].toObject();
    if (event["type"] == "content_block_delta" && delta["type"] == "text_delta") {
      const auto text = delta["text"].toString();
      turn.text += text;
      deliver(threadId, {{"type", "chunk"}, {"content", text}, {"done", false}});
    } else if (event["type"] == "content_block_delta" &&
               delta["type"] == "thinking_delta") {
      deliver(threadId, {{"type", "chunk"},
                         {"content", delta["thinking"].toString()},
                         {"thinking", true},
                         {"done", false}});
    }
  } else if (type == "assistant") {
    for (const auto value : line["message"].toObject()["content"].toArray()) {
      const auto block = value.toObject();
      if (block["type"] != "tool_use") {
        continue;
      }
      const QJsonObject call{{"id", block["id"]},
                             {"name", block["name"]},
                             {"args", block["input"]}};
      turn.calls.append(call);
      deliver(threadId, {{"type", "tool_call_update"},
                         {"tool_call_id", call["id"]},
                         {"name", call["name"]},
                         {"args", call["args"]}});
    }
  } else if (type == "user") {
    for (const auto value : line["message"].toObject()["content"].toArray()) {
      const auto block = value.toObject();
      if (block["type"] != "tool_result") {
        continue;
      }
      QString name;
      for (const auto call : std::as_const(turn.calls)) {
        if (call.toObject()["id"] == block["tool_use_id"]) {
          name = call.toObject()["name"].toString();
        }
      }
      const auto text = resultText(block["content"]);
      const bool failed = block["is_error"].toBool();
      turn.results.append(QJsonObject{{"id", block["tool_use_id"]},
                                      {"name", name},
                                      {"text", text},
                                      {"is_error", failed}});
      QJsonObject update{{"type", "tool_result_update"},
                         {"tool_call_id", block["tool_use_id"]},
                         {"name", name},
                         {"result", text}};
      if (failed) {
        update["error"] = text;
      }
      deliver(threadId, update);
    }
  } else if (type == "result") {
    turn.settled = true;
    if (line["is_error"].toBool() || line["subtype"].toString() != "success") {
      turn.error = line["result"].toString(line["subtype"].toString());
    } else {
      turn.result = line["result"].toString();
    }
  }
}

void ClaudeAgentChatBackend::onFinished(const QString &threadId, int exitCode,
                                        bool crashed) {
  const auto found = m_turns.find(threadId);
  if (found == m_turns.end()) {
    return;
  }
  const auto *process = found->second.process;
  readLines(threadId);
  // An event can end the turn or replace it with a new one.
  const auto current = m_turns.find(threadId);
  if (current == m_turns.end() || current->second.process != process) {
    return;
  }
  auto &turn = current->second;
  if (turn.stopping) {
    turn.error.clear();
    turn.result.clear();
    endTurn(threadId);
    deliver(threadId, {{"type", "generation_stopped"}, {"message", "Stopped"}});
    return;
  }
  if (turn.error.isEmpty() && (!turn.settled || exitCode != 0 || crashed)) {
    const auto detail = QString::fromUtf8(turn.stderrTail).trimmed();
    turn.error = turn.process->error() == QProcess::FailedToStart
                     ? QStringLiteral("Cannot start %1: %2")
                           .arg(m_program, turn.process->errorString())
                     : QStringLiteral("claude exited with code %1%2")
                           .arg(exitCode)
                           .arg(detail.isEmpty() ? QString() : ": " + detail);
  }
  const auto error = turn.error;
  endTurn(threadId);
  if (!error.isEmpty()) {
    deliver(threadId, {{"type", "error"}, {"message", error}});
  }
}

// Stores the turn in the history, sends the final message when the turn
// succeeded, and drops the process.
void ClaudeAgentChatBackend::endTurn(const QString &threadId) {
  const auto found = m_turns.find(threadId);
  auto turn = std::move(found->second);
  m_turns.erase(found);
  turn.process->disconnect(this);
  turn.process->deleteLater();
  if (!m_threads.contains(threadId)) {
    return;
  }
  auto &history = m_threads[threadId].history;
  const auto text = turn.text.isEmpty() ? turn.result : turn.text;
  // Tool rows go into the stored history so a reload shows them.
  if (!turn.calls.isEmpty()) {
    history.append(QJsonObject{{"type", "message"},
                               {"id", newId()},
                               {"thread_id", threadId},
                               {"role", "assistant"},
                               {"content", QString{}},
                               {"tool_calls", turn.calls},
                               {"created_at", now()}});
    for (const auto value : std::as_const(turn.results)) {
      const auto result = value.toObject();
      history.append(QJsonObject{{"type", "message"},
                                 {"id", newId()},
                                 {"thread_id", threadId},
                                 {"role", "tool"},
                                 {"tool_call_id", result["id"]},
                                 {"name", result["name"]},
                                 {"is_error", result["is_error"]},
                                 {"content", result["text"]},
                                 {"created_at", now()}});
    }
  }
  if (!turn.error.isEmpty() || turn.stopping) {
    // Keep the text streamed before a stop or failure.
    if (!text.isEmpty()) {
      history.append(QJsonObject{{"type", "message"},
                                 {"id", newId()},
                                 {"thread_id", threadId},
                                 {"role", "assistant"},
                                 {"content", text},
                                 {"created_at", now()}});
    }
    return;
  }
  deliver(threadId, {{"type", "message"},
                     {"id", newId()},
                     {"role", "assistant"},
                     {"content", text}});
}

void ClaudeAgentChatBackend::deliver(const QString &threadId, QJsonObject event) {
  event["thread_id"] = threadId;
  if (event["type"] == "message") {
    event["created_at"] = now();
    thread(threadId).history.append(event);
  }
  if (m_events) {
    m_events(event);
  }
}
} // namespace nt::chat
