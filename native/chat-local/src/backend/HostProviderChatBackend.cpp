#include "backend/HostProviderChatBackend.h"
#include <QDateTime>
#include <QJsonDocument>
#include <QPointer>
#include <QTimer>
#include <QUuid>
#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <utility>
namespace nt::chat {
namespace host = nodetool;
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
std::string jsonText(const QJsonObject &object) {
  return QJsonDocument(object).toJson(QJsonDocument::Compact).toStdString();
}
// A tool result as the text a server stores in the message row.
QString resultText(const QJsonValue &result) {
  if (result.isString()) {
    return result.toString();
  }
  if (result.isArray()) {
    return QString::fromUtf8(QJsonDocument(result.toArray()).toJson(QJsonDocument::Compact));
  }
  if (result.isObject()) {
    return QString::fromUtf8(QJsonDocument(result.toObject()).toJson(QJsonDocument::Compact));
  }
  // A number, a boolean or null: its JSON text.
  const auto wrapped = QString::fromUtf8(QJsonDocument(QJsonArray{result}).toJson(QJsonDocument::Compact));
  return wrapped.mid(1, wrapped.size() - 2);
}
// The result a server stores for a tool call that a turn left open
// (SUPERSEDED_TOOL_RESULT in packages/websocket/src/chat-tool-call-repair.ts).
QString interruptedResult() {
  return QStringLiteral(
      "[interrupted] A new user message ended this turn before the result of this tool call was "
      "recorded. The call may already have run and taken effect \u2014 its outcome is unknown. "
      "Check the current state before running it again.");
}
// The tools of a client_tools_manifest as the provider sidecar takes them.
std::vector<nodetool::ToolSpec> hostToolSpecs(const QJsonArray &manifest) {
  std::vector<nodetool::ToolSpec> out;
  for (const auto value : manifest) {
    const auto tool = value.toObject();
    const auto name = tool["name"].toString();
    if (name.isEmpty()) {
      continue;
    }
    auto schema = tool["parameters"].toObject();
    if (schema.isEmpty()) {
      schema = tool["input_schema"].toObject(tool["inputSchema"].toObject());
    }
    out.push_back({toStd(name), toStd(tool["description"].toString()),
                   schema.isEmpty() ? std::string{} : jsonText(schema)});
  }
  return out;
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
} // namespace

std::vector<std::string> HostProviderChatBackend::grantedProviders() {
  return {"openai", "anthropic", "gemini", "groq"};
}

HostProviderChatBackend::HostProviderChatBackend(
    nodetool::ProviderOptions options, std::shared_ptr<host::Secrets> secrets,
    std::shared_ptr<host::Settings> settings, ChatStore store, QObject *parent)
    : QObject(parent), m_secrets(std::move(secrets)), m_settings(std::move(settings)),
      m_store(std::move(store)),
      // Shared: async operations hold the receiver weakly while running.
      m_receiver(nodetool::qt::Receiver::create(this)) {
  if (m_secrets) {
    options.secrets = m_secrets->source();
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
  if (!m_store) {
    m_initialThread = newId();
    thread(m_initialThread).row["title"] = "Local chat";
  }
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
  m_receiver.reset();
  m_turns.clear();
  m_calls.clear();
  m_storeCalls.clear();
  m_host.reset();
}

bool HostProviderChatBackend::storing() const {
  return std::ranges::any_of(m_storeCalls, [](const host::Task &task) { return task.pending(); });
}

void HostProviderChatBackend::request(host::Op<host::Bytes> operation, Done done) {
  std::erase_if(m_storeCalls, [](const host::Task &task) { return !task.pending(); });
  m_storeCalls.push_back(std::move(operation).then(
      // NOLINTNEXTLINE(clang-analyzer-cplusplus.NewDeleteLeaks): the task owns the callback
      m_receiver, [self = QPointer(this), generation = m_generation,
                   done = std::move(done)](host::Result<host::Bytes> result) {
        if (!self || generation != self->m_generation || !done) {
          return;
        }
        if (!result) {
          done(*self, {}, fromStd(result.error().message));
          return;
        }
        const auto view = result.value().view();
        QByteArray json(static_cast<qsizetype>(view.size()), Qt::Uninitialized);
        std::memcpy(json.data(), view.data(), view.size());
        done(*self, QJsonDocument::fromJson(json).object(), {});
      }));
}

void HostProviderChatBackend::write(const QString &procedure, const QJsonObject &input, Done done) {
  request(m_store.write(toStd(procedure), jsonText(input), host::Priority::Default), std::move(done));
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
  m_hostCalls.clear();
  m_loading.clear();
  m_calls.clear();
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

void HostProviderChatBackend::dropThread(const QString &threadId) {
  m_turns.erase(threadId);
  m_approvals.removeIf([&](auto it) { return it.value().threadId == threadId; });
  m_hostCalls.removeIf([&](auto it) { return it.value().threadId == threadId; });
  m_loading.remove(threadId);
  m_threads.remove(threadId);
}

// Threads and messages of a backend with no store.
void HostProviderChatBackend::callMemory(const QString &procedure,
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
    dropThread(id);
    later(std::move(reply), QJsonObject{}, {});
  } else if (procedure == "messages.list" && m_threads.contains(id)) {
    // Newest first, as the server pages it. One page holds all.
    QJsonArray rows;
    const auto stored = m_threads[id].history;
    for (auto it = stored.end(); it != stored.begin();) {
      rows.append(*--it);
    }
    later(std::move(reply), QJsonObject{{"messages", rows}, {"next", QString{}}}, {});
  } else {
    later(std::move(reply), {},
          QStringLiteral("%1 is not available in the Host provider backend")
              .arg(procedure));
  }
}

// Threads and messages of the store: reads through its rows, writes through
// its module call. The inputs and results are the server's.
void HostProviderChatBackend::callStore(const QString &procedure,
                                        const QJsonObject &input, Reply reply) {
  using host::rows::Kind;
  const auto id = input["id"].toString();
  if (procedure == "threads.list") {
    request(m_store.rows->list(Kind::Thread, jsonText(input)),
            [reply = std::move(reply)](HostProviderChatBackend &self, QJsonObject result, QString error) {
              if (!error.isEmpty()) {
                reply({}, error);
                return;
              }
              for (const auto row : result["threads"].toArray()) {
                self.m_threads[row.toObject()["id"].toString()].row = row.toObject();
              }
              reply(result, {});
            });
  } else if (procedure == "messages.list") {
    request(m_store.rows->list(Kind::Message, jsonText(input)),
            [reply = std::move(reply)](HostProviderChatBackend &, QJsonObject result, QString error) {
              if (!error.isEmpty()) {
                reply({}, error);
                return;
              }
              // The rows have no type. The session reads the server's shape.
              QJsonArray rows;
              for (const auto row : result["messages"].toArray()) {
                auto message = row.toObject();
                message["type"] = "message";
                rows.append(message);
              }
              reply(QJsonObject{{"messages", rows}, {"next", result["next"].toString()}}, {});
            });
  } else if (procedure == "threads.create" || procedure == "threads.update") {
    write(procedure, input,
          [created = procedure == "threads.create",
           reply = std::move(reply)](HostProviderChatBackend &self, QJsonObject result, QString error) {
            if (!error.isEmpty()) {
              reply({}, error);
              return;
            }
            auto &entry = self.m_threads[result["id"].toString()];
            entry.row = result;
            // A new thread has no stored message.
            entry.loaded = entry.loaded || created;
            reply(result, {});
          });
  } else if (procedure == "threads.delete") {
    // A running turn would write messages into the deleted thread.
    dropThread(id);
    write(procedure, input,
          [reply = std::move(reply)](HostProviderChatBackend &, QJsonObject result, QString error) {
            reply(error.isEmpty() ? QJsonValue(result) : QJsonValue(), error);
          });
  } else {
    later(std::move(reply), {},
          QStringLiteral("%1 is not available in the Host provider backend")
              .arg(procedure));
  }
}

void HostProviderChatBackend::call(const QString &procedure,
                                   const QJsonObject &input, Reply reply) {
  if (procedure.startsWith("threads.") || procedure.startsWith("messages.")) {
    if (m_store) {
      callStore(procedure, input, std::move(reply));
    } else {
      callMemory(procedure, input, std::move(reply));
    }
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
  keep(m_host->listProviders().then(
      m_receiver,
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
  const auto answer = [self = QPointer<HostProviderChatBackend>(this),
                       generation = m_generation](const QString &id, const Reply &to) {
    if (!self || generation != self->m_generation) {
      return;
    }
    if (!self->m_modelsError.isEmpty()) {
      to({}, self->m_modelsError);
      return;
    }
    // A reload reset the list after this answer was queued: wait for it.
    if (!self->m_models) {
      self->answerModels(id, to);
      return;
    }
    QJsonArray rows;
    for (const auto value : *self->m_models) {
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
  keep(m_host->listModels(nodetool::Capability::Chat).then(
      m_receiver,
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
          if (!self || generation != self->m_generation) {
            break;
          }
          answer(id, to);
        }
      }));
}

bool HostProviderChatBackend::send(const QJsonObject &command) {
  if (!m_events) {
    return false;
  }
  const auto type = command["type"].toString();
  if (type == "client_tools_manifest") {
    m_hostTools = command["tools"].toArray();
    return true;
  }
  if (type == "tool_result") {
    answerHostCall(command);
    return true;
  }
  if (type == "tool_approval_response") {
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
        std::erase_if(m_storeCalls, [](const host::Task &task) { return !task.pending(); });
        m_storeCalls.push_back(m_settings->setToolRule(toStd(found->name), host::ToolRule::AlwaysAllow)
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
    const auto threadId = data["thread_id"].toString();
    const auto found = m_turns.find(threadId);
    if (found != m_turns.end()) {
      found->second.task.cancel();
    } else if (m_loading.remove(threadId)) {
      // The turn waited for its history and stored nothing yet.
      deliver(threadId, {{"type", "generation_stopped"}, {"message", "Stopped"}});
    }
    m_approvals.removeIf([&](auto it) { return it.value().threadId == threadId; });
  }
  return true;
}

// The session ran a host tool: the model gets its result.
void HostProviderChatBackend::answerHostCall(const QJsonObject &result) {
  const auto found = m_hostCalls.constFind(result["tool_call_id"].toString());
  if (found == m_hostCalls.cend() || !m_host) {
    return;
  }
  // The result goes as JSON, so a text result keeps its type.
  const auto wrapped = QJsonDocument(QJsonArray{result["result"]}).toJson(QJsonDocument::Compact);
  auto json = wrapped.mid(1, wrapped.size() - 2).toStdString();
  if (!result["ok"].toBool(true) && !result["error"].toString().isEmpty()) {
    json = jsonText({{"error", result["error"]}});
  }
  (void)m_host->answerHostTool(found->turnId, toStd(found.key()), std::move(json),
                               !result["ok"].toBool(true));
  m_hostCalls.erase(found);
}

void HostProviderChatBackend::startTurn(const QJsonObject &message) {
  if (!m_rulesLoaded) {
    m_waitingTurns.push_back(message);
    loadRules();
    return;
  }
  runTurn(message);
}

void HostProviderChatBackend::loadHistory(const QString &threadId, const QString &cursor,
                                          QJsonArray rows) {
  QJsonObject query{{"thread_id", threadId}, {"limit", 1000}};
  if (!cursor.isEmpty()) {
    query["cursor"] = cursor;
  }
  request(m_store.rows->list(host::rows::Kind::Message, jsonText(query)),
          [threadId, rows = std::move(rows)](HostProviderChatBackend &self, QJsonObject result,
                                             QString error) mutable {
            if (!self.m_loading.contains(threadId)) {
              return;
            }
            if (!error.isEmpty()) {
              self.m_loading.remove(threadId);
              self.deliver(threadId, {{"type", "error"}, {"message", error}});
              return;
            }
            for (const auto row : result["messages"].toArray()) {
              auto message = row.toObject();
              message["type"] = "message";
              rows.append(message);
            }
            const auto next = result["next"].toString();
            if (!next.isEmpty()) {
              self.loadHistory(threadId, next, std::move(rows));
              return;
            }
            auto &entry = self.thread(threadId);
            entry.history = rows;
            entry.loaded = true;
            for (const auto &message : self.m_loading.take(threadId)) {
              self.runTurn(message);
            }
          });
}

void HostProviderChatBackend::runTurn(const QJsonObject &message) {
  const auto threadId = message["thread_id"].toString();
  if (m_store && !thread(threadId).loaded) {
    // The model gets the stored history, so the turn waits for it.
    auto &waiting = m_loading[threadId];
    waiting.push_back(message);
    if (waiting.size() == 1) {
      loadHistory(threadId, {}, {});
    }
    return;
  }
  // A new turn replaces a running one in the same thread.
  if (const auto running = m_turns.find(threadId); running != m_turns.end()) {
    closeCalls(threadId, running->second);
    m_turns.erase(running);
  }
  m_approvals.removeIf([&](auto it) { return it.value().threadId == threadId; });
  m_hostCalls.removeIf([&](auto it) { return it.value().threadId == threadId; });
  const auto earlier = thread(threadId).history;
  auto stored = message;
  stored["type"] = "message";
  stored["role"] = "user";
  if (stored["id"].toString().isEmpty()) {
    stored["id"] = newId();
  }
  store(threadId, stored, true);
  thread(threadId).row["updated_at"] = now();
  if (!m_host) {
    deliver(threadId, {{"type", "error"}, {"message", m_openError}});
    return;
  }
  nodetool::TurnRequest request;
  request.providerId = toStd(message["provider"].toString());
  request.model = toStd(message["model"].toString());
  request.history = requestMessages(earlier);
  request.userInput = toStd(promptText(message["content"]));
  request.tools = {nodetool::GuestTool::WebFetch};
  request.hostTools = hostToolSpecs(m_hostTools);
  if (!m_alwaysAllow.contains(QStringLiteral("web_fetch"))) {
    request.needsApproval = {nodetool::GuestTool::WebFetch};
  }
  auto &turn = m_turns[threadId];
  turn.serial = ++m_nextTurn;
  turn.provider = message["provider"].toString();
  turn.model = message["model"].toString();
  turn.task = m_host->runTurn(std::move(request))
                  .then(
                      m_receiver,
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
                             {"args", parseArgs(chunk.toolCall.argsJson)},
                             {"result", QJsonValue::Null}};
      found->second.calls.append(call);
      found->second.openCalls.insert(call["id"].toString(), call["name"].toString());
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
      found->second.openCalls.remove(callId);
      store(threadId, {{"type", "message"},
                         {"id", newId()},
                         {"role", "tool"},
                         {"tool_call_id", callId},
                         {"name", fromStd(chunk.toolResult.name)},
                         {"content", resultText(result)},
                         {"provider", found->second.provider},
                         {"model", found->second.model}});
      break;
    }
    case nodetool::ChatChunk::Kind::HostToolCall: {
      // The session runs the tool and answers with a tool_result frame.
      const auto callId = fromStd(chunk.hostCall.id);
      m_hostCalls.insert(callId, {threadId, chunk.hostCall.turnId});
      deliver(threadId, {{"type", "tool_call"},
                         {"tool_call_id", callId},
                         {"name", fromStd(chunk.hostCall.name)},
                         {"args", parseArgs(chunk.hostCall.argsJson)}});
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
                     {"tool_calls", std::exchange(turn.calls, {})},
                     {"provider", turn.provider},
                     {"model", turn.model}});
}

void HostProviderChatBackend::closeCalls(const QString &threadId, Turn &turn) {
  flushAssistant(threadId, turn);
  // A call with no result row makes the history one a provider refuses.
  for (auto it = turn.openCalls.cbegin(); it != turn.openCalls.cend(); ++it) {
    store(threadId, {{"type", "message"},
                       {"id", newId()},
                       {"role", "tool"},
                       {"tool_call_id", it.key()},
                       {"name", it.value()},
                       {"content", interruptedResult()},
                       {"provider", turn.provider},
                       {"model", turn.model}});
  }
  turn.openCalls.clear();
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
  m_hostCalls.removeIf([&](auto it) { return it.value().threadId == threadId; });
  if (!m_threads.contains(threadId)) {
    return;
  }
  QJsonObject reply{{"type", "message"},
                    {"id", newId()},
                    {"role", "assistant"},
                    {"content", turn.text},
                    {"provider", turn.provider},
                    {"model", turn.model}};
  if (!end) {
    // As a server: the text streamed before a stop or a failure is not stored.
    closeCalls(threadId, turn);
    if (end.error().code == nodetool::Errc::Cancelled) {
      deliver(threadId, {{"type", "generation_stopped"}, {"message", "Stopped"}});
      return;
    }
    const auto message = fromStd(end.error().message);
    deliver(threadId, {{"type", "error"}, {"message", message}});
    // A failed turn leaves its error in the history, as an assistant message.
    reply["content"] = QStringLiteral("I encountered an error: %1").arg(message);
    store(threadId, reply);
    deliver(threadId, reply);
    return;
  }
  flushAssistant(threadId, turn);
  if (!turn.text.isEmpty() || !turn.usedTools) {
    store(threadId, reply);
    deliver(threadId, reply);
  } else {
    deliver(threadId, {{"type", "chunk"}, {"content", QString{}}, {"done", true}});
  }
}

void HostProviderChatBackend::store(const QString &threadId, QJsonObject message, bool first) {
  message["thread_id"] = threadId;
  message["created_at"] = now();
  thread(threadId).history.append(message);
  if (!m_store) {
    return;
  }
  QJsonObject input{{"thread_id", threadId}, {"role", message["role"]}, {"content", message["content"]}};
  for (const auto *key : {"tool_calls", "tool_call_id", "provider", "model"}) {
    if (message.contains(QLatin1String(key))) {
      input[QLatin1String(key)] = message[QLatin1String(key)];
    }
  }
  if (message["role"] == "tool") {
    input["name"] = message["name"];
  }
  if (first) {
    // The user message keeps the id the session made, and the thread of a
    // first message is made when it has no row.
    input["id"] = message["id"];
    input["ensure_thread"] = true;
  }
  write(QStringLiteral("messages.create"), input,
        [threadId](HostProviderChatBackend &self, const QJsonObject &, const QString &error) {
          if (!error.isEmpty()) {
            self.deliver(threadId, {{"type", "error"},
                                    {"message", QStringLiteral("The message was not stored: %1").arg(error)}});
          }
        });
}

void HostProviderChatBackend::deliver(const QString &threadId, QJsonObject event) {
  event["thread_id"] = threadId;
  if (event["type"] == "message" && !event.contains("created_at")) {
    event["created_at"] = now();
  }
  if (m_events) {
    m_events(event);
  }
}
} // namespace nt::chat
