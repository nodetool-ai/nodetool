#include "facade_util.h"
#include "nodetool/daemon/generic_ops.h"

#include <algorithm>
#include <mutex>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;
using namespace rows;

// The wire name of a row kind (daemon.md 5.1): the singular the change feed uses.
std::string_view wireKind(Kind kind) noexcept {
    switch (kind) {
    case Kind::Asset: return "asset";
    case Kind::Workflow: return "workflow";
    case Kind::Job: return "job";
    case Kind::Thread: return "thread";
    case Kind::Message: return "message";
    case Kind::Script: return "script";
    case Kind::Storyboard: return "storyboard";
    case Kind::ImageDocument: return "image_document";
    case Kind::Timeline: return "timeline";
    case Kind::Entity: return "entity";
    case Kind::Project: return "project";
    case Kind::Setting: return "setting";
    }
    return {};
}

Result<Bytes> payloadOf(Reply reply) { return std::move(reply.payload); }

// Thread-safe. m_mutex guards m_grants, the one mutable field (11.2).
class DaemonRows final : public Rows {
public:
    DaemonRows(std::shared_ptr<Client> client, RowGrants grants) : m_client(std::move(client)), m_grants(std::move(grants)) {}

    Op<Bytes> get(Kind kind, std::string_view id, Priority priority) override {
        if (!granted(kind)) return denied<Bytes>("readRows");
        return detail::mapReply<Bytes>(
            m_client->call("rows.get", {{"kind", wireKind(kind)}, {"id", std::string(id)}}, {}, {priority, {}}), payloadOf);
    }

    Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority) override {
        if (!granted(kind)) return denied<Bytes>("readRows");
        Json params = {{"kind", wireKind(kind)}, {"ids", std::vector<std::string>(ids.begin(), ids.end())}};
        return detail::mapReply<Bytes>(m_client->call("rows.getMany", std::move(params), {}, {priority, {}}), payloadOf);
    }

    Op<Bytes> list(Kind kind, std::string query, Priority priority) override {
        if (!granted(kind)) return denied<Bytes>("readRows");
        Json parsed = query.empty() ? Json::object() : Json::parse(query, nullptr, false);
        if (!parsed.is_object()) return detail::failedOp<Bytes>(Error{Errc::Invalid, "the list query is not a JSON object", "query"});
        Json params = {{"kind", wireKind(kind)}, {"query", std::move(parsed)}};
        return detail::mapReply<Bytes>(m_client->call("rows.list", std::move(params), {}, {priority, {}}), payloadOf);
    }

    Op<RowPage> listPage(Kind kind, ListOptions options, Priority priority) override {
        if (!granted(kind)) return denied<RowPage>("readRows");
        const std::string query = serializeListOptions(kind, options);
        Json parsed = query.empty() ? Json::object() : Json::parse(query, nullptr, false);
        if (!parsed.is_object()) return detail::failedOp<RowPage>(Error{Errc::Invalid, "the list query is not a JSON object", "query"});
        if (kind == Kind::Project && options.rawQueryJson.empty()) {
            if (!options.cursor.empty() && !parsed.contains("cursor")) parsed["cursor"] = options.cursor;
            if (options.limit && !parsed.contains("limit")) parsed["limit"] = *options.limit;
        }
        Json params = {{"kind", wireKind(kind)}, {"query", std::move(parsed)}};
        return detail::mapReply<RowPage>(m_client->call("rows.list", std::move(params), {}, {priority, {}}),
            [](Reply reply) -> Result<RowPage> {
                RowPage page;
                if (const auto next = reply.result.find("nextCursor"); next != reply.result.end() && next->is_string()) {
                    page.nextCursor = next->get<std::string>();
                }
                page.hasMore = reply.result.value("hasMore", !page.nextCursor.empty());
                page.body = std::move(reply.payload);
                return page;
            });
    }

    Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority) override {
        {
            std::lock_guard lock(m_mutex);
            const auto& kinds = m_grants.readDocuments;
            if (std::find(kinds.begin(), kinds.end(), kind) == kinds.end()) return denied<Bytes>("readDocuments");
        }
        if (m_client->supports(wire::capability::kStoreGeneric)) {
            if (const auto docKind = documents::documentKindFromName(documentKindName(kind))) {
                Completion<Bytes> done;
                auto op = done.operation();
                documents::detail::link(
                    loadDocumentGenericOrLegacy(m_client, *docKind, std::string(id), priority), done,
                    [](Result<documents::DocumentEnvelope> env, const Completion<Bytes>& out) {
                        if (!env) out.complete(env.error());
                        else out.complete(std::move(env).value().body);
                    });
                return op;
            }
        }
        return detail::mapReply<Bytes>(
            m_client->call("rows.loadDocument", {{"kind", documentKindName(kind)}, {"id", std::string(id)}}, {}, {priority, {}}),
            payloadOf);
    }

    Subscription watch(Kind kind, std::shared_ptr<Receiver> on, std::function<void(const RowEvent&)> fn) override {
        if (!on || !fn) return {};
        return m_client->watch(std::string(wireKind(kind)), {}, std::move(on),
            [kind, fn = std::move(fn)](const wire::ChangeEvent& event) {
                RowEvent out;
                out.kind = kind;
                out.id = event.id;
                switch (event.change) {
                case wire::Change::Created: out.event = ChangeEvent::Created; break;
                case wire::Change::Updated: out.event = ChangeEvent::Updated; break;
                case wire::Change::Deleted: out.event = ChangeEvent::Deleted; break;
                case wire::Change::Resync:
                case wire::Change::Revoked: out.event = ChangeEvent::Resync; break;
                case wire::Change::UiHint: return;
                }
                if (event.revision) {
                    out.revision.updatedAt = event.revision->updatedAt;
                    out.revision.schemaVersion = static_cast<int>(event.revision->schemaVersion.value_or(0));
                }
                out.writerInstance = event.writerInstance;
                fn(out);
            });
    }

    std::string_view backend() const noexcept override { return "daemon"; }
    std::string_view instanceId() const noexcept override { return m_client->instanceId(); }
    RowGrants grants() const override {
        std::lock_guard lock(m_mutex);
        return m_grants;
    }
    void setProject(std::string projectId) override {
        std::lock_guard lock(m_mutex);
        m_grants.projectId = std::move(projectId);
    }
    // The connection is shared with the other backends: the app shuts the Client down.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }

private:
    template<class T> static Op<T> denied(const char* subject) {
        return detail::failedOp<T>(Error{Errc::NotGranted, "row grant denied", subject});
    }
    bool granted(Kind kind) const {
        std::lock_guard lock(m_mutex);
        return std::find(m_grants.readRows.begin(), m_grants.readRows.end(), kind) != m_grants.readRows.end();
    }

    const std::shared_ptr<Client> m_client;
    mutable std::mutex m_mutex;
    RowGrants m_grants;  // guarded by m_mutex
};

} // namespace

std::string_view rowKindName(rows::Kind kind) noexcept { return wireKind(kind); }

std::shared_ptr<rows::Rows> openRows(std::shared_ptr<Client> client, rows::RowGrants grants) {
    if (!client) return nullptr;
    if (grants.ownerId.empty()) grants.ownerId = std::string(client->userId());
    return std::make_shared<DaemonRows>(std::move(client), std::move(grants));
}

} // namespace nodetool::daemon
