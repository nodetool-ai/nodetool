#include <nodetool/documents/fake.h>

#include <algorithm>
#include <condition_variable>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <tuple>

namespace nodetool::documents::fake {

namespace {

// Immutable after setup. Delivery runs on the receiver thread. State holds weak references.
struct Watch {
    DocumentKind kind = DocumentKind::Timeline;
    std::string id;
    std::weak_ptr<void> lifetime;
    std::weak_ptr<Receiver> receiver;
    std::function<void(const DocumentEvent&)> callback;
    std::stop_token sessionStop;
};

// Thread-safe. mutex guards grants. stop synchronizes session shutdown.
struct Session {
    explicit Session(DocumentGrants initial) : grants(std::move(initial)) {}
    mutable std::mutex mutex;
    DocumentGrants grants;
    std::stop_source stop;
};

bool listed(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

} // namespace

// Thread-safe. mutex guards every field. changed wakes held saves.
struct DocumentServer::State {
    struct Row {
        std::string body;
        std::string projectId;
        unsigned revision = 0;
        std::size_t writes = 0;
        std::vector<std::string> saveTypes;
    };

    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::map<std::pair<DocumentKind, std::string>, Row> rows;
    std::map<std::tuple<DocumentKind, std::string, std::string>, SaveResult> mutations;
    std::vector<std::weak_ptr<Watch>> watches;
    std::optional<Errc> lose;
    std::optional<Errc> fail;
    std::optional<std::int64_t> rateLimit;
    bool held = false;
    unsigned saving = 0;
    std::map<VersionCall, std::string> versionReplies;
    std::vector<std::string> versionCalls;
    std::vector<ThreadRole> roles;

    // A native game revision is its integer document revision (R3). Other kinds use r<n>.
    static std::string name(DocumentKind kind, unsigned revision) {
        return kind == DocumentKind::NativeGame ? std::to_string(revision) : "r" + std::to_string(revision);
    }

    static std::string text(const Bytes& bytes) {
        const auto view = bytes.view();
        return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte view of UTF-8 text
    }

    static Bytes bytes(std::string_view text) {
        const auto view = std::as_bytes(std::span(text));
        return Bytes(std::vector<std::byte>(view.begin(), view.end()));
    }

    Row& row(DocumentKind kind, const std::string& id) { return rows.at({kind, id}); }

    Result<SaveResult> save(const SaveRequest& request, std::stop_token stop) {
        std::unique_lock lock(mutex);
        roles.push_back(nodetool::detail::threadRole());
        ++saving;
        changed.notify_all();
        const bool released = changed.wait(lock, stop, [&] { return !held; });
        --saving;
        if (!released) return nodetool::detail::cancelled();
        if (auto code = std::exchange(fail, std::nullopt)) return Error{*code, "scripted failure", {}, true};
        auto found = rows.find({request.kind, request.id});
        const auto key = std::make_tuple(request.kind, request.id, request.mutationId);
        if (auto stored = mutations.find(key); stored != mutations.end()) {
            if (found == rows.end()) return Error{Errc::NotFound, "document is gone", request.id};
            auto result = stored->second;
            result.replayed = true;
            result.projectId = found->second.projectId;
            return result;
        }
        if (found == rows.end()) return Error{Errc::NotFound, "document is gone", request.id};
        const auto& options = request.options;
        if (!options.saveType.empty() && options.saveType != "autosave" && options.saveType != "checkpoint") {
            return Error{Errc::Invalid, "saveType is autosave, checkpoint or empty", {}};
        }
        if (options.saveType == "autosave" && !options.force) {
            if (auto wait = std::exchange(rateLimit, std::nullopt)) {
                Error busy{Errc::Busy, "autosave rate limited", {}, true};
                busy.retryAfterMs = *wait;
                return busy;
            }
        }
        auto& existing = found->second;
        if (request.base.updatedAt != name(request.kind, existing.revision)) {
            return Error{Errc::Conflict, "document changed", name(request.kind, existing.revision)};
        }
        // A native game candidate carries the revision it writes, as on the
        // local and server backends. Other kinds advance by one.
        unsigned revision = existing.revision + 1;
        std::string body = text(request.body);
        if (request.kind == DocumentKind::NativeGame) {
            // The server stores the candidate, not the save input, and a load answers it.
            auto document = detail::nativeGameDocumentOf(request.body.view());
            if (!document) return Error{Errc::Invalid, "native game save has no document", request.id};
            body = std::move(*document);
            const auto candidate = detail::nativeGameRevisionOf(request.body.view());
            if (!candidate || *candidate <= static_cast<std::int64_t>(existing.revision)) {
                return Error{Errc::Invalid, "native game candidate revision does not advance", request.id};
            }
            revision = static_cast<unsigned>(*candidate);
        }
        existing.body = std::move(body);
        existing.revision = revision;
        ++existing.writes;
        existing.saveTypes.push_back(options.saveType);
        SaveResult result{{name(request.kind, existing.revision), 0}, existing.projectId, false};
        mutations.insert_or_assign(key, result);
        if (auto code = std::exchange(lose, std::nullopt)) return Error{*code, "scripted lost reply", {}, true};
        return result;
    }

    void publish(DocumentEvent event) {
        std::vector<std::shared_ptr<Watch>> listeners;
        {
            std::lock_guard lock(mutex);
            std::erase_if(watches, [](const auto& weak) { return weak.expired(); });
            for (const auto& weak : watches) {
                if (auto watch = weak.lock()) {
                    if (watch->kind == event.kind && (watch->id.empty() || event.id.empty() || watch->id == event.id)) {
                        listeners.push_back(std::move(watch));
                    }
                }
            }
        }
        for (auto& watch : listeners) {
            if (watch->sessionStop.stop_requested()) continue;
            if (auto on = watch->receiver.lock()) {
                on->post([weak = std::weak_ptr<Watch>(watch), event] {
                    if (auto live = weak.lock();
                        live && !live->lifetime.expired() && !live->receiver.expired() && !live->sessionStop.stop_requested()) {
                        live->callback(event);
                    }
                });
            }
        }
    }
};

DocumentServer::DocumentServer() : m_state(std::make_shared<State>()) {}
DocumentServer::~DocumentServer() = default;

void DocumentServer::put(DocumentKind kind, std::string id, std::string body, std::string projectId) {
    std::lock_guard lock(m_state->mutex);
    m_state->rows.insert_or_assign({kind, std::move(id)}, State::Row{std::move(body), std::move(projectId), 0, 0});
}

void DocumentServer::loseNextReply(Errc code) {
    std::lock_guard lock(m_state->mutex);
    m_state->lose = code;
}

void DocumentServer::failNext(Errc code) {
    std::lock_guard lock(m_state->mutex);
    m_state->fail = code;
}

void DocumentServer::rateLimitNextAutosave(std::int64_t retryAfterMs) {
    std::lock_guard lock(m_state->mutex);
    m_state->rateLimit = retryAfterMs;
}

std::vector<std::string> DocumentServer::saveTypes(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex);
    return m_state->row(kind, id).saveTypes;
}

void DocumentServer::writeConcurrently(DocumentKind kind, const std::string& id, std::string body) {
    std::lock_guard lock(m_state->mutex);
    auto& existing = m_state->row(kind, id);
    existing.body = std::move(body);
    ++existing.revision;
}

void DocumentServer::hold(bool on) {
    {
        std::lock_guard lock(m_state->mutex);
        m_state->held = on;
    }
    m_state->changed.notify_all();
}

void DocumentServer::moveToProject(DocumentKind kind, const std::string& id, std::string projectId) {
    std::lock_guard lock(m_state->mutex);
    m_state->row(kind, id).projectId = std::move(projectId);
}

void DocumentServer::scriptVersions(VersionCall call, std::string reply) {
    std::lock_guard lock(m_state->mutex);
    m_state->versionReplies.insert_or_assign(call, std::move(reply));
}

std::vector<std::string> DocumentServer::versionCalls() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->versionCalls;
}

void DocumentServer::publish(DocumentEvent event) { m_state->publish(std::move(event)); }

std::size_t DocumentServer::writes(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex);
    return m_state->row(kind, id).writes;
}

std::string DocumentServer::body(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex);
    return m_state->row(kind, id).body;
}

std::string DocumentServer::revision(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex);
    return State::name(kind, m_state->row(kind, id).revision);
}

std::vector<ThreadRole> DocumentServer::saveRoles() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->roles;
}

bool DocumentServer::saving() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->saving > 0;
}

namespace {

// Thread-safe. Jobs run on the work lane and retain session, rows, and lane.
class FakeDocuments final : public Documents {
public:
    FakeDocuments(std::shared_ptr<Session> session, std::shared_ptr<DocumentServer::State> rows,
                  std::shared_ptr<Lane> work, std::string instance)
        : m_session(std::move(session)), m_rows(std::move(rows)), m_work(std::move(work)),
          m_instance(std::move(instance)) {}
    FakeDocuments(const FakeDocuments&) = delete;
    FakeDocuments& operator=(const FakeDocuments&) = delete;
    ~FakeDocuments() override { (void)shutdown(std::chrono::steady_clock::now()); }

    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override {
        return m_work->submit<DocumentEnvelope>(
            p, [session = m_session, rows = m_rows, kind, id = std::move(id)](std::stop_token) -> Result<DocumentEnvelope> {
                if (auto denied = check(*session, kind, false)) return *denied;
                std::lock_guard lock(rows->mutex);
                auto found = rows->rows.find({kind, id});
                if (found == rows->rows.end()) return Error{Errc::NotFound, "document not found", id};
                if (kind == DocumentKind::NativeGame) {
                    // As nativeGames.get: the row answers its workspace beside the document.
                    auto reply = detail::splitNativeGameReply(found->second.body);
                    return DocumentEnvelope{kind, id, {DocumentServer::State::name(kind, found->second.revision), 0},
                                            DocumentServer::State::bytes(reply.document), std::move(reply.workspaceId)};
                }
                return DocumentEnvelope{kind, id, {DocumentServer::State::name(kind, found->second.revision), 0},
                                        DocumentServer::State::bytes(found->second.body)};
            });
    }

    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override {
        return m_work->submit<DocumentEnvelope>(
            Priority::Default,
            [session = m_session, rows = m_rows, kind, input = std::move(input)](std::stop_token) -> Result<DocumentEnvelope> {
                if (auto denied = check(*session, kind, true)) return *denied;
                std::string projectId;
                {
                    std::lock_guard lock(session->mutex);
                    projectId = session->grants.projectId;
                }
                std::lock_guard lock(rows->mutex);
                const auto id = "doc" + std::to_string(rows->rows.size() + 1);
                rows->rows.insert_or_assign(
                    {kind, id}, DocumentServer::State::Row{DocumentServer::State::text(input), std::move(projectId), 0, 0});
                return DocumentEnvelope{kind, id, {DocumentServer::State::name(kind, 0), 0}, input};
            });
    }

    Op<SaveResult> save(SaveRequest request) override { return send(m_session, m_rows, m_work, std::move(request)); }

    Op<void> remove(DocumentKind kind, std::string id) override {
        return m_work->submit<void>(
            Priority::Default, [session = m_session, rows = m_rows, kind, id = std::move(id)](std::stop_token) -> Result<void> {
                if (auto denied = check(*session, kind, true)) return *denied;
                std::lock_guard lock(rows->mutex);
                if (!rows->rows.erase({kind, id})) return Error{Errc::NotFound, "document not found", id};
                return {};
            });
    }

    Op<Bytes> workflowVersions(VersionCall call, Bytes input) override {
        return m_work->submit<Bytes>(
            Priority::Default, [session = m_session, rows = m_rows, call, input = std::move(input)](std::stop_token) -> Result<Bytes> {
                const bool write = call != VersionCall::List && call != VersionCall::Get;
                if (auto denied = check(*session, DocumentKind::Workflow, write)) return *denied;
                std::lock_guard lock(rows->mutex);
                rows->versionCalls.push_back(std::string(versionCallName(call)) + " " + DocumentServer::State::text(input));
                const auto found = rows->versionReplies.find(call);
                if (found == rows->versionReplies.end()) return Error{Errc::NotFound, "no scripted version reply", {}};
                return DocumentServer::State::bytes(found->second);
            });
    }

    Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const DocumentEvent&)> fn) override {
        auto watch = std::make_shared<Watch>(Watch{kind, std::move(id), {}, std::move(on), std::move(fn),
                                                   m_session->stop.get_token()});
        // Publishers retain callback data, but cannot prolong subscription delivery.
        auto lifetime = std::make_shared<std::shared_ptr<Watch>>(watch);
        watch->lifetime = lifetime;
        std::lock_guard lock(m_rows->mutex);
        m_rows->watches.push_back(watch);
        return Subscription(std::move(lifetime));
    }

    std::string_view backend() const noexcept override { return "fake"; }
    std::string_view instanceId() const noexcept override { return m_instance; }

    DocumentGrants grants() const override {
        std::lock_guard lock(m_session->mutex);
        return m_session->grants;
    }

    void setProject(std::string projectId) override {
        std::lock_guard lock(m_session->mutex);
        m_session->grants.projectId = std::move(projectId);
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        m_session->stop.request_stop();
        return m_work->shutdown(deadline);
    }

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }

    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [session = m_session, rows = m_rows, work = m_work](SaveRequest request) {
            return send(session, rows, work, std::move(request));
        };
    }

private:
    static std::optional<Error> check(Session& session, DocumentKind kind, bool write) {
        if (session.stop.stop_requested()) return nodetool::detail::cancelled();
        std::lock_guard lock(session.mutex);
        if (!listed(write ? session.grants.writeDocuments : session.grants.readDocuments, kind)) {
            return Error{Errc::NotGranted, "document grant denied", write ? "writeDocuments" : "readDocuments"};
        }
        return {};
    }

    static Op<SaveResult> send(const std::shared_ptr<Session>& session,
                               const std::shared_ptr<DocumentServer::State>& rows,
                               const std::shared_ptr<Lane>& work, SaveRequest request) {
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
            Completion<SaveResult> invalid;
            invalid.complete(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
            return invalid.operation();
        }
        return work->submit<SaveResult>(
            Priority::Default, [session, rows, request = std::move(request)](std::stop_token stop) -> Result<SaveResult> {
                if (auto denied = check(*session, request.kind, true)) return *denied;
                std::stop_source combined;
                std::stop_callback callerStop(stop, [combined]() mutable { combined.request_stop(); });
                std::stop_callback sessionStop(session->stop.get_token(), [combined]() mutable { combined.request_stop(); });
                return rows->save(request, combined.get_token());
            });
    }

    // Jobs outlive this facade, so they hold these instead of this.
    std::shared_ptr<Session> m_session;
    std::shared_ptr<DocumentServer::State> m_rows;
    std::shared_ptr<Lane> m_work;
    const std::string m_instance;
};

} // namespace

std::unique_ptr<Documents> make(FakeOptions options, DocumentGrants grants) {
    if (!options.work) options.work = std::make_shared<Lane>(Lane::workThreads());
    if (!options.server) options.server = std::make_shared<DocumentServer>();
    auto session = std::make_shared<Session>(std::move(grants));
    return std::make_unique<FakeDocuments>(std::move(session), options.server->m_state, std::move(options.work),
                                           std::move(options.instanceId));
}

} // namespace nodetool::documents::fake
