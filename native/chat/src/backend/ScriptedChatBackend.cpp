#include "backend/ScriptedChatBackend.h"
#include <QDateTime>
#include <QJsonDocument>
#include <QPointer>
#include <QRegularExpression>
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
} // namespace

ScriptedChatBackend::ScriptedChatBackend(QObject *parent)
    : QObject(parent), m_timer(this) {
  m_timer.setInterval(30);
  connect(&m_timer, &QTimer::timeout, this, &ScriptedChatBackend::tick);
  m_fallback.steps.push_back({.text = "The script has no reply for this prompt."});
  loadScript(defaultScript());
  m_initialThread = newId();
  thread(m_initialThread).row["title"] = "Local chat";
}

QByteArray ScriptedChatBackend::defaultScript() {
  return R"({"turns": [
    {"match": "tool", "steps": [
      {"tool_call": {"name": "read_file", "args": {"path": "notes.txt"},
                     "result": {"content": "Scene one: a quiet street."}}},
      {"text": "The file describes a quiet street."}]},
    {"match": "error", "steps": [
      {"text": "Starting the reply. "},
      {"error": "The scripted provider failed."}]},
    {"model": "scripted-mini", "steps": [{"text": "Scripted Mini answers in one short line."}]},
    {"steps": [{"text": "This is the local test backend. It streams this reply one token at a time and keeps the conversation in memory. Type tool for a tool call or error for a failed turn."}]}
  ],
  "providers": [
    {"provider": "scripted", "display_name": "Scripted", "models": [
      {"id": "scripted-pro", "name": "Scripted Pro", "supports_tools": true},
      {"id": "scripted-mini", "name": "Scripted Mini", "supports_tools": true}]},
    {"provider": "echo", "display_name": "Echo", "models": [
      {"id": "echo-tools", "name": "Echo Tools", "supports_tools": true},
      {"id": "echo-plain", "name": "Echo Plain", "supports_tools": false}]}
  ]})";
}

QString ScriptedChatBackend::loadScript(const QByteArray &json) {
  QJsonParseError parseError;
  const auto document = QJsonDocument::fromJson(json, &parseError);
  if (parseError.error != QJsonParseError::NoError) {
    return parseError.errorString();
  }
  // value() copies: operator[] on a temporary object returns a QJsonValueRef
  // that points into the temporary and dangles after this statement.
  const auto root = document.object();
  const QJsonValue turns = root.value("turns");
  if (!turns.isArray() || turns.toArray().isEmpty()) {
    return QStringLiteral("The script needs a non-empty \"turns\" array");
  }
  std::vector<Turn> parsed;
  for (const auto value : turns.toArray()) {
    const auto object = value.toObject();
    Turn turn{.match = object["match"].toString(),
              .model = object["model"].toString()};
    for (const auto stepValue : object["steps"].toArray()) {
      const auto step = stepValue.toObject();
      const auto call = step["tool_call"].toObject();
      if (step["text"].isString()) {
        turn.steps.push_back({.text = step["text"].toString()});
      } else if (step["error"].isString()) {
        turn.steps.push_back({.error = step["error"].toString()});
      } else if (!call["name"].toString().isEmpty()) {
        turn.steps.push_back({.tool = call["name"].toString(),
                              .args = call["args"].toObject(),
                              .result = call["result"].toObject()});
      } else {
        return QStringLiteral("Each step needs text, error or tool_call.name");
      }
    }
    if (turn.steps.empty()) {
      return QStringLiteral("Each turn needs at least one step");
    }
    parsed.push_back(std::move(turn));
  }
  QJsonArray providers;
  QHash<QString, QJsonArray> models;
  const QJsonValue section = root.contains("providers")
                                 ? root.value("providers")
                                 : QJsonDocument::fromJson(defaultScript())
                                       .object()
                                       .value("providers");
  for (const auto value : section.toArray()) {
    const auto entry = value.toObject();
    const auto id = entry["provider"].toString();
    if (id.isEmpty() || models.contains(id)) {
      continue;
    }
    QJsonArray rows;
    for (const auto modelValue : entry["models"].toArray()) {
      auto model = modelValue.toObject();
      if (model["id"].toString().isEmpty()) {
        continue;
      }
      model["provider"] = id;
      model["type"] = "language_model";
      rows.append(model);
    }
    models.insert(id, rows);
    providers.append(QJsonObject{
        {"provider", id},
        {"display_name", entry["display_name"].toString(id)},
        {"access", "in_process"},
        {"capabilities", QJsonArray{"generate_message"}}});
  }
  m_turns = std::move(parsed);
  m_nextTurn = 0;
  m_providers = providers;
  m_models = std::move(models);
  return {};
}

QJsonArray ScriptedChatBackend::history(const QString &threadId) const {
  const auto found = m_threads.constFind(threadId);
  return found == m_threads.cend() ? QJsonArray{} : found->history;
}

ScriptedChatBackend::Thread &ScriptedChatBackend::thread(const QString &id) {
  auto &entry = m_threads[id];
  if (entry.row.isEmpty()) {
    entry.row = {{"id", id},          {"title", "New chat"},
                 {"project_id", "default"}, {"created_at", now()},
                 {"updated_at", now()}};
  }
  return entry;
}

void ScriptedChatBackend::open(Events events) {
  ++m_generation;
  m_events = std::move(events);
}

void ScriptedChatBackend::close() {
  ++m_generation;
  m_events = nullptr;
  m_timer.stop();
  for (auto &entry : m_threads) {
    entry.pending.clear();
    entry.partial.clear();
  }
}

void ScriptedChatBackend::call(const QString &procedure,
                               const QJsonObject &input, Reply reply) {
  QJsonValue result;
  QString error;
  const auto id = input["thread_id"].toString(input["id"].toString());
  if (procedure == "threads.list") {
    QJsonArray rows;
    for (const auto &entry : std::as_const(m_threads)) {
      rows.append(entry.row);
    }
    result = QJsonObject{{"threads", rows}};
  } else if (procedure == "threads.create") {
    result = thread(newId()).row;
  } else if (procedure == "threads.update" && m_threads.contains(id)) {
    m_threads[id].row["title"] = input["title"];
    result = m_threads[id].row;
  } else if (procedure == "threads.delete" && m_threads.remove(id)) {
    result = QJsonObject{};
  } else if (procedure == "models.providers") {
    result = m_providers;
  } else if (procedure == "models.llmByProvider" &&
             m_models.contains(input["provider"].toString())) {
    result = m_models.value(input["provider"].toString());
  } else if (procedure == "settings.providerCatalog" ||
             procedure == "models.rankedKeys") {
    result = QJsonArray{};
  } else if (procedure == "messages.list" && m_threads.contains(id)) {
    // reverse: newest first, as the server pages it. One page holds all.
    QJsonArray rows;
    const auto stored = m_threads[id].history;
    for (auto it = stored.end(); it != stored.begin();) {
      rows.append(*--it);
    }
    result = QJsonObject{{"messages", rows}, {"next", QString{}}};
  } else {
    error = QStringLiteral("%1 is not available in the local backend")
                .arg(procedure);
  }
  QTimer::singleShot(0, this,
                     [self = QPointer(this), generation = m_generation,
                      reply = std::move(reply), result, error] {
                       if (self && generation == self->m_generation) {
                         reply(result, error);
                       }
                     });
}

bool ScriptedChatBackend::send(const QJsonObject &command) {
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
    stopTurn(data["thread_id"].toString());
  }
  // Other commands (set_open_project, list_chat_turns, manifests) have no
  // local effect.
  return true;
}

const ScriptedChatBackend::Turn &
ScriptedChatBackend::pickTurn(const QString &prompt, const QString &model) {
  // The model's own turns come first, then the turns for every model.
  for (const auto &owner : {model, QString{}}) {
    for (const auto &turn : m_turns) {
      if (turn.model == owner && !turn.match.isEmpty() &&
          prompt.contains(turn.match, Qt::CaseInsensitive)) {
        return turn;
      }
    }
    for (std::size_t i = 0; i < m_turns.size(); ++i) {
      const auto &turn = m_turns[(m_nextTurn + i) % m_turns.size()];
      if (turn.model == owner && turn.match.isEmpty()) {
        m_nextTurn = (m_nextTurn + i + 1) % m_turns.size();
        return turn;
      }
    }
  }
  return m_fallback;
}

void ScriptedChatBackend::startTurn(const QJsonObject &message) {
  const auto threadId = message["thread_id"].toString();
  auto &entry = thread(threadId);
  auto stored = message;
  stored["created_at"] = now();
  entry.history.append(stored);
  m_sentModels.append(QJsonObject{{"provider", message["provider"]},
                                  {"model", message["model"]}});
  entry.row["updated_at"] = now();
  static const QRegularExpression token(QStringLiteral("\\S+\\s*|\\s+"));
  QString reply;
  for (const auto &step : pickTurn(promptText(message["content"]),
                                      message["model"].toString())
                                 .steps) {
    if (!step.tool.isEmpty()) {
      const auto callId = newId();
      entry.pending.push_back({{"type", "tool_call_update"},
                               {"tool_call_id", callId},
                               {"name", step.tool},
                               {"args", step.args}});
      entry.pending.push_back({{"type", "tool_result_update"},
                               {"tool_call_id", callId},
                               {"name", step.tool},
                               {"result", step.result}});
    } else if (!step.error.isEmpty()) {
      entry.pending.push_back({{"type", "error"}, {"message", step.error}});
      reply.clear();
      break;
    } else {
      for (auto it = token.globalMatch(step.text); it.hasNext();) {
        entry.pending.push_back({{"type", "chunk"},
                                 {"content", it.next().captured()},
                                 {"done", false}});
      }
      reply += step.text;
    }
  }
  if (!entry.pending.empty() && entry.pending.back()["type"] != "error") {
    // The final message settles the turn and replaces the streamed text. It
    // is the last event, so the stored history is complete when the session
    // turns idle.
    entry.pending.push_back({{"type", "message"},
                             {"id", newId()},
                             {"role", "assistant"},
                             {"content", reply}});
  }
  m_timer.start();
}

void ScriptedChatBackend::stopTurn(const QString &threadId) {
  const auto found = m_threads.find(threadId);
  if (found == m_threads.end() || found->pending.empty()) {
    return;
  }
  found->pending.clear();
  found->pending.push_back({{"type", "generation_stopped"}, {"message", "Stopped"}});
  m_timer.start();
}

void ScriptedChatBackend::tick() {
  bool active = false;
  // Copy the ids: delivery can reach the session, which can call back in.
  const auto ids = m_threads.keys();
  const auto generation = m_generation;
  for (const auto &id : ids) {
    const auto found = m_threads.find(id);
    if (found == m_threads.end() || found->pending.empty()) {
      continue;
    }
    auto event = found->pending.front();
    found->pending.pop_front();
    active = active || !found->pending.empty();
    deliver(id, event);
    if (generation != m_generation) {
      return;
    }
  }
  if (!active) {
    m_timer.stop();
  }
}

void ScriptedChatBackend::deliver(const QString &threadId, QJsonObject event) {
  auto &entry = thread(threadId);
  event["thread_id"] = threadId;
  const auto type = event["type"].toString();
  if (type == "chunk") {
    entry.partial += event["content"].toString();
  } else if (type == "message") {
    event["created_at"] = now();
    entry.history.append(event);
    entry.partial.clear();
  } else if (type == "error" || type == "generation_stopped") {
    // Keep the text streamed before a stop or failure.
    if (!entry.partial.isEmpty()) {
      entry.history.append(QJsonObject{{"type", "message"},
                                       {"id", newId()},
                                       {"thread_id", threadId},
                                       {"role", "assistant"},
                                       {"content", entry.partial},
                                       {"created_at", now()}});
    }
    entry.partial.clear();
  }
  if (m_events) {
    m_events(event);
  }
}
} // namespace nt::chat
