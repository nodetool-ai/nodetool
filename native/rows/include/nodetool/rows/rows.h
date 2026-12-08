#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::rows {

// Immutable values, safe to hand to another thread.
enum class Kind : std::uint8_t {
    Asset, Workflow, Job, Thread, Message, Script, Storyboard, ImageDocument,
    Timeline, Entity, Project, Setting,
};

enum class DocumentKind : std::uint8_t { Workflow, Script, Storyboard, ImageDocument, Timeline, JsScript, Application };

struct Revision {
    std::string updatedAt;
    int schemaVersion = 0;
};

enum class ChangeEvent : std::uint8_t { Created, Updated, Deleted, Resync };

struct RowEvent {
    Kind kind = Kind::Asset;
    std::string id;              // empty for a kind-wide Resync
    ChangeEvent event = ChangeEvent::Updated;
    Revision revision;           // empty for Deleted
    std::string writerInstance;  // equal to own instanceId(): an echo. Empty: never an echo
};

// Immutable list query parameters. If rawQueryJson is non-empty, it is forwarded
// verbatim as the kind's list query JSON object; otherwise structured fields are
// serialized into the query JSON object.
struct ListOptions {
    std::string projectId;
    std::string cursor;
    std::optional<std::uint32_t> limit;
    std::string rawQueryJson;
};

// Immutable page returned by Rows::listPage().
struct RowPage {
    Bytes body;              // full JSON response from the backend
    std::string nextCursor;  // empty when there is no next page
    bool hasMore = false;
};

// Immutable value describing row read grants for one session.
struct RowGrants {
    std::string ownerId;
    std::string projectId;
    std::vector<Kind> readRows;
    std::vector<DocumentKind> readDocuments;
};

// Wire names and query serialization helpers.
std::string_view kindProcedurePrefix(Kind kind) noexcept;
std::string_view trpcRouterName(Kind kind) noexcept;
std::string_view documentKindName(DocumentKind kind) noexcept;
std::string_view documentTrpcRouterName(DocumentKind kind) noexcept;
std::string_view listNextCursorKey(Kind kind) noexcept;
std::string serializeListOptions(const ListOptions& options);
std::string serializeListOptions(Kind kind, const ListOptions& options);

// Thread-safe. Read-only row queries. Operations run on the backend's lanes,
// never on the calling thread.
class Rows {
public:
    virtual ~Rows() = default;
    virtual Op<Bytes> get(Kind kind, std::string_view id, Priority priority = Priority::Default) = 0;
    virtual Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority = Priority::Default) = 0;
    // `query` is the kind's list input as a JSON object (empty means "{}").
    virtual Op<Bytes> list(Kind kind, std::string query, Priority priority = Priority::Default) = 0;
    virtual Op<RowPage> listPage(Kind kind, ListOptions options, Priority priority = Priority::Default) = 0;
    virtual Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority = Priority::Interactive) = 0;
    virtual Subscription watch(Kind kind, std::shared_ptr<Receiver> on,
                               std::function<void(const RowEvent&)> fn) = 0;

    virtual std::string_view backend() const noexcept = 0;
    virtual std::string_view instanceId() const noexcept = 0;
    virtual RowGrants grants() const = 0;
    virtual void setProject(std::string projectId) = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
};

} // namespace nodetool::rows
