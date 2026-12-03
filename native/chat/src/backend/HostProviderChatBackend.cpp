#include "backend/HostProviderChatBackend.h"
#include <QDateTime>
#include <QJsonDocument>
#include <QPointer>
#include <QTimer>
#include <QUuid>
#include <algorithm>
#include <cstdlib>
#include <mutex>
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
std::string argsText(const QJsonValue &args) {
  if (args.isString()) {
    return toStd(args.toString());
  }
  return QJsonDocument(args.toObject()).toJson(QJsonDocument::Compact).toStdString();
}
std::vector<host::ChatMessage> requestMessages(const QJsonArray &history) {
  std::vector<host::ChatMessage> out;
  for (const auto value : history) {
    const auto message = value.toObject();
    const auto role = message["role"].toString();
    host::ChatMessage converted;
    if (role == "user") {
      converted.role = host::ChatMessage::Role::User;
      converted.text = toStd(promptText(message["content"]));
    } else if (role == "assistant") {
      converted.role = host::ChatMessage::Role::Assistant;
      converted.text = toStd(promptText(message["content"]));
      for (const auto call : message["tool_calls"].toArray()) {
        const auto object = call.toObject();
        converted.toolCalls.push_back({toStd(object["id"].toString()),
                                       toStd(object["name"].toString()),
                                       argsText(object["args"])});
      }
    } else if (role == "tool") {
      converted.role = host::ChatMessage::Role::Tool;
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
} // namespace

std::optional<std::string> EnvSecretSource::read(std::string_view name) {
  const auto value = qgetenv(std::string(name).c_str());
  if (value.isEmpty()) {
    return std::nullopt;
  }
  return value.toStdString();
}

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

std::vector<std::string> HostProviderChatBackend::grantedProviders() {
  return {"openai", "anthropic", "gemini", "groq"};
}

HostProviderChatBackend::HostProviderChatBackend(host::ProviderOptions options,
                                                 QObject *parent)
    // Shared: the Host holds the receiver weakly while an operation runs.
    : QObject(parent), m_receiver(std::make_shared<GuiReceiver>(this)) {
  host::ProviderGrants grants;
  grants.providerIds = grantedProviders();
  grants.providerChat = true;
  auto opened = host::providers::open(std::move(options), std::move(grants));
  if (opened) {
    m_host = std::move(opened).value();
  } else {
    m_openError = fromStd(opened.error().message);
  }
  m_initialThread = newId();
  thread(m_initialThread).row["title"] = "Local chat";
}

HostProviderChatBackend::~HostProviderChatBackend() {
  m_receiver->detach();
  m_turns.clear();
  m_calls.clear();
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
  m_calls.clear();
  m_modelWaiters.clear();
  m_modelsRunning = false;
  m_models.reset();
}

void HostProviderChatBackend::keep(host::Task task) {
  std::erase_if(m_calls, [](const host::Task &t) { return !t.pending(); });
  m_calls.push_back(std::move(task));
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
  keep(m_host->listProviders().then(
      m_receiver,
      [self = QPointer(this), generation = m_generation, catalog,
       reply = std::move(reply)](host::Result<std::vector<host::ProviderInfo>> result) {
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
  keep(m_host->listModels(host::Capability::Chat).then(
      m_receiver,
      [self = QPointer(this), generation = m_generation,
       answer](host::Result<std::vector<host::ModelInfo>> result) {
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
  }
  return true;
}

void HostProviderChatBackend::startTurn(const QJsonObject &message) {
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
  if (!m_host) {
    deliver(threadId, {{"type", "error"}, {"message", m_openError}});
    return;
  }
  host::ChatRequest request;
  request.providerId = toStd(message["provider"].toString());
  request.model = toStd(message["model"].toString());
  request.messages = requestMessages(entry.history);
  // A new turn replaces a running one in the same thread.
  m_turns.erase(threadId);
  auto &turn = m_turns[threadId];
  turn.task = m_host->chat(std::move(request))
                  .then(
                      m_receiver,
                      [self = QPointer(this), generation = m_generation,
                       threadId](std::span<const host::ChatChunk> chunks) {
                        if (self && generation == self->m_generation) {
                          self->onChunks(threadId, chunks);
                        }
                      },
                      [self = QPointer(this), generation = m_generation,
                       threadId](host::Result<host::ChatEnd> end) {
                        if (self && generation == self->m_generation) {
                          self->onEnd(threadId, std::move(end));
                        }
                      });
}

void HostProviderChatBackend::onChunks(const QString &threadId,
                                       std::span<const host::ChatChunk> chunks) {
  const auto found = m_turns.find(threadId);
  if (found == m_turns.end()) {
    return;
  }
  for (const auto &chunk : chunks) {
    switch (chunk.kind) {
    case host::ChatChunk::Kind::Text:
      found->second.text += fromStd(chunk.text);
      deliver(threadId, {{"type", "chunk"}, {"content", fromStd(chunk.text)}, {"done", false}});
      break;
    case host::ChatChunk::Kind::Thinking:
      deliver(threadId, {{"type", "chunk"},
                         {"content", fromStd(chunk.text)},
                         {"thinking", true},
                         {"done", false}});
      break;
    case host::ChatChunk::Kind::ToolCall: {
      const QJsonObject call{{"id", fromStd(chunk.toolCall.id)},
                             {"name", fromStd(chunk.toolCall.name)},
                             {"args", parseArgs(chunk.toolCall.argsJson)}};
      found->second.calls.append(call);
      deliver(threadId, {{"type", "tool_call_update"},
                         {"tool_call_id", call["id"]},
                         {"name", call["name"]},
                         {"args", call["args"]}});
      break;
    }
    }
    if (!m_turns.contains(threadId)) {
      return;
    }
  }
}

void HostProviderChatBackend::onEnd(const QString &threadId,
                                    host::Result<host::ChatEnd> end) {
  const auto found = m_turns.find(threadId);
  if (found == m_turns.end()) {
    return;
  }
  const auto text = found->second.text;
  const auto calls = found->second.calls;
  m_turns.erase(found);
  if (!m_threads.contains(threadId)) {
    return;
  }
  QJsonObject reply{{"type", "message"},
                    {"id", newId()},
                    {"role", "assistant"},
                    {"content", text}};
  if (!end) {
    // Keep the text streamed before a stop or failure.
    if (!text.isEmpty()) {
      reply["thread_id"] = threadId;
      reply["created_at"] = now();
      m_threads[threadId].history.append(reply);
    }
    if (end.error().code == host::Errc::Cancelled) {
      deliver(threadId, {{"type", "generation_stopped"}, {"message", "Stopped"}});
    } else {
      deliver(threadId, {{"type", "error"}, {"message", fromStd(end.error().message)}});
    }
    return;
  }
  if (calls.isEmpty()) {
    deliver(threadId, reply);
    return;
  }
  reply["tool_calls"] = calls;
  deliver(threadId, reply);
  for (const auto call : calls) {
    deliver(threadId, {{"type", "message"},
                       {"id", newId()},
                       {"role", "tool"},
                       {"tool_call_id", call.toObject()["id"]},
                       {"name", call.toObject()["name"]},
                       {"is_error", true},
                       {"content", QJsonObject{{"error", "No tool runs in the Host provider backend."}}}});
  }
  deliver(threadId, {{"type", "chunk"}, {"content", QString{}}, {"done", true}});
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
