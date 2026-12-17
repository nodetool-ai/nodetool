#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>

#include <array>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::documents {

// Immutable values, safe to hand to another thread.
enum class DocumentKind : std::uint8_t { Workflow, Script, Storyboard, ImageDocument, Timeline, NativeGame, JsScript, Application };

// Every kind, in declaration order. A new kind is added here and to each switch over the enum.
inline constexpr std::array<DocumentKind, 8> kDocumentKinds = {
    DocumentKind::Workflow,   DocumentKind::Script,   DocumentKind::Storyboard, DocumentKind::ImageDocument,
    DocumentKind::Timeline,   DocumentKind::NativeGame, DocumentKind::JsScript, DocumentKind::Application,
};

// For NativeGame, updatedAt is the integer document revision as a decimal string
// ("0", "1", ...) and schemaVersion is 0. Every backend uses this mapping.
struct Revision {
    std::string updatedAt;
    int schemaVersion = 0;
};

enum class ChangeEvent : std::uint8_t { Created, Updated, Deleted, Resync };

struct DocumentEvent {
    DocumentKind kind = DocumentKind::Timeline;
    std::string id;              // empty for a kind-wide Resync
    ChangeEvent event = ChangeEvent::Updated;
    Revision revision;           // empty for Deleted
    std::string writerInstance;  // equal to own instanceId(): an echo. Empty: never an echo
    Bytes ops;                   // document ops as JSON, or empty
};

using Change = DocumentEvent;

struct DocumentEnvelope {
    DocumentKind kind = DocumentKind::Timeline;
    std::string id;
    Revision revision;
    Bytes body;  // the kind's response JSON, UTF-8
    // NativeGame on the server backend: the workspace that holds the game's
    // assets, which nativeGames.get answers beside the document. Empty elsewhere.
    std::string workspaceId;
};

using Document = DocumentEnvelope;

// How a workflow save is recorded. Other kinds ignore it. An empty saveType is
// a manual save (workflows.update). "autosave" and "checkpoint" go to
// workflows.autosave on the server and make a version row of that type.
struct SaveOptions {
    std::string saveType;
    bool force = false;            // skip the server's autosave rate limit
    std::string description;       // the version row's description
    int maxAutosaves = 10;         // autosave versions to keep, for the local backend
};

struct SaveRequest {
    DocumentKind kind = DocumentKind::Timeline;
    std::string id;
    std::string mutationId;       // 32 lowercase hex characters, stable across retries of this payload
    Revision base;
    Bytes body;                   // the kind's save input, a JSON object
    std::string editingInstance;  // optional override, defaults to Documents::instanceId()
    SaveOptions options;
};

using DocumentSave = SaveRequest;

struct SaveResult {
    Revision revision;
    std::string projectId;  // the row's project now, for a re-filed document
    bool replayed = false;  // true when returned from document_mutations
};

// A call on the version history of a workflow. Input and reply are the JSON of
// workflows.versions.* on the server: List {id, limit?} answers {versions},
// Get {id, version_id} or {id, version} answers one version, Create {id, name?,
// description?} answers the new version, Restore {id, version,
// editing_instance?} answers the workflow row, Delete {id, version_id} answers
// {ok}.
enum class VersionCall : std::uint8_t { List, Get, Create, Restore, Delete };

// "list", "get", "create", "restore" or "delete".
constexpr std::string_view versionCallName(VersionCall call) noexcept {
    switch (call) {
    case VersionCall::List: return "list";
    case VersionCall::Get: return "get";
    case VersionCall::Create: return "create";
    case VersionCall::Restore: return "restore";
    case VersionCall::Delete: return "delete";
    }
    return "list";
}

// Immutable value describing document access grants for one session.
struct DocumentGrants {
    std::string ownerId;
    std::string projectId;
    std::vector<DocumentKind> readDocuments;
    std::vector<DocumentKind> writeDocuments;
};

// Wire names used by local modules and server tRPC routers.
std::string_view documentKindName(DocumentKind kind) noexcept;
std::string_view saveKindName(DocumentKind kind) noexcept;
std::string_view trpcRouterName(DocumentKind kind) noexcept;

// The kind with this documentKindName, or nullopt.
std::optional<DocumentKind> documentKindFromName(std::string_view name) noexcept;

// Native C++ strict validation backed by nodetool_protocol (Qt-free, QuickJS-free,
// stateless, thread-safe). validateSaveRequest checks the save input of a timeline,
// a JS script and a mini app. The other kinds have no native save schema yet.
//
// When a strict timeline document contains undeclared keys, returns:
//   Error{Errc::Invalid, message, commaJoinedPaths, false, unknownFields}
// matching the Zod/tRPC UNKNOWN_FIELDS error contract.
Result<void> validateTimelineSaveInput(std::string_view inputJson);
Result<void> validateTimelineSaveInput(std::span<const std::byte> inputJson);
Result<void> validateTimelineDocument(std::string_view documentJson);
Result<void> validateTimelineDocument(std::span<const std::byte> documentJson);
Result<void> validateSaveRequest(const SaveRequest& request);

// Single-pass C++ JSON asset reference scanner backed by nodetool::protocol::refsOf
// (mirrors packages/protocol/src/closure.ts refsOf without QuickJS).
// Returns deduplicated, lexicographically sorted 32-hex asset IDs. Stateless and thread-safe.
std::vector<std::string> refsOf(std::string_view json);
std::vector<std::string> refsOf(std::span<const std::byte> json);
std::vector<std::string> refsOf(const Bytes& bytes);
std::vector<std::string> refsOf(const DocumentEnvelope& envelope);

// Specialized by the app for its generated document type:
//   static constexpr DocumentKind kind = ...;
//   static Result<Doc> decode(std::span<const std::byte> json);
//   static Result<Bytes> encode(const Doc& doc);
template<class Doc> struct DocumentCodec;

template<class Doc> struct Loaded {
    Doc document;
    Revision revision;
};

namespace detail {

inline bool mutationIdValid(std::string_view id) noexcept {
    if (id.size() != 32) return false;
    for (const char c : id) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

// Delivers `op` to `out`, mapped by `map` on the completing thread. A stop of `out`
// cancels `op`. The link lives until the callback ran or the operation was dropped.
template<class A, class B, class F> void link(Op<A> op, Completion<B> out, F map) {
    // The callback and the stop registration both reach the holder.
    using Callback = std::stop_callback<std::function<void()>>;
    auto holder = std::make_shared<std::unique_ptr<Callback>>();
    auto inner = std::move(op).forward([out, holder, map = std::move(map)](Result<A> value) mutable {
        map(std::move(value), out);
    });
    *holder = std::make_unique<Callback>(out.stopToken(), std::function<void()>([inner] {
        if (auto state = inner.lock()) state->cancel(false);
    }));
}

// The integer revision of the candidate in a native game save body
// ({"document": {"revision": N, ...}}), or nullopt when it has none. Pure function.
std::optional<std::int64_t> nativeGameRevisionOf(std::span<const std::byte> saveBody);

// The serialized candidate in a native game save body, the form a load answers,
// or nullopt when the body has no document object. Pure function.
std::optional<std::string> nativeGameDocumentOf(std::span<const std::byte> saveBody);

// Splits a nativeGames.get reply into the document and its workspaceId. The
// document is the reply without the workspaceId field. A reply that is not a
// JSON object comes back unchanged with no workspace. Pure function.
struct NativeGameReply {
    std::string document;
    std::string workspaceId;
};
NativeGameReply splitNativeGameReply(std::string_view reply);

} // namespace detail

// Thread-safe. Operations run on the backend's lanes, never on the calling thread.
// A save cancelled by its caller can still commit: Cancelled, Timeout and Offline
// mean the outcome is unknown.
class Documents {
public:
    virtual ~Documents() = default;
    virtual Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p = Priority::Interactive) = 0;
    virtual Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) = 0;
    // Conflict: Error.subject holds the current updatedAt. NotFound: the row is gone.
    // Invalid: an empty or malformed mutationId, or an empty base.updatedAt.
    virtual Op<SaveResult> save(SaveRequest request) = 0;
    virtual Op<void> remove(DocumentKind kind, std::string id) = 0;
    // The version history of a workflow. A backend without one fails with Unsupported.
    // List and Get need a Workflow read grant, the others a Workflow write grant.
    virtual Op<Bytes> workflowVersions(VersionCall call, Bytes input) {
        (void)call;
        (void)input;
        Completion<Bytes> out;
        auto op = out.operation();
        out.complete(Error{Errc::Unsupported, "this backend has no workflow versions", {}});
        return op;
    }
    virtual Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                               std::function<void(const DocumentEvent&)> fn) = 0;

    virtual std::string_view backend() const noexcept = 0;
    virtual std::string_view instanceId() const noexcept = 0;
    virtual DocumentGrants grants() const = 0;
    virtual void setProject(std::string projectId) = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;

    // The codec runs on the work lane. Kind comes from DocumentCodec<Doc>::kind.
    template<class Doc> Op<Loaded<Doc>> loadAs(std::string id, Priority p = Priority::Interactive) {
        Completion<Loaded<Doc>> out;
        auto op = out.operation();
        detail::link(load(DocumentCodec<Doc>::kind, std::move(id), p), out,
            [lane = codecLane(), p](Result<DocumentEnvelope> envelope, Completion<Loaded<Doc>> done) {
                if (!envelope) { done.complete(envelope.error()); return; }
                auto queued = lane->post(p, [envelope = std::move(envelope).value(), done](std::stop_token stop) {
                    if (stop.stop_requested()) { done.complete(nodetool::detail::cancelled()); return; }
                    auto decoded = DocumentCodec<Doc>::decode(envelope.body.view());
                    if (!decoded) { done.complete(decoded.error()); return; }
                    done.complete(Loaded<Doc>{std::move(decoded).value(), envelope.revision});
                });
                if (!queued) done.complete(queued.error());
            });
        return op;
    }

    template<class Doc> Op<SaveResult> saveAs(std::string id, std::string mutationId, Revision base, Doc root) {
        Completion<SaveResult> out;
        auto op = out.operation();
        // std::function needs a copyable job, and Doc can be move-only.
        auto shared = std::make_shared<const Doc>(std::move(root));
        auto queued = codecLane()->post(Priority::Default,
            [send = saver(), out, shared, id = std::move(id), mutationId = std::move(mutationId),
             base = std::move(base)](std::stop_token stop) {
                if (stop.stop_requested() || out.stopToken().stop_requested()) {
                    out.complete(nodetool::detail::cancelled());
                    return;
                }
                auto body = DocumentCodec<Doc>::encode(*shared);
                if (!body) { out.complete(body.error()); return; }
                detail::link(send(SaveRequest{DocumentCodec<Doc>::kind, id, mutationId, base, std::move(body).value(), {}}),
                    out, [](Result<SaveResult> value, Completion<SaveResult> done) { done.complete(std::move(value)); });
            });
        if (!queued) out.complete(queued.error());
        return op;
    }

protected:
    // The work lane, retained by codec jobs that outlive this facade.
    virtual std::shared_ptr<Lane> codecLane() const = 0;
    // A save entry point that holds backend state, never this facade.
    virtual std::function<Op<SaveResult>(SaveRequest)> saver() const = 0;
};

} // namespace nodetool::documents
