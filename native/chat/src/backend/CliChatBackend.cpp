#include "backend/CliChatBackend.h"
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QPointer>
#include <QProcess>
#include <QRegularExpression>
#include <QStandardPaths>
#include <QTimer>
#include <QUuid>
namespace nt::chat {
namespace {
QString newId() { return QUuid::createUuid().toString(QUuid::Id128); }
QString now() {
  return QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);
}
constexpr qsizetype kStderrTail = 4096;
constexpr qsizetype kLineLimit = qsizetype{16} * 1024 * 1024;
// How long a stopped child may take to exit after SIGTERM before SIGKILL.
constexpr int kStopGraceMs = 3000;
} // namespace

CliChatBackend::CliChatBackend(Profile profile, QObject *parent)
    : QObject(parent), m_profile(std::move(profile)),
      m_workDir(m_profile.workingDirectory) {
  if (m_workDir.isEmpty()) {
    m_tempDir = std::make_unique<QTemporaryDir>();
    m_workDir = m_tempDir->path();
  }
  m_initialThread = newId();
  thread(m_initialThread).row["title"] = m_profile.threadTitle;
}

CliChatBackend::~CliChatBackend() { CliChatBackend::close(); }

QString CliChatBackend::promptText(const QJsonValue &content) {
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

QProcessEnvironment
CliChatBackend::withoutNestedSessions(const QProcessEnvironment &parent) {
  // The same rule as the TypeScript Claude Agent provider.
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
  return env;
}

QStringList CliChatBackend::installFolders() {
  return {QDir::homePath() + QStringLiteral("/.local/bin"),
          QStringLiteral("/opt/homebrew/bin"), QStringLiteral("/usr/local/bin")};
}

void CliChatBackend::appendInstallFolders(QProcessEnvironment &env) {
  auto path = env.value(QStringLiteral("PATH"))
                  .split(QDir::listSeparator(), Qt::SkipEmptyParts);
  for (const auto &folder : installFolders()) {
    if (!path.contains(folder)) {
      path.append(folder);
    }
  }
  env.insert(QStringLiteral("PATH"), path.join(QDir::listSeparator()));
}

QString CliChatBackend::findProgram(const char *variable, const QString &name,
                                    const QStringList &folders) {
  if (const auto set = qEnvironmentVariable(variable); !set.isEmpty()) {
    return set;
  }
  if (const auto found = QStandardPaths::findExecutable(name); !found.isEmpty()) {
    return found;
  }
  return QStandardPaths::findExecutable(name, folders);
}

QJsonArray CliChatBackend::history(const QString &threadId) const {
  const auto found = m_threads.constFind(threadId);
  return found == m_threads.cend() ? QJsonArray{} : found->history;
}

CliChatBackend::Thread &CliChatBackend::thread(const QString &id) {
  auto &entry = m_threads[id];
  if (entry.row.isEmpty()) {
    entry.row = {{"id", id},          {"title", "New chat"},
                 {"project_id", "default"}, {"created_at", now()},
                 {"updated_at", now()}};
  }
  return entry;
}

CliChatBackend::Turn *CliChatBackend::turn(const QString &threadId) {
  const auto found = m_turns.find(threadId);
  return found == m_turns.end() ? nullptr : &found->second;
}

// Kills the thread's running child without ending the turn's events.
void CliChatBackend::dropTurn(const QString &threadId) {
  if (const auto found = m_turns.find(threadId); found != m_turns.end()) {
    found->second.process->disconnect(this);
    found->second.process->kill();
    found->second.process->deleteLater();
    m_turns.erase(found);
  }
}

void CliChatBackend::open(Events events) {
  ++m_generation;
  m_events = std::move(events);
}

void CliChatBackend::close() {
  ++m_generation;
  m_events = nullptr;
  for (auto &[id, running] : m_turns) {
    running.process->disconnect(this);
    running.process->kill();
    running.process->waitForFinished(1000);
    // Deleted by the event loop, or with this object, its parent.
    running.process->deleteLater();
  }
  m_turns.clear();
}

void CliChatBackend::later(Reply reply, QJsonValue result, QString error) {
  QTimer::singleShot(0, this,
                     [self = QPointer(this), generation = m_generation,
                      reply = std::move(reply), result = std::move(result),
                      error = std::move(error)] {
                       if (self && generation == self->m_generation) {
                         reply(result, error);
                       }
                     });
}

QJsonArray CliChatBackend::modelRows(const ModelRows &models) const {
  QJsonArray rows;
  for (const auto &[id, name] : models) {
    rows.append(QJsonObject{{"id", id},
                            {"name", name},
                            {"provider", m_profile.provider},
                            {"type", "language_model"},
                            {"supports_tools", true}});
  }
  return rows;
}

void CliChatBackend::listModels(Reply reply) { later(std::move(reply), QJsonArray{}, {}); }

void CliChatBackend::call(const QString &procedure, const QJsonObject &input,
                          Reply reply) {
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
    dropTurn(id);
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
          QJsonArray{QJsonObject{{"provider", m_profile.provider},
                                 {"display_name", m_profile.name},
                                 {"access", "local"},
                                 {"capabilities", QJsonArray{"generate_message"}}}},
          {});
  } else if (procedure == "settings.providerCatalog") {
    later(std::move(reply),
          QJsonArray{QJsonObject{{"provider", m_profile.provider},
                                 {"name", m_profile.name},
                                 {"configured", true}}},
          {});
  } else if (procedure == "models.rankedKeys") {
    later(std::move(reply), QJsonArray{}, {});
  } else if (procedure == "models.llmByProvider") {
    if (input["provider"].toString() == m_profile.provider) {
      listModels(std::move(reply));
    } else {
      later(std::move(reply), QJsonArray{}, {});
    }
  } else {
    later(std::move(reply), {},
          QStringLiteral("%1 is not available in the %2 backend")
              .arg(procedure, m_profile.name));
  }
}

bool CliChatBackend::send(const QJsonObject &command) {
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
    auto *running = turn(data["thread_id"].toString());
    if (running != nullptr && !running->stopping) {
      running->stopping = true;
      running->process->terminate();
      // A child that ignores SIGTERM is killed.
      QTimer::singleShot(kStopGraceMs, running->process,
                         [process = QPointer(running->process)] {
                           if (process) {
                             process->kill();
                           }
                         });
    }
  }
  return true;
}

QByteArray CliChatBackend::standardInput(const QJsonObject &message) const {
  return promptText(message["content"]).toUtf8();
}

QString CliChatBackend::exitError(const QString & /*threadId*/, int exitCode,
                                  const QString &stderrTail) {
  return QStringLiteral("%1 exited with code %2%3")
      .arg(QFileInfo(m_profile.program).fileName())
      .arg(exitCode)
      .arg(stderrTail.isEmpty() ? QString() : ": " + stderrTail);
}

QString CliChatBackend::startError(const QString &reason) const {
  return QStringLiteral("Cannot start %1: %2").arg(m_profile.program, reason);
}

void CliChatBackend::startTurn(const QJsonObject &message) {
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
  dropTurn(threadId);
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to this backend
  auto *process = new QProcess(this);
  process->setProgram(m_profile.program);
  process->setArguments(arguments(message, entry.sessionId));
  process->setWorkingDirectory(m_workDir);
  process->setProcessEnvironment(environment());
  m_turns[threadId].process = process;
  connect(process, &QProcess::readyReadStandardOutput, this,
          [this, threadId] { readLines(threadId); });
  connect(process, &QProcess::readyReadStandardError, this, [this, threadId] {
    if (auto *running = turn(threadId)) {
      running->stderrTail += running->process->readAllStandardError();
      running->stderrTail = running->stderrTail.right(kStderrTail);
    }
  });
  connect(process, &QProcess::finished, this,
          [this, threadId, process](int exitCode, QProcess::ExitStatus status) {
            onFinished(threadId, process, exitCode, status == QProcess::CrashExit);
          });
  // Queued: a start failure can be reported inside start(), and events must
  // not arrive inside send().
  connect(
      process, &QProcess::errorOccurred, this,
      [this, threadId, process = QPointer(process)](QProcess::ProcessError error) {
        if (process && error == QProcess::FailedToStart) {
          onFinished(threadId, process.data(), -1, true);
        }
      },
      Qt::QueuedConnection);
  process->start();
  // The prompt goes on stdin so a prompt that starts with '-' is not a flag.
  process->write(standardInput(message));
  process->closeWriteChannel();
}

void CliChatBackend::readLines(const QString &threadId) {
  auto *running = turn(threadId);
  if (running == nullptr) {
    return;
  }
  running->buffer += running->process->readAllStandardOutput();
  qsizetype newline;
  while ((newline = running->buffer.indexOf('\n')) >= 0) {
    const auto line = running->buffer.left(newline).trimmed();
    running->buffer.remove(0, newline + 1);
    const auto document = QJsonDocument::fromJson(line);
    if (document.isObject()) {
      readEvent(threadId, document.object());
    }
    // The thread may be gone after an event.
    running = turn(threadId);
    if (running == nullptr) {
      return;
    }
  }
  if (running->buffer.size() > kLineLimit) {
    running->buffer.clear();
  }
}

void CliChatBackend::setSession(const QString &threadId, const QString &sessionId) {
  if (!sessionId.isEmpty() && m_threads.contains(threadId)) {
    m_threads[threadId].sessionId = sessionId;
  }
}

void CliChatBackend::streamText(const QString &threadId, const QString &text,
                                bool thinking) {
  auto *running = turn(threadId);
  if (running == nullptr || text.isEmpty()) {
    return;
  }
  QJsonObject chunk{{"type", "chunk"}, {"content", text}, {"done", false}};
  if (thinking) {
    chunk["thinking"] = true;
  } else {
    running->text += text;
  }
  deliver(threadId, chunk);
}

void CliChatBackend::toolCall(const QString &threadId, const QJsonValue &id,
                              const QString &name, const QJsonValue &args) {
  auto *running = turn(threadId);
  if (running == nullptr) {
    return;
  }
  for (const auto call : std::as_const(running->calls)) {
    if (call.toObject()["id"] == id) {
      return;
    }
  }
  running->calls.append(QJsonObject{{"id", id}, {"name", name}, {"args", args}});
  deliver(threadId, {{"type", "tool_call_update"},
                     {"tool_call_id", id},
                     {"name", name},
                     {"args", args}});
}

void CliChatBackend::toolResult(const QString &threadId, const QJsonValue &id,
                                const QString &text, bool failed) {
  auto *running = turn(threadId);
  if (running == nullptr) {
    return;
  }
  for (const auto result : std::as_const(running->results)) {
    if (result.toObject()["id"] == id) {
      return;
    }
  }
  QString name;
  for (const auto call : std::as_const(running->calls)) {
    if (call.toObject()["id"] == id) {
      name = call.toObject()["name"].toString();
    }
  }
  running->results.append(QJsonObject{
      {"id", id}, {"name", name}, {"text", text}, {"is_error", failed}});
  QJsonObject update{{"type", "tool_result_update"},
                     {"tool_call_id", id},
                     {"name", name},
                     {"result", text}};
  if (failed) {
    update["error"] = text;
  }
  deliver(threadId, update);
}

void CliChatBackend::settle(const QString &threadId, const QString &error,
                            const QString &result) {
  auto *running = turn(threadId);
  if (running == nullptr) {
    return;
  }
  running->settled = true;
  running->error = error;
  running->result = error.isEmpty() ? result : QString{};
  if (m_profile.settleGraceMs > 0) {
    // A child that never exits after its result would leak a process.
    QTimer::singleShot(m_profile.settleGraceMs, running->process,
                       [self = QPointer(this), threadId,
                        process = QPointer(running->process)] {
                         if (!self || !process) {
                           return;
                         }
                         if (auto *current = self->turn(threadId);
                             current != nullptr && current->process == process) {
                           current->graceKilled = true;
                         }
                         process->kill();
                       });
  }
}

QString CliChatBackend::streamedText(const QString &threadId) const {
  const auto found = m_turns.find(threadId);
  return found == m_turns.end() ? QString{} : found->second.text;
}

void CliChatBackend::onFinished(const QString &threadId, const QProcess *process,
                                int exitCode, bool crashed) {
  auto *running = turn(threadId);
  if (running == nullptr || running->process != process) {
    return;
  }
  readLines(threadId);
  // An event can end the turn or replace it with a new one.
  running = turn(threadId);
  if (running == nullptr || running->process != process) {
    return;
  }
  if (running->stopping) {
    running->error.clear();
    running->result.clear();
    endTurn(threadId);
    deliver(threadId, {{"type", "generation_stopped"}, {"message", "Stopped"}});
    return;
  }
  const bool cleanExit = running->graceKilled || (exitCode == 0 && !crashed);
  if (running->error.isEmpty() && (!running->settled || !cleanExit)) {
    running->error =
        running->process->error() == QProcess::FailedToStart
            ? startError(running->process->errorString())
            : exitError(threadId, exitCode,
                        QString::fromUtf8(running->stderrTail).trimmed());
  }
  const auto error = running->error;
  endTurn(threadId);
  if (!error.isEmpty()) {
    deliver(threadId, {{"type", "error"}, {"message", error}});
  }
}

// Stores the turn in the history, sends the final message when the turn
// succeeded, and drops the process.
void CliChatBackend::endTurn(const QString &threadId) {
  const auto found = m_turns.find(threadId);
  auto ended = std::move(found->second);
  m_turns.erase(found);
  ended.process->disconnect(this);
  ended.process->deleteLater();
  if (!m_threads.contains(threadId)) {
    return;
  }
  auto &history = m_threads[threadId].history;
  const auto text = ended.text.isEmpty() ? ended.result : ended.text;
  // Tool rows go into the stored history so a reload shows them.
  if (!ended.calls.isEmpty()) {
    history.append(QJsonObject{{"type", "message"},
                               {"id", newId()},
                               {"thread_id", threadId},
                               {"role", "assistant"},
                               {"content", QString{}},
                               {"tool_calls", ended.calls},
                               {"created_at", now()}});
    for (const auto value : std::as_const(ended.results)) {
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
  if (!ended.error.isEmpty() || ended.stopping) {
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

void CliChatBackend::deliver(const QString &threadId, QJsonObject event) {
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
