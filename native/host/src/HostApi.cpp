#include "nodetool/host.h"

#include "HostClient.h"
#include "RemoteHostTransport.h"
#include "nodetool/graph_runner.h"

#include <QPointer>
#include <nlohmann/json.hpp>

#include <utility>

namespace nodetool::host {

namespace {

using json = nlohmann::json;

ErrorCode mapErrorCode(std::string_view code,
                       gr::ServiceCallResult::Status status = gr::ServiceCallResult::Status::Error) {
  if (status == gr::ServiceCallResult::Status::Cancelled || code == "cancelled" ||
      code == "call_cancelled") {
    return ErrorCode::Cancelled;
  }
  if (code == "not_found") return ErrorCode::NotFound;
  if (code == "conflict") return ErrorCode::Conflict;
  if (code == "not_granted") return ErrorCode::NotGranted;
  if (code == "invalid") return ErrorCode::Invalid;
  if (status == gr::ServiceCallResult::Status::Stopped || code == "runner_stopped" ||
      code == "runner_unavailable" || code == "call_timeout" || code == "service_timeout" ||
      code == "reentrant_call" || code == "service_not_supported" || code == "no_runner" ||
      code == "transport") {
    return ErrorCode::Transport;
  }
  return ErrorCode::Unknown;
}

RawCallResponse fromServiceResult(const gr::ServiceCallResult& res, std::string_view backend) {
  RawCallResponse out;
  if (res.status == gr::ServiceCallResult::Status::Ok) {
    out.ok = true;
    out.valueJson = res.json;
    return out;
  }
  out.ok = false;
  out.error = Error{
      .code = mapErrorCode(res.errorCode, res.status),
      .message = res.errorMessage.empty() ? res.errorCode : res.errorMessage,
      .backend = std::string(backend),
  };
  return out;
}

std::string optString(const json& obj, const char* key) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_string()) {
    return it->get<std::string>();
  }
  return {};
}

std::optional<std::string> maybeString(const json& obj, const char* key) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_string()) {
    return it->get<std::string>();
  }
  return std::nullopt;
}

std::optional<int64_t> maybeInt64(const json& obj, const char* key) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_number_integer()) {
    return it->get<int64_t>();
  }
  return std::nullopt;
}

int optInt(const json& obj, const char* key, int fallback) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_number_integer()) {
    return it->get<int>();
  }
  return fallback;
}

int64_t optInt64(const json& obj, const char* key, int64_t fallback) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_number_integer()) {
    return it->get<int64_t>();
  }
  return fallback;
}

std::optional<double> maybeDouble(const json& obj, const char* key) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_number()) {
    return it->get<double>();
  }
  return std::nullopt;
}

bool optBool(const json& obj, const char* key, bool fallback = false) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_boolean()) {
    return it->get<bool>();
  }
  return fallback;
}

std::string dumpFieldOrEmpty(const json& obj, const char* key) {
  if (const auto it = obj.find(key); it != obj.end() && !it->is_null()) {
    return it->dump();
  }
  return {};
}

std::vector<std::string> stringList(const json& obj, const char* key) {
  std::vector<std::string> out;
  if (const auto it = obj.find(key); it != obj.end() && it->is_array()) {
    out.reserve(it->size());
    for (const auto& item : *it) {
      if (item.is_string()) {
        out.push_back(item.get<std::string>());
      }
    }
  }
  return out;
}

json parseJsonField(std::string_view raw) {
  if (raw.empty()) {
    return json::object();
  }
  return json::parse(raw.begin(), raw.end(), nullptr, false);
}

void attachProject(json& obj, const std::optional<std::string>& projectId) {
  if (projectId && !projectId->empty()) {
    obj["projectId"] = *projectId;
  }
}

void attachCursor(json& obj, std::optional<std::string_view> cursor) {
  if (cursor && !cursor->empty()) {
    obj["cursor"] = std::string(*cursor);
  }
}

// ── Row parsers ─────────────────────────────────────────────────────────────

AssetRow parseAsset(const json& j) {
  return AssetRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .contentType = optString(j, "content_type"),
      .parentId = optString(j, "parent_id"),
      .workflowId = maybeString(j, "workflow_id"),
      .jobId = maybeString(j, "job_id"),
      .projectId = maybeString(j, "project_id"),
      .size = maybeInt64(j, "size"),
      .duration = maybeDouble(j, "duration"),
      .metadataJson = dumpFieldOrEmpty(j, "metadata"),
      .createdAt = optString(j, "created_at"),
      .updatedAt = optString(j, "updated_at"),
      .rawJson = j.dump(),
  };
}

StoryboardRow parseStoryboard(const json& j) {
  return StoryboardRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .projectId = optString(j, "projectId"),
      .documentJson = dumpFieldOrEmpty(j, "document"),
      .timelineId = maybeString(j, "timelineId"),
      .createdAt = optString(j, "createdAt"),
      .updatedAt = optString(j, "updatedAt"),
      .rawJson = j.dump(),
  };
}

ScriptRow parseScript(const json& j) {
  return ScriptRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .projectId = optString(j, "projectId"),
      .documentJson = dumpFieldOrEmpty(j, "document"),
      .timelineId = maybeString(j, "timelineId"),
      .storyboardId = maybeString(j, "storyboardId"),
      .createdAt = optString(j, "createdAt"),
      .updatedAt = optString(j, "updatedAt"),
      .rawJson = j.dump(),
  };
}

TimelineSequenceRow parseTimelineSequence(const json& j) {
  return TimelineSequenceRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .projectId = optString(j, "projectId"),
      .fps = optInt(j, "fps", 30),
      .width = optInt(j, "width", 1920),
      .height = optInt(j, "height", 1080),
      .durationMs = optInt64(j, "durationMs", 0),
      .documentJson = dumpFieldOrEmpty(j, "document"),
      .createdAt = optString(j, "createdAt"),
      .updatedAt = optString(j, "updatedAt"),
      .rawJson = j.dump(),
  };
}

ImageDocumentRow parseImageDocument(const json& j) {
  return ImageDocumentRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .projectId = optString(j, "projectId"),
      .width = optInt(j, "width", 1024),
      .height = optInt(j, "height", 1024),
      .backgroundColor = optString(j, "backgroundColor"),
      .documentJson = dumpFieldOrEmpty(j, "document"),
      .thumbnailAssetId = maybeString(j, "thumbnailAssetId"),
      .createdAt = optString(j, "createdAt"),
      .updatedAt = optString(j, "updatedAt"),
      .rawJson = j.dump(),
  };
}

EntityRow parseEntity(const json& j) {
  return EntityRow{
      .id = optString(j, "id"),
      .kind = optString(j, "kind"),
      .name = optString(j, "name"),
      .descriptor = optString(j, "descriptor"),
      .description = maybeString(j, "description"),
      .voiceId = maybeString(j, "voice_id"),
      .tags = stringList(j, "tags"),
      .projectId = maybeString(j, "project_id"),
      .rawJson = j.dump(),
  };
}

WorkflowRow parseWorkflow(const json& j) {
  return WorkflowRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .description = optString(j, "description"),
      .projectId = maybeString(j, "project_id"),
      .graphJson = dumpFieldOrEmpty(j, "graph"),
      .createdAt = optString(j, "created_at"),
      .updatedAt = optString(j, "updated_at"),
      .rawJson = j.dump(),
  };
}

JobRow parseJob(const json& j) {
  return JobRow{
      .id = optString(j, "id"),
      .workflowId = optString(j, "workflow_id"),
      .status = optString(j, "status"),
      .error = maybeString(j, "error"),
      .startedAt = optString(j, "started_at"),
      .finishedAt = maybeString(j, "finished_at"),
      .rawJson = j.dump(),
  };
}

ThreadRow parseThread(const json& j) {
  return ThreadRow{
      .id = optString(j, "id"),
      .title = maybeString(j, "title"),
      .createdAt = optString(j, "created_at"),
      .updatedAt = optString(j, "updated_at"),
      .rawJson = j.dump(),
  };
}

MessageRow parseMessage(const json& j) {
  return MessageRow{
      .id = optString(j, "id"),
      .threadId = optString(j, "thread_id"),
      .role = optString(j, "role"),
      .contentJson = dumpFieldOrEmpty(j, "content"),
      .createdAt = optString(j, "created_at"),
      .rawJson = j.dump(),
  };
}

ProjectRow parseProject(const json& j) {
  std::string createdAt = optString(j, "created_at");
  if (createdAt.empty()) {
    createdAt = optString(j, "createdAt");
  }
  std::string updatedAt = optString(j, "updated_at");
  if (updatedAt.empty()) {
    updatedAt = optString(j, "updatedAt");
  }
  bool archived = optBool(j, "archived", false);
  if (!archived) {
    archived = !optString(j, "archivedAt").empty();
  }
  return ProjectRow{
      .id = optString(j, "id"),
      .name = optString(j, "name"),
      .description = optString(j, "description"),
      .archived = archived,
      .createdAt = std::move(createdAt),
      .updatedAt = std::move(updatedAt),
      .rawJson = j.dump(),
  };
}

SettingRow parseSetting(const json& j) {
  return SettingRow{
      .key = optString(j, "key"),
      .value = optString(j, "value"),
  };
}

template <typename Row, typename ParseFn>
Result<Row> decodeRowImpl(std::string_view rawJson, std::string_view backend, ParseFn&& parse) {
  const json j = json::parse(rawJson.begin(), rawJson.end(), nullptr, false);
  if (j.is_discarded() || !j.is_object()) {
    return Result<Row>::failure(
        Error{ErrorCode::Invalid, "Host returned malformed JSON object", std::string(backend)});
  }
  return Result<Row>::success(parse(j));
}

template <typename Row, typename ParseFn>
Result<std::optional<Row>> decodeOptionalImpl(std::string_view rawJson, std::string_view backend,
                                              ParseFn&& parse) {
  const json j = json::parse(rawJson.begin(), rawJson.end(), nullptr, false);
  if (j.is_discarded()) {
    return Result<std::optional<Row>>::failure(
        Error{ErrorCode::Invalid, "Host returned malformed JSON", std::string(backend)});
  }
  if (j.is_null()) {
    return Result<std::optional<Row>>::success(std::nullopt);
  }
  if (!j.is_object()) {
    return Result<std::optional<Row>>::failure(
        Error{ErrorCode::Invalid, "Host returned non-object row", std::string(backend)});
  }
  return Result<std::optional<Row>>::success(parse(j));
}

template <typename Row, typename ParseFn>
Result<Page<Row>> decodePageImpl(std::string_view rawJson, std::string_view backend,
                                 ParseFn&& parse) {
  const json j = json::parse(rawJson.begin(), rawJson.end(), nullptr, false);
  if (j.is_discarded() || !j.is_object() || !j.contains("rows") || !j["rows"].is_array()) {
    return Result<Page<Row>>::failure(
        Error{ErrorCode::Invalid, "Host returned malformed page JSON", std::string(backend)});
  }
  Page<Row> page;
  page.rows.reserve(j["rows"].size());
  for (const auto& item : j["rows"]) {
    if (item.is_object()) {
      page.rows.push_back(parse(item));
    }
  }
  page.next = maybeString(j, "next");
  return Result<Page<Row>>::success(std::move(page));
}

// ── Transports ──────────────────────────────────────────────────────────────

class GraphRunnerTransport final : public Transport {
public:
  explicit GraphRunnerTransport(gr::GraphRunner& runner) : m_runner(runner) {}

  std::string backendName() const override { return "native"; }

  RawCallResponse callSync(std::string_view service, std::string_view requestJson,
                           std::chrono::milliseconds timeout) override {
    return fromServiceResult(m_runner.call(std::string(service), std::string(requestJson),
                                           static_cast<int>(timeout.count())),
                             "native");
  }

  CancelToken callAsync(std::string_view service, std::string_view requestJson,
                        std::function<void(RawCallResponse)> callback) override {
    const uint64_t id = m_runner.callAsync(
        std::string(service), std::string(requestJson),
        [cb = std::move(callback)](gr::ServiceCallResult res) {
          if (cb) {
            cb(fromServiceResult(res, "native"));
          }
        });
    return CancelToken{id};
  }

  bool cancel(CancelToken token) override { return m_runner.cancelCall(token.id); }

private:
  gr::GraphRunner& m_runner;
};

class QtHostClientTransport final : public Transport {
public:
  explicit QtHostClientTransport(HostClient* client) : m_client(client) {}

  std::string backendName() const override {
    return m_client ? m_client->backend().toStdString() : std::string("none");
  }

  RawCallResponse callSync(std::string_view service, std::string_view requestJson,
                           std::chrono::milliseconds timeout) override {
    if (!m_client) {
      return RawCallResponse{
          .ok = false,
          .valueJson = {},
          .error = Error{ErrorCode::Transport, "HostClient was destroyed", "none"},
      };
    }
    return m_client->callSync(service, requestJson, timeout);
  }

  CancelToken callAsync(std::string_view service, std::string_view requestJson,
                        std::function<void(RawCallResponse)> callback) override {
    if (!m_client) {
      if (callback) {
        callback(RawCallResponse{
            .ok = false,
            .valueJson = {},
            .error = Error{ErrorCode::Transport, "HostClient was destroyed", "none"},
        });
      }
      return CancelToken{0};
    }
    std::string backend = m_client->backend().toStdString();
    const uint64_t token = m_client->callAsync(
        QString::fromUtf8(service.data(), static_cast<qsizetype>(service.size())),
        QString::fromUtf8(requestJson.data(), static_cast<qsizetype>(requestJson.size())),
        [cb = std::move(callback), backend = std::move(backend)](gr::ServiceCallResult res) {
          if (cb) {
            cb(fromServiceResult(res, backend));
          }
        });
    return CancelToken{token};
  }

  bool cancel(CancelToken token) override {
    return m_client && m_client->cancelCall(token.id);
  }

private:
  QPointer<HostClient> m_client;
};

}  // namespace

// ── Wire helpers ────────────────────────────────────────────────────────────

namespace detail {

std::string encodeIdRequest(std::string_view id, const std::optional<std::string>& projectId) {
  json req = json::object();
  req["id"] = std::string(id);
  attachProject(req, projectId);
  return req.dump();
}

Result<bool> decodeBoolResponse(const RawCallResponse& raw, std::string_view backend) {
  if (!raw.ok) {
    return Result<bool>::failure(raw.error);
  }
  const json j = json::parse(raw.valueJson.begin(), raw.valueJson.end(), nullptr, false);
  if (j.is_discarded()) {
    return Result<bool>::failure(
        Error{ErrorCode::Invalid, "Host returned malformed delete result", std::string(backend)});
  }
  if (j.is_null()) {
    return Result<bool>::success(true);
  }
  if (j.is_boolean()) {
    return Result<bool>::success(j.get<bool>());
  }
  return Result<bool>::failure(
      Error{ErrorCode::Invalid, "Host returned unexpected delete result", std::string(backend)});
}

}  // namespace detail

// ── RowCodec specializations ────────────────────────────────────────────────

namespace {

template <typename Row>
Row parseRow(const json& j);

template <>
AssetRow parseRow<AssetRow>(const json& j) {
  return parseAsset(j);
}
template <>
StoryboardRow parseRow<StoryboardRow>(const json& j) {
  return parseStoryboard(j);
}
template <>
ScriptRow parseRow<ScriptRow>(const json& j) {
  return parseScript(j);
}
template <>
TimelineSequenceRow parseRow<TimelineSequenceRow>(const json& j) {
  return parseTimelineSequence(j);
}
template <>
ImageDocumentRow parseRow<ImageDocumentRow>(const json& j) {
  return parseImageDocument(j);
}
template <>
EntityRow parseRow<EntityRow>(const json& j) {
  return parseEntity(j);
}
template <>
WorkflowRow parseRow<WorkflowRow>(const json& j) {
  return parseWorkflow(j);
}
template <>
JobRow parseRow<JobRow>(const json& j) {
  return parseJob(j);
}
template <>
ThreadRow parseRow<ThreadRow>(const json& j) {
  return parseThread(j);
}
template <>
MessageRow parseRow<MessageRow>(const json& j) {
  return parseMessage(j);
}
template <>
ProjectRow parseRow<ProjectRow>(const json& j) {
  return parseProject(j);
}
template <>
SettingRow parseRow<SettingRow>(const json& j) {
  return parseSetting(j);
}

}  // namespace

template <typename Row>
Result<Row> RowCodec<Row>::decode(std::string_view raw, std::string_view backend) {
  return decodeRowImpl<Row>(raw, backend, parseRow<Row>);
}

template <typename Row>
Result<std::optional<Row>> RowCodec<Row>::decodeOptional(std::string_view raw,
                                                         std::string_view backend) {
  return decodeOptionalImpl<Row>(raw, backend, parseRow<Row>);
}

template <typename Row>
Result<Page<Row>> RowCodec<Row>::decodePage(std::string_view raw, std::string_view backend) {
  return decodePageImpl<Row>(raw, backend, parseRow<Row>);
}

template struct RowCodec<AssetRow>;
template struct RowCodec<StoryboardRow>;
template struct RowCodec<ScriptRow>;
template struct RowCodec<TimelineSequenceRow>;
template struct RowCodec<ImageDocumentRow>;
template struct RowCodec<EntityRow>;
template struct RowCodec<WorkflowRow>;
template struct RowCodec<JobRow>;
template struct RowCodec<ThreadRow>;
template struct RowCodec<MessageRow>;
template struct RowCodec<ProjectRow>;
template struct RowCodec<SettingRow>;

// ── QueryCodec specializations ──────────────────────────────────────────────

template <>
std::string QueryCodec<AssetQuery>::encode(const AssetQuery& q,
                                           std::optional<std::string_view> cursor,
                                           const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.parentId) req["parent_id"] = *q.parentId;
  if (q.contentType) req["content_type"] = *q.contentType;
  if (q.workflowId) req["workflow_id"] = *q.workflowId;
  if (q.jobId) req["job_id"] = *q.jobId;
  if (q.pageSize) req["page_size"] = *q.pageSize;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<StoryboardQuery>::encode(const StoryboardQuery& q,
                                                std::optional<std::string_view> cursor,
                                                const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.limit) req["limit"] = *q.limit;
  if (q.recastOf) {
    req["recastOf"] =
        json{{"templateId", q.recastOf->templateId}, {"recastKey", q.recastOf->recastKey}};
  }
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<ScriptQuery>::encode(const ScriptQuery& q,
                                            std::optional<std::string_view> cursor,
                                            const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<TimelineSequenceQuery>::encode(
    const TimelineSequenceQuery& q, std::optional<std::string_view> cursor,
    const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<ImageDocumentQuery>::encode(const ImageDocumentQuery& q,
                                                   std::optional<std::string_view> cursor,
                                                   const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<EntityQuery>::encode(const EntityQuery& q,
                                            std::optional<std::string_view> cursor,
                                            const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.kind) req["kind"] = *q.kind;
  if (q.name) req["name"] = *q.name;
  if (q.tag) req["tag"] = *q.tag;
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<WorkflowQuery>::encode(const WorkflowQuery& q,
                                              std::optional<std::string_view> cursor,
                                              const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<JobQuery>::encode(const JobQuery& q, std::optional<std::string_view> cursor,
                                         const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.workflowId) req["workflow_id"] = *q.workflowId;
  if (q.status) req["status"] = *q.status;
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<ThreadQuery>::encode(const ThreadQuery& q,
                                            std::optional<std::string_view> cursor,
                                            const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<MessageQuery>::encode(const MessageQuery& q,
                                             std::optional<std::string_view> cursor,
                                             const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.threadId) req["thread_id"] = *q.threadId;
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<ProjectQuery>::encode(const ProjectQuery& q,
                                             std::optional<std::string_view> cursor,
                                             const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.includeArchived) req["includeArchived"] = *q.includeArchived;
  if (q.limit) req["limit"] = *q.limit;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string QueryCodec<SettingQuery>::encode(const SettingQuery& q,
                                             std::optional<std::string_view> cursor,
                                             const std::optional<std::string>& projectId) {
  json req = json::object();
  if (q.keys) req["keys"] = *q.keys;
  attachCursor(req, cursor);
  attachProject(req, projectId);
  return req.dump();
}

// ── RequestCodec (create) specializations ───────────────────────────────────

template <>
std::string RequestCodec<StoryboardCreate>::encode(const StoryboardCreate& in,
                                                   const std::optional<std::string>& projectId) {
  json req = {{"name", in.name}};
  if (in.id) req["id"] = *in.id;
  if (in.documentJson) req["document"] = parseJsonField(*in.documentJson);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<ScriptCreate>::encode(const ScriptCreate& in,
                                               const std::optional<std::string>& projectId) {
  json req = json::object();
  if (in.name) req["name"] = *in.name;
  if (in.id) req["id"] = *in.id;
  if (in.documentJson) req["document"] = parseJsonField(*in.documentJson);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<TimelineSequenceCreate>::encode(
    const TimelineSequenceCreate& in, const std::optional<std::string>& projectId) {
  json req = json::object();
  if (in.name) req["name"] = *in.name;
  if (in.id) req["id"] = *in.id;
  if (in.fps) req["fps"] = *in.fps;
  if (in.width) req["width"] = *in.width;
  if (in.height) req["height"] = *in.height;
  if (in.documentJson) req["document"] = parseJsonField(*in.documentJson);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<ImageDocumentCreate>::encode(const ImageDocumentCreate& in,
                                                      const std::optional<std::string>& projectId) {
  json req = {{"name", in.name}};
  if (in.id) req["id"] = *in.id;
  if (in.width) req["width"] = *in.width;
  if (in.height) req["height"] = *in.height;
  if (in.backgroundColor) req["backgroundColor"] = *in.backgroundColor;
  if (in.documentJson) req["document"] = parseJsonField(*in.documentJson);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<EntityCreate>::encode(const EntityCreate& in,
                                               const std::optional<std::string>& projectId) {
  json req = {
      {"kind", in.kind},
      {"name", in.name},
      {"descriptor", in.descriptor},
      {"imageAssetId", in.imageAssetId},
  };
  if (in.description) req["description"] = *in.description;
  if (in.voiceId) req["voiceId"] = *in.voiceId;
  if (in.tags) req["tags"] = *in.tags;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<WorkflowCreate>::encode(const WorkflowCreate& in,
                                                 const std::optional<std::string>& projectId) {
  json req = {{"name", in.name}};
  if (in.description) req["description"] = *in.description;
  if (in.graphJson) req["graph"] = parseJsonField(*in.graphJson);
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<ThreadCreate>::encode(const ThreadCreate& in,
                                               const std::optional<std::string>& projectId) {
  json req = json::object();
  if (in.title) req["title"] = *in.title;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<MessageCreate>::encode(const MessageCreate& in,
                                                const std::optional<std::string>& projectId) {
  json req = {
      {"thread_id", in.threadId},
      {"role", in.role},
      {"content", parseJsonField(in.contentJson)},
  };
  if (in.workflowId) req["workflow_id"] = *in.workflowId;
  if (in.name) req["name"] = *in.name;
  if (in.toolCallId) req["tool_call_id"] = *in.toolCallId;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string RequestCodec<ProjectCreate>::encode(const ProjectCreate& in,
                                                const std::optional<std::string>& projectId) {
  json req = {{"name", in.name}};
  if (in.description) req["description"] = *in.description;
  attachProject(req, projectId);
  return req.dump();
}

// ── PatchCodec (update) specializations ─────────────────────────────────────

template <>
std::string PatchCodec<StoryboardPatch>::encode(std::string_view id, const StoryboardPatch& p,
                                                const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.name) req["name"] = *p.name;
  if (p.documentJson) req["document"] = parseJsonField(*p.documentJson);
  if (p.timelineId) req["timelineId"] = *p.timelineId;
  if (p.baseUpdatedAt) req["baseUpdatedAt"] = *p.baseUpdatedAt;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<ScriptPatch>::encode(std::string_view id, const ScriptPatch& p,
                                            const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.name) req["name"] = *p.name;
  if (p.documentJson) req["document"] = parseJsonField(*p.documentJson);
  if (p.timelineId) req["timelineId"] = *p.timelineId;
  if (p.storyboardId) req["storyboardId"] = *p.storyboardId;
  if (p.baseUpdatedAt) req["baseUpdatedAt"] = *p.baseUpdatedAt;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<TimelineSequencePatch>::encode(
    std::string_view id, const TimelineSequencePatch& p,
    const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.name) req["name"] = *p.name;
  if (p.fps) req["fps"] = *p.fps;
  if (p.width) req["width"] = *p.width;
  if (p.height) req["height"] = *p.height;
  if (p.durationMs) req["durationMs"] = *p.durationMs;
  if (p.documentJson) req["document"] = parseJsonField(*p.documentJson);
  if (p.baseUpdatedAt) req["baseUpdatedAt"] = *p.baseUpdatedAt;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<ImageDocumentPatch>::encode(std::string_view id, const ImageDocumentPatch& p,
                                                   const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.name) req["name"] = *p.name;
  if (p.width) req["width"] = *p.width;
  if (p.height) req["height"] = *p.height;
  if (p.backgroundColor) req["backgroundColor"] = *p.backgroundColor;
  if (p.documentJson) req["document"] = parseJsonField(*p.documentJson);
  if (p.thumbnailAssetId) req["thumbnailAssetId"] = *p.thumbnailAssetId;
  if (p.baseUpdatedAt) req["baseUpdatedAt"] = *p.baseUpdatedAt;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<EntityPatch>::encode(std::string_view id, const EntityPatch& p,
                                            const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.kind) req["kind"] = *p.kind;
  if (p.name) req["name"] = *p.name;
  if (p.descriptor) req["descriptor"] = *p.descriptor;
  if (p.description) req["description"] = *p.description;
  if (p.voiceId) req["voiceId"] = *p.voiceId;
  if (p.tags) req["tags"] = *p.tags;
  if (p.imageAssetId) req["imageAssetId"] = *p.imageAssetId;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<WorkflowPatch>::encode(std::string_view id, const WorkflowPatch& p,
                                              const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.name) req["name"] = *p.name;
  if (p.description) req["description"] = *p.description;
  if (p.graphJson) req["graph"] = parseJsonField(*p.graphJson);
  if (p.baseUpdatedAt) req["baseUpdatedAt"] = *p.baseUpdatedAt;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<ThreadPatch>::encode(std::string_view id, const ThreadPatch& p,
                                            const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.title) req["title"] = *p.title;
  attachProject(req, projectId);
  return req.dump();
}

template <>
std::string PatchCodec<ProjectPatch>::encode(std::string_view id, const ProjectPatch& p,
                                             const std::optional<std::string>& projectId) {
  json req = {{"id", std::string(id)}};
  if (p.name) req["name"] = *p.name;
  if (p.description) req["description"] = *p.description;
  if (p.archived) req["archived"] = *p.archived;
  attachProject(req, projectId);
  return req.dump();
}

// ── Host ────────────────────────────────────────────────────────────────────

Host::Host(std::shared_ptr<Transport> transport, std::optional<std::string> projectId,
           std::chrono::milliseconds syncTimeout)
    : m_transport(std::move(transport)),
      m_projectId(std::move(projectId)),
      m_syncTimeout(syncTimeout) {}

Host Host::fromRunner(gr::GraphRunner& runner, std::optional<std::string> projectId,
                      std::chrono::milliseconds syncTimeout) {
  return Host(std::make_shared<GraphRunnerTransport>(runner), std::move(projectId), syncTimeout);
}

Host Host::fromServer(std::string baseUrl, std::string authToken,
                      std::optional<std::string> projectId,
                      std::chrono::milliseconds syncTimeout) {
  return Host(std::make_shared<RemoteHostTransport>(std::move(baseUrl), std::move(authToken)),
              std::move(projectId), syncTimeout);
}

Host Host::withProject(std::string projectId) const {
  return Host(m_transport, std::move(projectId), m_syncTimeout);
}

Host Host::withTimeout(std::chrono::milliseconds syncTimeout) const {
  return Host(m_transport, m_projectId, syncTimeout);
}

Db Host::db() const {
  return Db(m_transport, m_projectId, m_syncTimeout);
}

std::string Host::backend() const {
  return m_transport ? m_transport->backendName() : std::string{};
}

bool Host::cancel(CancelToken token) const {
  return m_transport && m_transport->cancel(token);
}

}  // namespace nodetool::host

// ── HostClient::host() bridge ───────────────────────────────────────────────

nodetool::host::Host HostClient::host(std::optional<std::string> projectId) {
  return nodetool::host::Host(std::make_shared<nodetool::host::QtHostClientTransport>(this),
                              std::move(projectId));
}
