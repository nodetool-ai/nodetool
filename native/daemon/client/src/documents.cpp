#include "facade_util.h"

#include <algorithm>
#include <cstdio>
#include <mutex>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;
using namespace documents;

Revision revisionOf(const Json& result) {
    Revision revision;
    const auto it = result.find("revision");
    if (it == result.end() || !it->is_object()) return revision;
    if (const auto at = it->find("updatedAt"); at != it->end() && at->is_string()) revision.updatedAt = at->get<std::string>();
    if (const auto sv = it->find("schemaVersion"); sv != it->end() && sv->is_number_integer()) revision.schemaVersion = sv->get<int>();
    return revision;
}

std::optional<DocumentKind> kindFromName(std::string_view name) noexcept {
    for (const auto kind : {DocumentKind::Workflow, DocumentKind::Script, DocumentKind::Storyboard,
                            DocumentKind::ImageDocument, DocumentKind::Timeline}) {
        if (documentKindName(kind) == name) return kind;
    }
    return std::nullopt;
}

bool has(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

// Thread-safe. m_mutex guards m_grants, the one mutable field. The watcher
// table, the subscriptions and the cursors live in the Client (11.2).
class DaemonDocuments final : public Documents {
public:
    DaemonDocuments(std::shared_ptr<Client> client, DocumentGrants grants, std::shared_ptr<Lane> work)
        : m_client(std::move(client)), m_grants(std::move(grants)), m_work(work ? std::move(work) : std::make_shared<Lane>(1)),
          m_ownsWork(work == nullptr) {}
    ~DaemonDocuments() override {
        // Lane::shutdown joins its worker and reports a status. It does not throw.
        if (m_ownsWork) (void)m_work->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    }
    DaemonDocuments(const DaemonDocuments&) = delete;
    DaemonDocuments& operator=(const DaemonDocuments&) = delete;
    DaemonDocuments(DaemonDocuments&&) = delete;
    DaemonDocuments& operator=(DaemonDocuments&&) = delete;

    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override {
        if (!granted(kind, true)) return detail::failedOp<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
        Json params = {{"kind", documentKindName(kind)}, {"id", id}};
        return detail::mapReply<DocumentEnvelope>(m_client->call("documents.load", std::move(params), {}, {p, {}}),
            [kind, id = std::move(id)](Reply reply) -> Result<DocumentEnvelope> {
                return DocumentEnvelope{kind, id, revisionOf(reply.result), std::move(reply.payload)};
            });
    }

    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override {
        if (!granted(kind, false)) return detail::failedOp<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        if (!m_client->supports(wire::capability::kDocumentsLifecycle)) {
            return detail::failedOp<DocumentEnvelope>(Error{Errc::Unsupported, "the daemon does not create documents yet", "documents.lifecycle.v1"});
        }
        Json params = {{"kind", documentKindName(kind)}};
        if (const std::string project = projectId(); !project.empty()) params["projectId"] = project;
        return detail::mapReply<DocumentEnvelope>(m_client->call("documents.create", std::move(params), std::move(input), {Priority::Interactive, {}}),
            [kind](Reply reply) -> Result<DocumentEnvelope> {
                const auto id = reply.result.find("id");
                if (id == reply.result.end() || !id->is_string()) return Error{Errc::Corrupt, "create reply has no id", {}};
                return DocumentEnvelope{kind, id->get<std::string>(), revisionOf(reply.result), std::move(reply.payload)};
            });
    }

    Op<SaveResult> save(SaveRequest request) override { return saveVia(m_client, std::move(request)); }

    Op<void> remove(DocumentKind kind, std::string id) override {
        if (!granted(kind, false)) return detail::failedOp<void>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        if (!m_client->supports(wire::capability::kDocumentsLifecycle)) {
            return detail::failedOp<void>(Error{Errc::Unsupported, "the daemon does not remove documents yet", "documents.lifecycle.v1"});
        }
        return detail::mapReply<void>(m_client->call("documents.remove", {{"kind", documentKindName(kind)}, {"id", std::move(id)}}),
                                      [](const Reply&) { return Result<void>(); });
    }

    Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const DocumentEvent&)> fn) override {
        if (!on || !fn) return {};
        return m_client->watch(std::string(documentKindName(kind)), std::move(id), std::move(on),
            [kind, fn = std::move(fn)](const wire::ChangeEvent& event) {
                DocumentEvent out;
                out.kind = kindFromName(event.kind).value_or(kind);
                out.id = event.id;
                switch (event.change) {
                case wire::Change::Created: out.event = ChangeEvent::Created; break;
                case wire::Change::Updated: out.event = ChangeEvent::Updated; break;
                case wire::Change::Deleted: out.event = ChangeEvent::Deleted; break;
                case wire::Change::Resync:
                case wire::Change::Revoked: out.event = ChangeEvent::Resync; break;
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
    DocumentGrants grants() const override {
        std::lock_guard lock(m_mutex);
        return m_grants;
    }
    void setProject(std::string projectId) override {
        std::lock_guard lock(m_mutex);
        m_grants.projectId = std::move(projectId);
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        // The connection is shared with the other backends: the app shuts the Client down.
        return m_ownsWork ? m_work->shutdown(deadline) : ShutdownStatus::Complete;
    }

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [client = m_client](SaveRequest request) { return saveVia(client, std::move(request)); };
    }

private:
    static Op<SaveResult> saveVia(const std::shared_ptr<Client>& client, SaveRequest request) {
        if (!documents::detail::mutationIdValid(request.mutationId)) {
            return daemon::detail::failedOp<SaveResult>(Error{Errc::Invalid, "mutationId must be 32 lowercase hex characters", "mutationId"});
        }
        if (request.base.updatedAt.empty()) {
            return daemon::detail::failedOp<SaveResult>(Error{Errc::Invalid, "a save needs base.updatedAt", "base"});
        }
        Json params = {{"kind", documentKindName(request.kind)},
                       {"id", request.id},
                       {"mutationId", request.mutationId},
                       {"base", {{"updatedAt", request.base.updatedAt}, {"schemaVersion", request.base.schemaVersion}}}};
        if (!request.editingInstance.empty()) params["editingInstance"] = request.editingInstance;
        return daemon::detail::mapReply<SaveResult>(
            client->call("documents.save", std::move(params), std::move(request.body), {Priority::Interactive, {}}),
            [id = request.id](const Reply& reply) -> Result<SaveResult> {
                SaveResult result{revisionOf(reply.result), reply.result.value("projectId", std::string()),
                                  reply.result.value("replayed", false)};
                if (result.revision.updatedAt.empty()) return Error{Errc::Corrupt, "save reply has no updatedAt", {}};
                // Documents::save has no field for the work after the commit (D12): log it.
                if (const auto after = reply.result.find("afterCommit"); after != reply.result.end() && after->is_array()) {
                    for (const auto& record : *after) {
                        std::fprintf(stderr, "nodetool-daemon: save %s: %s failed after the commit: %s\n", id.c_str(),
                                     record.value("step", std::string()).c_str(), record.value("message", std::string()).c_str());
                    }
                }
                return result;
            });
    }

    bool granted(DocumentKind kind, bool read) const {
        std::lock_guard lock(m_mutex);
        return has(m_grants.writeDocuments, kind) || (read && has(m_grants.readDocuments, kind));
    }
    std::string projectId() const {
        std::lock_guard lock(m_mutex);
        return m_grants.projectId;
    }

    const std::shared_ptr<Client> m_client;
    mutable std::mutex m_mutex;
    DocumentGrants m_grants;  // guarded by m_mutex
    const std::shared_ptr<Lane> m_work;
    const bool m_ownsWork;
};

} // namespace

std::shared_ptr<documents::Documents> openDocuments(std::shared_ptr<Client> client, documents::DocumentGrants grants,
                                                    std::shared_ptr<Lane> work) {
    if (!client) return nullptr;
    if (grants.ownerId.empty()) grants.ownerId = std::string(client->userId());
    return std::make_shared<DaemonDocuments>(std::move(client), std::move(grants), std::move(work));
}

Op<Bytes> documentVersions(Client& client, documents::DocumentKind kind, std::string id) {
    return detail::mapReply<Bytes>(
        client.call("documents.versions", {{"kind", documents::documentKindName(kind)}, {"id", std::move(id)}}),
        [](Reply reply) -> Result<Bytes> { return std::move(reply.payload); });
}

} // namespace nodetool::daemon
