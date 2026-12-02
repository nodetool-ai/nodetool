#pragma once

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace gr {
class GraphRunner;
}

namespace nodetool::host {

enum class ErrorCode {
  NotFound,
  Conflict,
  NotGranted,
  Invalid,
  Cancelled,
  Transport,
  Unknown
};

struct Error {
  ErrorCode code = ErrorCode::Unknown;
  std::string message;
  std::string backend;
};

template <typename T>
struct Result {
  std::optional<T> value;
  std::optional<Error> error;

  [[nodiscard]] bool ok() const noexcept { return value.has_value(); }
  [[nodiscard]] explicit operator bool() const noexcept { return value.has_value(); }

  [[nodiscard]] T& operator*() & {
    if (!value.has_value()) {
      throw std::bad_optional_access();
    }
    return *value;
  }
  [[nodiscard]] const T& operator*() const& {
    if (!value.has_value()) {
      throw std::bad_optional_access();
    }
    return *value;
  }
  [[nodiscard]] T&& operator*() && {
    if (!value.has_value()) {
      throw std::bad_optional_access();
    }
    return std::move(*value);
  }

  [[nodiscard]] T* operator->() {
    if (!value.has_value()) {
      throw std::bad_optional_access();
    }
    return &(*value);
  }
  [[nodiscard]] const T* operator->() const {
    if (!value.has_value()) {
      throw std::bad_optional_access();
    }
    return &(*value);
  }

  static Result success(T v) {
    Result r;
    r.value = std::move(v);
    return r;
  }

  static Result failure(Error e) {
    Result r;
    r.error = std::move(e);
    return r;
  }
};

template <typename Row>
struct Page {
  std::vector<Row> rows;
  std::optional<std::string> next;
};

struct CancelToken {
  uint64_t id = 0;
  [[nodiscard]] explicit operator bool() const noexcept { return id != 0; }
};

template <typename T>
using Callback = std::function<void(Result<T>)>;

// ── Domain types (12 HostDb collections) ────────────────────────────────────

struct AssetRow {
  std::string id;
  std::string name;
  std::string contentType;
  std::string parentId;
  std::optional<std::string> workflowId;
  std::optional<std::string> jobId;
  std::optional<std::string> projectId;
  std::optional<int64_t> size;
  std::optional<double> duration;
  std::string metadataJson;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct AssetQuery {
  std::optional<std::string> parentId;
  std::optional<std::string> contentType;
  std::optional<std::string> workflowId;
  std::optional<std::string> jobId;
  std::optional<int> pageSize;
};

struct StoryboardRow {
  std::string id;
  std::string name;
  std::string projectId;
  std::string documentJson;
  std::optional<std::string> timelineId;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct StoryboardCreate {
  std::string name;
  std::optional<std::string> id;
  std::optional<std::string> documentJson;
};

struct StoryboardPatch {
  std::optional<std::string> name;
  std::optional<std::string> documentJson;
  std::optional<std::string> timelineId;
  std::optional<std::string> baseUpdatedAt;
};

struct StoryboardRecastFilter {
  std::string templateId;
  std::string recastKey;
};

struct StoryboardQuery {
  std::optional<int> limit;
  std::optional<StoryboardRecastFilter> recastOf;
};

struct ScriptRow {
  std::string id;
  std::string name;
  std::string projectId;
  std::string documentJson;
  std::optional<std::string> timelineId;
  std::optional<std::string> storyboardId;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct ScriptCreate {
  std::optional<std::string> name;
  std::optional<std::string> id;
  std::optional<std::string> documentJson;
};

struct ScriptPatch {
  std::optional<std::string> name;
  std::optional<std::string> documentJson;
  std::optional<std::string> timelineId;
  std::optional<std::string> storyboardId;
  std::optional<std::string> baseUpdatedAt;
};

struct ScriptQuery {
  std::optional<int> limit;
};

struct TimelineSequenceRow {
  std::string id;
  std::string name;
  std::string projectId;
  int fps = 30;
  int width = 1920;
  int height = 1080;
  int64_t durationMs = 0;
  std::string documentJson;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct TimelineSequenceCreate {
  std::optional<std::string> name;
  std::optional<std::string> id;
  std::optional<int> fps;
  std::optional<int> width;
  std::optional<int> height;
  std::optional<std::string> documentJson;
};

struct TimelineSequencePatch {
  std::optional<std::string> name;
  std::optional<int> fps;
  std::optional<int> width;
  std::optional<int> height;
  std::optional<int64_t> durationMs;
  std::optional<std::string> documentJson;
  std::optional<std::string> baseUpdatedAt;
};

struct TimelineSequenceQuery {
  std::optional<int> limit;
};

struct ImageDocumentRow {
  std::string id;
  std::string name;
  std::string projectId;
  int width = 1024;
  int height = 1024;
  std::string backgroundColor;
  std::string documentJson;
  std::optional<std::string> thumbnailAssetId;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct ImageDocumentCreate {
  std::string name;
  std::optional<std::string> id;
  std::optional<int> width;
  std::optional<int> height;
  std::optional<std::string> backgroundColor;
  std::optional<std::string> documentJson;
};

struct ImageDocumentPatch {
  std::optional<std::string> name;
  std::optional<int> width;
  std::optional<int> height;
  std::optional<std::string> backgroundColor;
  std::optional<std::string> documentJson;
  std::optional<std::string> thumbnailAssetId;
  std::optional<std::string> baseUpdatedAt;
};

struct ImageDocumentQuery {
  std::optional<int> limit;
};

struct EntityRow {
  std::string id;
  std::string kind;
  std::string name;
  std::string descriptor;
  std::optional<std::string> description;
  std::optional<std::string> voiceId;
  std::vector<std::string> tags;
  std::optional<std::string> projectId;
  std::string rawJson;
};

struct EntityCreate {
  std::string kind;
  std::string name;
  std::string descriptor;
  std::string imageAssetId;
  std::optional<std::string> description;
  std::optional<std::string> voiceId;
  std::optional<std::vector<std::string>> tags;
};

struct EntityPatch {
  std::optional<std::string> kind;
  std::optional<std::string> name;
  std::optional<std::string> descriptor;
  std::optional<std::string> description;
  std::optional<std::string> voiceId;
  std::optional<std::vector<std::string>> tags;
  std::optional<std::string> imageAssetId;
};

struct EntityQuery {
  std::optional<std::string> kind;
  std::optional<std::string> name;
  std::optional<std::string> tag;
  std::optional<int> limit;
};

struct WorkflowRow {
  std::string id;
  std::string name;
  std::string description;
  std::optional<std::string> projectId;
  std::string graphJson;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct WorkflowCreate {
  std::string name;
  std::optional<std::string> description;
  std::optional<std::string> graphJson;
};

struct WorkflowPatch {
  std::optional<std::string> name;
  std::optional<std::string> description;
  std::optional<std::string> graphJson;
  std::optional<std::string> baseUpdatedAt;
};

struct WorkflowQuery {
  std::optional<int> limit;
};

struct JobRow {
  std::string id;
  std::string workflowId;
  std::string status;
  std::optional<std::string> error;
  std::string startedAt;
  std::optional<std::string> finishedAt;
  std::string rawJson;
};

struct JobQuery {
  std::optional<std::string> workflowId;
  std::optional<std::string> status;
  std::optional<int> limit;
};

struct ThreadRow {
  std::string id;
  std::optional<std::string> title;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct ThreadCreate {
  std::optional<std::string> title;
};

struct ThreadPatch {
  std::optional<std::string> title;
};

struct ThreadQuery {
  std::optional<int> limit;
};

struct MessageRow {
  std::string id;
  std::string threadId;
  std::string role;
  std::string contentJson;
  std::string createdAt;
  std::string rawJson;
};

struct MessageCreate {
  std::string threadId;
  std::string role;
  std::string contentJson;
  std::optional<std::string> workflowId;
  std::optional<std::string> name;
  std::optional<std::string> toolCallId;
};

struct MessageQuery {
  std::optional<std::string> threadId;
  std::optional<int> limit;
};

struct ProjectRow {
  std::string id;
  std::string name;
  std::string description;
  bool archived = false;
  std::string createdAt;
  std::string updatedAt;
  std::string rawJson;
};

struct ProjectCreate {
  std::string name;
  std::optional<std::string> description;
};

struct ProjectPatch {
  std::optional<std::string> name;
  std::optional<std::string> description;
  std::optional<bool> archived;
};

struct ProjectQuery {
  std::optional<bool> includeArchived;
  std::optional<int> limit;
};

struct SettingRow {
  std::string key;
  std::string value;
};

struct SettingQuery {
  std::optional<std::vector<std::string>> keys;
};

// ── Backend-agnostic transport ──────────────────────────────────────────────

struct RawCallResponse {
  bool ok = false;
  std::string valueJson;
  Error error;
};

class Transport {
public:
  virtual ~Transport() = default;
  virtual std::string backendName() const = 0;
  virtual RawCallResponse callSync(std::string_view service, std::string_view requestJson,
                                   std::chrono::milliseconds timeout) = 0;
  virtual CancelToken callAsync(std::string_view service, std::string_view requestJson,
                                std::function<void(RawCallResponse)> callback) = 0;
  virtual bool cancel(CancelToken token) = 0;
};

// ── Collection Codec Trait (specialized in HostApi.cpp) ─────────────────────

template <typename Row>
struct RowCodec {
  static Result<Row> decode(std::string_view json, std::string_view backend);
  static Result<std::optional<Row>> decodeOptional(std::string_view json,
                                                   std::string_view backend);
  static Result<Page<Row>> decodePage(std::string_view json, std::string_view backend);
};

template <typename Input>
struct RequestCodec {
  static std::string encode(const Input& input, const std::optional<std::string>& projectId);
};

template <typename Query>
struct QueryCodec {
  static std::string encode(const Query& query, std::optional<std::string_view> cursor,
                            const std::optional<std::string>& projectId);
};

template <typename Patch>
struct PatchCodec {
  static std::string encode(std::string_view id, const Patch& patch,
                            const std::optional<std::string>& projectId);
};

// Shared wire helpers (implemented in HostApi.cpp).
namespace detail {
std::string encodeIdRequest(std::string_view id, const std::optional<std::string>& projectId);
Result<bool> decodeBoolResponse(const RawCallResponse& raw, std::string_view backend);
}  // namespace detail

// ── Typed collection handles ────────────────────────────────────────────────

template <typename Row, typename Query>
class ReadOnlyCollection {
public:
  ReadOnlyCollection(std::shared_ptr<Transport> transport, std::string collectionName,
                     std::optional<std::string> projectId,
                     std::chrono::milliseconds syncTimeout)
      : m_transport(std::move(transport)),
        m_collection(std::move(collectionName)),
        m_projectId(std::move(projectId)),
        m_syncTimeout(syncTimeout) {}

  [[nodiscard]] Result<std::optional<Row>> get(std::string_view id) const {
    const std::string req = detail::encodeIdRequest(id, m_projectId);
    const RawCallResponse raw =
        m_transport->callSync(service("get"), req, m_syncTimeout);
    if (!raw.ok) {
      return Result<std::optional<Row>>::failure(raw.error);
    }
    return RowCodec<Row>::decodeOptional(raw.valueJson, m_transport->backendName());
  }

  CancelToken get(std::string_view id, Callback<std::optional<Row>> cb) const {
    const std::string req = detail::encodeIdRequest(id, m_projectId);
    std::string backend = m_transport->backendName();
    return m_transport->callAsync(
        service("get"), req,
        [cb = std::move(cb), backend = std::move(backend)](const RawCallResponse& raw) {
          if (!cb) return;
          if (!raw.ok) {
            cb(Result<std::optional<Row>>::failure(raw.error));
            return;
          }
          cb(RowCodec<Row>::decodeOptional(raw.valueJson, backend));
        });
  }

  [[nodiscard]] Result<Page<Row>> list(
      const Query& query = {}, std::optional<std::string_view> cursor = std::nullopt) const {
    const std::string req = QueryCodec<Query>::encode(query, cursor, m_projectId);
    const RawCallResponse raw =
        m_transport->callSync(service("list"), req, m_syncTimeout);
    if (!raw.ok) {
      return Result<Page<Row>>::failure(raw.error);
    }
    return RowCodec<Row>::decodePage(raw.valueJson, m_transport->backendName());
  }

  CancelToken list(const Query& query, std::optional<std::string_view> cursor,
                   Callback<Page<Row>> cb) const {
    const std::string req = QueryCodec<Query>::encode(query, cursor, m_projectId);
    std::string backend = m_transport->backendName();
    return m_transport->callAsync(
        service("list"), req,
        [cb = std::move(cb), backend = std::move(backend)](const RawCallResponse& raw) {
          if (!cb) return;
          if (!raw.ok) {
            cb(Result<Page<Row>>::failure(raw.error));
            return;
          }
          cb(RowCodec<Row>::decodePage(raw.valueJson, backend));
        });
  }

  CancelToken list(const Query& query, Callback<Page<Row>> cb) const {
    return list(query, std::nullopt, std::move(cb));
  }

protected:
  [[nodiscard]] std::string service(std::string_view op) const {
    return "host.db." + m_collection + "." + std::string(op);
  }

  std::shared_ptr<Transport> m_transport;
  std::string m_collection;
  std::optional<std::string> m_projectId;
  std::chrono::milliseconds m_syncTimeout;
};

template <typename Row, typename Create, typename Query>
class AppendOnlyCollection : public ReadOnlyCollection<Row, Query> {
public:
  using ReadOnlyCollection<Row, Query>::ReadOnlyCollection;

  [[nodiscard]] Result<Row> create(const Create& input) const {
    const std::string req = RequestCodec<Create>::encode(input, this->m_projectId);
    const RawCallResponse raw =
        this->m_transport->callSync(this->service("create"), req, this->m_syncTimeout);
    if (!raw.ok) {
      return Result<Row>::failure(raw.error);
    }
    return RowCodec<Row>::decode(raw.valueJson, this->m_transport->backendName());
  }

  CancelToken create(const Create& input, Callback<Row> cb) const {
    const std::string req = RequestCodec<Create>::encode(input, this->m_projectId);
    std::string backend = this->m_transport->backendName();
    return this->m_transport->callAsync(
        this->service("create"), req,
        [cb = std::move(cb), backend = std::move(backend)](const RawCallResponse& raw) {
          if (!cb) return;
          if (!raw.ok) {
            cb(Result<Row>::failure(raw.error));
            return;
          }
          cb(RowCodec<Row>::decode(raw.valueJson, backend));
        });
  }
};

template <typename Row, typename Create, typename Patch, typename Query>
class Collection : public AppendOnlyCollection<Row, Create, Query> {
public:
  using AppendOnlyCollection<Row, Create, Query>::AppendOnlyCollection;

  [[nodiscard]] Result<Row> update(std::string_view id, const Patch& patch) const {
    const std::string req = PatchCodec<Patch>::encode(id, patch, this->m_projectId);
    const RawCallResponse raw =
        this->m_transport->callSync(this->service("update"), req, this->m_syncTimeout);
    if (!raw.ok) {
      return Result<Row>::failure(raw.error);
    }
    return RowCodec<Row>::decode(raw.valueJson, this->m_transport->backendName());
  }

  CancelToken update(std::string_view id, const Patch& patch, Callback<Row> cb) const {
    const std::string req = PatchCodec<Patch>::encode(id, patch, this->m_projectId);
    std::string backend = this->m_transport->backendName();
    return this->m_transport->callAsync(
        this->service("update"), req,
        [cb = std::move(cb), backend = std::move(backend)](const RawCallResponse& raw) {
          if (!cb) return;
          if (!raw.ok) {
            cb(Result<Row>::failure(raw.error));
            return;
          }
          cb(RowCodec<Row>::decode(raw.valueJson, backend));
        });
  }

  [[nodiscard]] Result<bool> remove(std::string_view id) const {
    const std::string req = detail::encodeIdRequest(id, this->m_projectId);
    const RawCallResponse raw =
        this->m_transport->callSync(this->service("delete"), req, this->m_syncTimeout);
    return detail::decodeBoolResponse(raw, this->m_transport->backendName());
  }

  CancelToken remove(std::string_view id, Callback<bool> cb) const {
    const std::string req = detail::encodeIdRequest(id, this->m_projectId);
    std::string backend = this->m_transport->backendName();
    return this->m_transport->callAsync(
        this->service("delete"), req,
        [cb = std::move(cb), backend = std::move(backend)](const RawCallResponse& raw) {
          if (!cb) return;
          cb(detail::decodeBoolResponse(raw, backend));
        });
  }
};

// ── HostDb & Host ───────────────────────────────────────────────────────────

class Db {
public:
  Db(std::shared_ptr<Transport> transport, std::optional<std::string> projectId,
     std::chrono::milliseconds syncTimeout)
      : m_transport(std::move(transport)),
        m_projectId(std::move(projectId)),
        m_syncTimeout(syncTimeout) {}

  [[nodiscard]] ReadOnlyCollection<AssetRow, AssetQuery> assets() const {
    return {m_transport, "assets", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<StoryboardRow, StoryboardCreate, StoryboardPatch, StoryboardQuery>
  storyboards() const {
    return {m_transport, "storyboards", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<ScriptRow, ScriptCreate, ScriptPatch, ScriptQuery> scripts() const {
    return {m_transport, "scripts", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<TimelineSequenceRow, TimelineSequenceCreate, TimelineSequencePatch,
                           TimelineSequenceQuery>
  timelineSequences() const {
    return {m_transport, "timelineSequences", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<ImageDocumentRow, ImageDocumentCreate, ImageDocumentPatch,
                           ImageDocumentQuery>
  imageDocuments() const {
    return {m_transport, "imageDocuments", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<EntityRow, EntityCreate, EntityPatch, EntityQuery> entities() const {
    return {m_transport, "entities", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<WorkflowRow, WorkflowCreate, WorkflowPatch, WorkflowQuery>
  workflows() const {
    return {m_transport, "workflows", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] ReadOnlyCollection<JobRow, JobQuery> jobs() const {
    return {m_transport, "jobs", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<ThreadRow, ThreadCreate, ThreadPatch, ThreadQuery> threads() const {
    return {m_transport, "threads", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] AppendOnlyCollection<MessageRow, MessageCreate, MessageQuery> messages() const {
    return {m_transport, "messages", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] Collection<ProjectRow, ProjectCreate, ProjectPatch, ProjectQuery> projects() const {
    return {m_transport, "projects", m_projectId, m_syncTimeout};
  }
  [[nodiscard]] ReadOnlyCollection<SettingRow, SettingQuery> settings() const {
    return {m_transport, "settings", m_projectId, m_syncTimeout};
  }

private:
  std::shared_ptr<Transport> m_transport;
  std::optional<std::string> m_projectId;
  std::chrono::milliseconds m_syncTimeout;
};

class Host {
public:
  static constexpr std::chrono::milliseconds kDefaultSyncTimeout{30000};

  explicit Host(std::shared_ptr<Transport> transport,
                std::optional<std::string> projectId = std::nullopt,
                std::chrono::milliseconds syncTimeout = kDefaultSyncTimeout);

  // Pure C++ factory backed directly by a caller-owned gr::GraphRunner.
  // No Qt dependency; async callbacks run on the runner's completion thread.
  static Host fromRunner(gr::GraphRunner& runner,
                         std::optional<std::string> projectId = std::nullopt,
                         std::chrono::milliseconds syncTimeout = kDefaultSyncTimeout);

  // Remote/cloud NodeTool server factory backed by HTTP tRPC (/trpc/<proc>).
  // Header stays pure C++20 with no Qt types.
  static Host fromServer(std::string baseUrl,
                         std::string authToken = {},
                         std::optional<std::string> projectId = std::nullopt,
                         std::chrono::milliseconds syncTimeout = kDefaultSyncTimeout);

  [[nodiscard]] Host withProject(std::string projectId) const;
  [[nodiscard]] Host withTimeout(std::chrono::milliseconds syncTimeout) const;

  [[nodiscard]] Db db() const;
  [[nodiscard]] std::string backend() const;
  bool cancel(CancelToken token) const;

private:
  std::shared_ptr<Transport> m_transport;
  std::optional<std::string> m_projectId;
  std::chrono::milliseconds m_syncTimeout;
};

}  // namespace nodetool::host
