#include "backend/HostProviderChatBackend.h"
#include <QDateTime>
#include <QJsonDocument>
#include <QPointer>
#include <QTimer>
#include <QUuid>
#include <algorithm>
#include <cstdlib>
#include <mutex>
#include <utility>
namespace nt::chat {
namespace host = nodetool::host;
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
QString fromStd(const std::string &text) { return QString::fromStdString(text); }
std::string toStd(const QString &text) { return text.toStdString(); }
QJsonValue parseArgs(const std::string &json) {
  const auto document = QJsonDocument::fromJson(QByteArray::fromStdString(json));
  return document.isObject() ? QJsonValue(document.object()) : QJsonValue(fromStd(json));
}
// A CodeAct result arrives as a JSON string that holds JSON.
QJsonValue parseResult(const std::string &json) {
  const auto wrapped = QJsonDocument::fromJson("[" + QByteArray::fromStdString(json) + "]");
  if (wrapped.isArray() && wrapped.array().first().isString()) {
    const auto inner = wrapped.array().first().toString().toStdString();
    if (inner != json) {
      return parseResult(inner);
    }
  }
  const auto document = QJsonDocument::fromJson(QByteArray::fromStdString(json));
  if (document.isObject()) {
    return document.object();
  }
  if (document.isArray()) {
    return document.array();
  }
  return fromStd(json);
}
std::string argsText(const QJsonValue &args) {
  if (args.isString()) {
    return toStd(args.toString());
  }
  return QJsonDocument(args.toObject()).toJson(QJsonDocument::Compact).toStdString();
}
std::vector<nodetool::ChatMessage> requestMessages(const QJsonArray &history) {
  std::vector<nodetool::ChatMessage> out;
  for (const auto value : history) {
    const auto message = value.toObject();
    const auto role = message["role"].toString();
    nodetool::ChatMessage converted;
    if (role == "user") {
      converted.role = nodetool::ChatMessage::Role::User;
      converted.text = toStd(promptText(message["content"]));
    } else if (role == "assistant") {
      converted.role = nodetool::ChatMessage::Role::Assistant;
      converted.text = toStd(promptText(message["content"]));
      for (const auto call : message["tool_calls"].toArray()) {
        const auto object = call.toObject();
        converted.toolCalls.push_back({toStd(object["id"].toString()),
                                       toStd(object["name"].toString()),
                                       argsText(object["args"])});
      }
    } else if (role == "tool") {
      converted.role = nodetool::ChatMessage::Role::Tool;
      converted.toolCallId = toStd(message["tool_call_id"].toString());
      const auto content = message["content"];
      converted.text = content.isString()
                           ? toStd(content.toString())
                           : QJsonDocument(content.toObject())
                                 .toJson(QJsonDocument::Compact)
                                 .toStdString();
    } else {
      continue;
    }
    out.push_back(std::move(converted));
  }
  return out;
}
class HostSecretSourceAdapter final : public nodetool::SecretSource {
public:
  explicit HostSecretSourceAdapter(std::shared_ptr<host::SecretSource> inner)
      : m_inner(std::move(inner)) {}
  std::optional<std::string> read(std::string_view name) override {
    return m_inner ? m_inner->read(name) : std::nullopt;
  }
private:
  std::shared_ptr<host::SecretSource> m_inner;
};
} // namespace

// Posts Host deliveries to the backend's thread. Thread-safe: m_mutex guards
// m_target. Queued calls to a destroyed target are dropped by Qt.
class HostProviderChatBackend::GuiReceiver final : public host::Receiver {
public:
  explicit GuiReceiver(QObject *target) : m_target(target) {}
  void post(std::function<void()> fn) override {
    std::lock_guard lock(m_mutex);
    if (m_target) {
      QMetaObject::invokeMethod(m_target, std::move(fn), Qt::QueuedConnection);
    }
  }
  void detach() {
    std::lock_guard lock(m_mutex);
    m_target = nullptr;
  }

private:
  std::mutex m_mutex;
  QObject *m_target; // guarded by m_mutex, cleared before the target dies
};

class HostProviderChatBackend::CoreGuiReceiver final : public nodetool::Receiver {
public:
  explicit CoreGuiReceiver(QObject *target) : m_target(target) {}
  void post(std::function<void()> fn) override {
    std::lock_guard lock(m_mutex);
    if (m_target) {
      QMetaObject::invokeMethod(m_target, std::move(fn), Qt::QueuedConnection);
    }
  }
  void detach() {
    std::lock_guard lock(m_mutex);
    m_target = nullptr;
  }

private:
  std::mutex m_mutex;
  QObject *m_target; // guarded by m_mutex, cleared before the target dies
};

std::vector<std::string> HostProviderChatBackend::grantedProviders() {
  return {"openai", "anthropic", "gemini", "groq"};
}

HostProviderChatBackend::HostProviderChatBackend(
    nodetool::ProviderOptions options, std::unique_ptr<host::Secrets> secrets,
    std::unique_ptr<host::Settings> settings, QObject *parent)
    : QObject(parent), m_secrets(std::move(secrets)), m_settings(std::move(settings)),
      // Shared: the Host holds the receiver weakly while an operation runs.
      m_receiver(std::make_shared<GuiReceiver>(this)),
      m_coreReceiver(std::make_shared<CoreGuiReceiver>(this)) {
  if (m_secrets) {
    if (auto src = m_secrets->source()) {
      options.secrets = std::make_shared<HostSecretSourceAdapter>(std::move(src));
    }
  }
  nodetool::ProviderGrants grants;
  grants.providerIds = grantedProviders();
  grants.providerChat = true;
  auto opened = nodetool::providers::open(std::move(options), std::move(grants));
  if (opened) {
    m_host = std::move(opened).value();
  } else {
    m_openError = fromStd(opened.error().message);
  }
  m_initialThread = newId();
  thread(m_initialThread).row["title"] = "Local chat";
  loadRules();
}

void HostProviderChatBackend::loadRules() {
  if (m_rulesLoaded || m_rulesLoading) {
    return;
  }
  if (!m_settings) {
    m_rulesLoaded = true;
    return;
  }
  m_rulesLoading = true;
  keep(m_settings->alwaysAllowed().then(
      m_receiver, [self = QPointer(this)](host::Result<std::vector<std::string>> rules) {
        if (!self) {
          return;
        }
        self->m_rulesLoading = false;
        self->m_rulesLoaded = true;
        // A failed read leaves every tool asking, the safe reading.
        if (rules) {
          for (const auto &name : rules.value()) {
            self->m_alwaysAllow.insert(fromStd(name));
          }
        }
        for (const auto &message : std::exchange(self->m_waitingTurns, {})) {
          self->runTurn(message);
        }
      }));
}

void HostProviderChatBackend::saveSecret(const QJsonObject &input, Reply reply) {
  if (!m_secrets) {
    later(std::move(reply), {}, QStringLiteral("No key store in this backend"));
    return;
  }
  const auto key = input["key"].toString();
  keep(m_secrets->set(toStd(key), toStd(input["value"].toString()))
           .then(m_receiver, [self = QPointer(this), generation = m_generation, key,
                              reply = std::move(reply)](host::Result<void> done) {
             if (!self || generation != self->m_generation) {
               return;
             }
             if (!done) {
               reply({}, fromStd(done.error().message));
               return;
             }
             // The new key's provider lists its models at the next picker load.
             self->m_models.reset();
             reply(QJsonObject{{"key", key}, {"is_configured", true}}, {});
           }));
}

void HostProviderChatBackend::listSecrets(Reply reply) {
  if (!m_secrets) {
    later(std::move(reply), {}, QStringLiteral("No key store in this backend"));
    return;
  }
  keep(m_secrets->list().then(
      m_receiver, [self = QPointer(this), generation = m_generation,
                   reply = std::move(reply)](host::Result<std::vector<host::SecretInfo>> listed) {
        if (!self || generation != self->m_generation) {
          return;
        }
        if (!listed) {
          reply({}, fromStd(listed.error().message));
          return;
        }
        QJsonArray rows;
        for (const auto &info : listed.value()) {
          rows.append(QJsonObject{{"key", fromStd(info.name)}, {"is_configured", info.configured}});
        }
        reply(QJsonObject{{"secrets", rows}, {"next_key", QJsonValue()}}, {});
      }));
}

HostProviderChatBackend::~HostProviderChatBackend() {
  m_receiver->detach();
  m_coreReceiver->detach();
  m_turns.clear();
  m_calls.clear();
  m_providerCalls.clear();
  m_host.reset();
}


QJsonArray HostProviderChatBackend::history(const QString &threadId) const {
  const auto found = m_threads.constFind(threadId);
  return found == m_threads.cend() ? QJsonArray{} : found->history;
}

HostProviderChatBackend::Thread &HostProviderChatBackend::thread(const QString &id) {
  auto &entry = m_threads[id];
  if (entry.row.isEmpty()) {
    entry.row = {{"id", id},          {"title", "New chat"},
                 {"project_id", "default"}, {"created_at", now()},
                 {"updated_at", now()}};
  }
  return entry;
}

void HostProviderChatBackend::open(Events events) {
  ++m_generation;
  m_events = std::move(events);
}

void HostProviderChatBackend::close() {
  ++m_generation;
  m_events = nullptr;
  m_turns.clear();
  m_approvals.clear();
  m_calls.clear();
  m_providerCalls.clear();
  m_modelWaiters.clear();
  m_modelsRunning = false;
  m_models.reset();
  // m_calls held the rule load, if one ran: the next turn starts another.
  m_rulesLoading = false;
  m_waitingTurns.clear();
}

void HostProviderChatBackend::keep(host::Task task) {
  std::erase_if(m_calls, [](const host::Task &t) { return !t.pending(); });
  m_calls.push_back(std::move(task));
}

void HostProviderChatBackend::keepProvider(nodetool::Task task) {
  std::erase_if(m_providerCalls, [](const nodetool::Task &t) { return !t.pending(); });
  m_providerCalls.push_back(std::move(task));
}

void HostProviderChatBackend::later(Reply reply, QJsonValue result, QString error) {
  QTimer::singleShot(0, this,
                     [self = QPointer(this), generation = m_generation,
                      reply = std::move(reply), result = std::move(result),
                      error = std::move(error)] {
                       if (self && generation == self->m_generation) {
                         reply(result, error);
                       }
                     });
}

void HostProviderChatBackend::call(const QString &procedure,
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
    m_turns.erase(id);
    m_approvals.removeIf([&](auto it) { return it.value().threadId == id; });
    m_threads.remove(id);
    later(std::move(reply), QJsonObject{}, {});
  } else if (procedure == "messages.list" && m_threads.contains(id)) {
    // Newest first, as the server pages it. One page holds all.
    QJsonArray rows;
    const auto stored = m_threads[id].history;
    for (auto it = stored.end(); it != stored.begin();) {
      rows.append(*--it);
    }
    later(std::move(reply), QJsonObject{{"messages", rows}, {"next", QString{}}}, {});
  } else if (procedure == "settings.secrets.upsert") {
    saveSecret(input, std::move(reply));
  } else if (procedure == "settings.secrets.list") {
    listSecrets(std::move(reply));
  } else if (!m_host && procedure.startsWith("models.")) {
    later(std::move(reply), {}, m_openError);
  } else if (procedure == "models.providers") {
    // A new picker load: list the models again.
    m_models.reset();
    answerProviders(false, std::move(reply));
  } else if (procedure == "settings.providerCatalog" && m_host) {
    answerProviders(true, std::move(reply));
  } else if (procedure == "models.rankedKeys") {
    later(std::move(reply), QJsonArray{}, {});
  } else if (procedure == "models.llmByProvider") {
    answerModels(input["provider"].toString(), std::move(reply));
  } else {
    later(std::move(reply), {},
          QStringLiteral("%1 is not available in the Host provider backend")
              .arg(procedure));
  }
}

// models.providers lists configured providers. settings.providerCatalog
// lists every granted provider with its configured flag.
void HostProviderChatBackend::answerProviders(bool catalog, Reply reply) {
  keepProvider(m_host->listProviders().then(
      m_coreReceiver,
      [self = QPointer(this), generation = m_generation, catalog,
       reply = std::move(reply)](nodetool::Result<std::vector<nodetool::ProviderInfo>> result) {
        if (!self || generation != self->m_generation) {
          return;
        }
        if (!result) {
          reply({}, fromStd(result.error().message));
          return;
        }
        QJsonArray rows;
        for (const auto &provider : result.value()) {
          const auto id = fromStd(provider.id);
          if (catalog) {
            rows.append(QJsonObject{{"provider", id},
                                    {"name", fromStd(provider.name)},
                                    {"keys", QJsonArray{fromStd(provider.keyName)}},
                                    {"configured", provider.configured}});
          } else if (provider.configured) {
            rows.append(QJsonObject{{"provider", id},
                                    {"display_name", fromStd(provider.name)},
                                    {"access", "remote_api"},
                                    {"capabilities", QJsonArray{"generate_message"}}});
          }
        }
        reply(rows, {});
      }));
}

void HostProviderChatBackend::answerModels(const QString &provider, Reply reply) {
  const auto answer = [this](const QString &id, const Reply &to) {
    if (!m_modelsError.isEmpty()) {
      to({}, m_modelsError);
      return;
    }
    // A reload reset the list after this answer was queued: wait for it.
    if (!m_models) {
      answerModels(id, to);
      return;
    }
    QJsonArray rows;
    for (const auto value : *m_models) {
      if (value.toObject()["provider"] == id) {
        rows.append(value);
      }
    }
    to(rows, {});
  };
  if (m_models) {
    later([answer, provider, reply = std::move(reply)](QJsonValue, QString) {
      answer(provider, reply);
    }, {}, {});
    return;
  }
  m_modelWaiters.emplace_back(provider, std::move(reply));
  if (m_modelsRunning) {
    return;
  }
  m_modelsRunning = true;
  keepProvider(m_host->listModels(nodetool::Capability::Chat).then(
      m_coreReceiver,
      [self = QPointer(this), generation = m_generation,
       answer](nodetool::Result<std::vector<nodetool::ModelInfo>> result) {
        if (!self || generation != self->m_generation) {
          return;
        }
        self->m_modelsRunning = false;
        QJsonArray rows;
        self->m_modelsError.clear();
        if (result) {
          for (const auto &model : result.value()) {
            const auto id = fromStd(model.id);
            rows.append(QJsonObject{
                {"id", id},
                {"name", model.name.empty() ? id : fromStd(model.name)},
                {"provider", fromStd(model.providerId)},
                {"type", "language_model"},
                {"supports_tools", true}});
          }
        } else {
          self->m_modelsError = fromStd(result.error().message);
        }
        self->m_models = rows;
        const auto waiters = std::exchange(self->m_modelWaiters, {});
        for (const auto &[id, to] : waiters) {
          answer(id, to);
        }
      }));
}

bool HostProviderChatBackend::send(const QJsonObject &command) {
  if (!m_events) {
    return false;
  }
  if (command["type"] == "tool_approval_response") {
    const auto found = m_approvals.constFind(command["approval_id"].toString());
    if (found == m_approvals.cend() || !m_host) {
      return false;
    }
    const auto decision = command["decision"].toString();
    const bool approved = decision == "allow" || decision == "allow_always";
    if (decision == "allow_always") {
      // Later calls of this tool run without asking, after a restart too.
      m_alwaysAllow.insert(found->name);
      if (m_settings) {
        keep(m_settings->setToolRule(toStd(found->name), host::ToolRule::AlwaysAllow)
                 .then(m_receiver, [](host::Result<std::vector<std::string>>) {}));
      }
    }
    const auto answered = m_host->answerApproval(found->turnId, found->id, approved);
    m_approvals.erase(found);
    return answered.has_value();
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
    if (found != m_turns.end()) {
      found->second.task.cancel();
    }
    m_approvals.removeIf([&](auto it) { return it.value().threadId == data["thread_id"].toString(); });
  }
  return true;
}

void HostProviderChatBackend::startTurn(const QJsonObject &message) {
  if (!m_rulesLoaded) {
    m_waitingTurns.push_back(message);
    loadRules();
    return;
  }
  runTurn(message);
}

void HostProviderChatBackend::runTurn(const QJsonObject &message) {
  const auto threadId = message["thread_id"].toString();
  auto &entry = thread(threadId);
  const auto earlier = entry.history;
  auto stored = message;
  stored["type"] = "message";
  stored["role"] = "user";
  if (stored["id"].toString().isEmpty()) {
    stored["id"] = newId();
  }
  stored["created_at"] = now();
  entry.history.append(stored);
  entry.row["updated_at"] = now();
  if (!m_host) {
    deliver(threadId, {{"type", "error"}, {"message", m_openError}});
    return;
  }
  nodetool::TurnRequest request;
  request.providerId = toStd(message["provider"].toString());
  request.model = toStd(message["model"].toString());
  request.history = requestMessages(earlier);
  request.userInput = toStd(promptText(message["content"]));
  request.tools = {nodetool::GuestTool::CodeAct, nodetool::GuestTool::WebFetch};
  if (!m_alwaysAllow.contains(QStringLiteral("web_fetch"))) {
    request.needsApproval = {nodetool::GuestTool::WebFetch};
  }
  // A new turn replaces a running one in the same thread.
  m_turns.erase(threadId);
  m_approvals.removeIf([&](auto it) { return it.value().threadId == threadId; });
  auto &turn = m_turns[threadId];
  turn.serial = ++m_nextTurn;
  turn.task = m_host->runTurn(std::move(request))
                  .then(
                      m_coreReceiver,
                      [self = QPointer(this), generation = m_generation,
                       threadId](std::span<const nodetool::ChatChunk> chunks) {
                        if (self && generation == self->m_generation) {
                          self->onChunks(threadId, chunks);
                        }
                      },
                      [self = QPointer(this), generation = m_generation,
                       threadId](nodetool::Result<nodetool::ChatEnd> end) {
                        if (self && generation == self->m_generation) {
                          self->onEnd(threadId, std::move(end));
                        }
                      });
}

void HostProviderChatBackend::onChunks(const QString &threadId,
                                       std::span<const nodetool::ChatChunk> chunks) {
  auto found = m_turns.find(threadId);
  if (found == m_turns.end()) {
    return;
  }
  const auto serial = found->second.serial;
  for (const auto &chunk : chunks) {
    switch (chunk.kind) {
    case nodetool::ChatChunk::Kind::Text:
      found->second.text += fromStd(chunk.text);
      deliver(threadId, {{"type", "chunk"}, {"content", fromStd(chunk.text)}, {"done", false}});
      break;
    case nodetool::ChatChunk::Kind::Thinking:
      deliver(threadId, {{"type", "chunk"},
                         {"content", fromStd(chunk.text)},
                         {"thinking", true},
                         {"done", false}});
      break;
    case nodetool::ChatChunk::Kind::ToolCall: {
      const QJsonObject call{{"id", fromStd(chunk.toolCall.id)},
                             {"name", fromStd(chunk.toolCall.name)},
                             {"args", parseArgs(chunk.toolCall.argsJson)}};
      found->second.calls.append(call);
      found->second.usedTools = true;
      deliver(threadId, {{"type", "tool_call_update"},
                         {"tool_call_id", call["id"]},
                         {"name", call["name"]},
                         {"args", call["args"]}});
      break;
    }
    case nodetool::ChatChunk::Kind::ToolResult: {
      const auto callId = fromStd(chunk.toolResult.id);
      const auto result = parseResult(chunk.toolResult.resultJson);
      // The live row shows the result. The stored messages carry it on reload,
      // so they are not delivered: the session would show the call twice.
      deliver(threadId, {{"type", "tool_call_update"},
                         {"tool_call_id", callId},
                         {"name", fromStd(chunk.toolResult.name)},
                         {"result", result},
                         {"is_error", chunk.toolResult.isError}});
      flushAssistant(threadId, found->second);
      store(threadId, {{"type", "message"},
                         {"id", newId()},
                         {"role", "tool"},
                         {"tool_call_id", callId},
                         {"name", fromStd(chunk.toolResult.name)},
                         {"is_error", chunk.toolResult.isError},
                         {"content", result}});
      break;
    }
    case nodetool::ChatChunk::Kind::ApprovalRequest: {
      const auto name = fromStd(chunk.approval.name);
      // "Always allow" given earlier in this turn: no second card.
      if (m_alwaysAllow.contains(name)) {
        (void)m_host->answerApproval(chunk.approval.turnId, chunk.approval.id, true);
        break;
      }
      const auto approvalId = QStringLiteral("%1:%2").arg(chunk.approval.turnId).arg(fromStd(chunk.approval.id));
      m_approvals.insert(approvalId, {threadId, chunk.approval.turnId, chunk.approval.id, name});
      deliver(threadId, {{"type", "tool_approval_request"},
                         {"approval_id", approvalId},
                         {"name", name},
                         {"category", "external"},
                         {"args", parseArgs(chunk.approval.argsJson)},
                         {"description", QStringLiteral("Allow %1 to run?").arg(name)}});
      break;
    }
    }
    // A delivered event can end the turn or start a new one in its place.
    found = m_turns.find(threadId);
    if (found == m_turns.end() || found->second.serial != serial) {
      return;
    }
  }
}

// Stores the assistant message that holds the calls streamed so far, before
// their results.
void HostProviderChatBackend::flushAssistant(const QString &threadId, Turn &turn) {
  if (turn.calls.isEmpty()) {
    return;
  }
  store(threadId, {{"type", "message"},
                     {"id", newId()},
                     {"role", "assistant"},
                     {"content", std::exchange(turn.text, {})},
                     {"tool_calls", std::exchange(turn.calls, {})}});
}

void HostProviderChatBackend::onEnd(const QString &threadId,
                                    nodetool::Result<nodetool::ChatEnd> end) {
  const auto found = m_turns.find(threadId);
  if (found == m_turns.end()) {
    return;
  }
  auto turn = std::move(found->second);
  m_turns.erase(found);
  m_approvals.removeIf([&](auto it) { return it.value().threadId == threadId; });
  if (!m_threads.contains(threadId)) {
    return;
  }
  flushAssistant(threadId, turn);
  QJsonObject reply{{"type", "message"},
                    {"id", newId()},
                    {"role", "assistant"},
                    {"content", turn.text}};
  if (!end) {
    // Keep the text streamed before a stop or failure.
    if (!turn.text.isEmpty()) {
      reply["thread_id"] = threadId;
      reply["created_at"] = now();
      m_threads[threadId].history.append(reply);
    }
    if (end.error().code == nodetool::Errc::Cancelled) {
      deliver(threadId, {{"type", "generation_stopped"}, {"message", "Stopped"}});
    } else {
      deliver(threadId, {{"type", "error"}, {"message", fromStd(end.error().message)}});
    }
    return;
  }
  if (!turn.text.isEmpty() || !turn.usedTools) {
    deliver(threadId, reply);
  } else {
    deliver(threadId, {{"type", "chunk"}, {"content", QString{}}, {"done", true}});
  }
}

void HostProviderChatBackend::store(const QString &threadId, QJsonObject message) {
  message["thread_id"] = threadId;
  message["created_at"] = now();
  thread(threadId).history.append(message);
}

void HostProviderChatBackend::deliver(const QString &threadId, QJsonObject event) {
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
