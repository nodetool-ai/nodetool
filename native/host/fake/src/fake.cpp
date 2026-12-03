#include "nodetool/host/fake.h"

#include <algorithm>
#include <map>
#include <set>
#include <tuple>

namespace nodetool::host::fake {
namespace {
std::string key(const MediaRef& ref) { return std::to_string(static_cast<unsigned>(ref.kind)) + ":" + ref.id; }

// Thread-safe completion with a stop callback. Entry and delivery own it independently.
struct CompleteWait {
    Completion<void> completion;
    std::stop_callback<std::function<void()>> stopped;
    explicit CompleteWait(std::stop_token stop)
        : stopped(stop, [done = completion] { done.cancel(); }) {}
};

// Thread-safe. mutex guards present bytes and completion waiters. Metadata is immutable.
struct Entry {
    explicit Entry(Media media) : metadata(std::move(media)) {
        auto bytes = metadata.bytes.view();
        data.assign(bytes.begin(), bytes.end());
    }
    const Media metadata;
    const std::string cacheKey = key(metadata.ref) + ":" + metadata.revision;
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::vector<std::byte> data;
    // Entry completion and callers have independent lifetimes.
    std::vector<std::shared_ptr<CompleteWait>> waiters;
};

// Immutable after setup. Delivery runs on the receiver thread. The store holds weak references.
struct Watch {
    std::weak_ptr<void> lifetime;
    std::weak_ptr<Receiver> receiver;
    std::function<void(const MediaProgress&)> callback;
};

// Thread-safe. mutex guards session scope, resolution, acquired entries and watches.
struct Session {
    explicit Session(Grants initial) : grants(std::move(initial)) {}
    std::mutex mutex;
    Grants grants;
    std::stop_source stop;
    std::map<std::string, Result<std::shared_ptr<Entry>>> resolved;
    std::set<std::string> acquired;
    std::vector<std::weak_ptr<Watch>> watches;

    std::optional<Error> denied(const MediaRef& ref) {
        std::lock_guard lock(mutex);
        if (ref.kind == MediaRef::Kind::Asset && !grants.readAssetMedia)
            return Error{Errc::NotGranted, "media grant denied", "readAssetMedia"};
        if (ref.kind == MediaRef::Kind::Package && !grants.readPackageMedia)
            return Error{Errc::NotGranted, "media grant denied", "readPackageMedia"};
        if (ref.kind == MediaRef::Kind::File) {
            const auto path = std::filesystem::path(ref.id).lexically_normal();
            if (path.is_absolute()) {
                for (const auto& root : grants.mediaRoots) {
                    const auto normalized = root.lexically_normal();
                    if (!normalized.is_absolute()) continue;
                    auto a = path.begin();
                    auto b = normalized.begin();
                    while (a != path.end() && b != normalized.end() && *a == *b) { ++a; ++b; }
                    if (b == normalized.end()) return {};
                }
            }
            return Error{Errc::NotGranted, "media root denied", "mediaRoots"};
        }
        return {};
    }
    void publish(const std::shared_ptr<Entry>& entry) {
        if (stop.stop_requested()) return;
        std::vector<std::shared_ptr<Watch>> listeners;
        {
            std::lock_guard lock(mutex);
            if (!acquired.contains(entry->cacheKey)) return;
            std::erase_if(watches, [](const auto& watch) { return watch.expired(); });
            for (auto& weak : watches) if (auto watch = weak.lock()) listeners.push_back(std::move(watch));
        }
        MediaProgress progress{entry->cacheKey, 0, entry->metadata.size};
        {
            std::lock_guard lock(entry->mutex);
            progress.present = entry->data.size();
        }
        for (auto& watch : listeners) {
            if (auto on = watch->receiver.lock()) {
                on->post([weak = std::weak_ptr<Watch>(watch), progress, stop = stop.get_token()] {
                    if (stop.stop_requested()) return;
                    if (auto live = weak.lock(); live && !live->lifetime.expired() && !live->receiver.expired()) live->callback(progress);
                });
            }
        }
    }
};

// One reading thread, role Worker. Entry mutex and stop callbacks wake blocked reads.
class Reader final : public ByteReader {
public:
    Reader(std::shared_ptr<Entry> entry, std::stop_token hostStop) : m_entry(std::move(entry)), m_hostStop(hostStop) {}
    std::uint64_t size() const noexcept override { return m_entry->metadata.size; }
    std::uint64_t available(std::uint64_t offset) const noexcept override {
        std::lock_guard lock(m_entry->mutex);
        return offset < m_entry->data.size() ? m_entry->data.size() - offset : 0;
    }
    Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into, std::stop_token stop) override {
        assert(detail::threadRole() == ThreadRole::Worker);
        if (detail::threadRole() != ThreadRole::Worker) return Error{Errc::WrongThread, "read requires a worker thread", {}};
        // Both callbacks own the entry so a stop never touches a destroyed reader.
        std::stop_source combined;
        std::stop_callback callerStop(stop, [combined]() mutable { combined.request_stop(); });
        std::stop_callback hostStop(m_hostStop, [combined]() mutable { combined.request_stop(); });
        std::unique_lock lock(m_entry->mutex);
        const auto token = combined.get_token();
        if (!m_entry->changed.wait(lock, token, [&] {
                return offset < m_entry->data.size() || offset >= size() || into.empty();
            }) || token.stop_requested()) return detail::cancelled();
        if (offset >= size() || into.empty()) return std::size_t{0};
        const auto count = static_cast<std::size_t>(std::min<std::uint64_t>(into.size(), m_entry->data.size() - offset));
        std::copy_n(m_entry->data.begin() + static_cast<std::ptrdiff_t>(offset), count, into.begin());
        return count;
    }
private:
    // Readers can outlive leases and Host. The entry and stop state stay alive.
    std::shared_ptr<Entry> m_entry;
    std::stop_token m_hostStop;
};

// Thread-safe immutable source. Entry synchronizes chunks and completion waiters.
class Source final : public detail::LeaseSource {
public:
    Source(std::shared_ptr<Entry> entry, std::stop_token stop) : m_entry(std::move(entry)), m_stop(stop) {}
    std::uint64_t size() const noexcept override { return m_entry->metadata.size; }
    std::string_view cacheKey() const noexcept override { return m_entry->cacheKey; }
    MediaVariant variant() const noexcept override { return m_entry->metadata.variant; }
    std::string_view contentType() const noexcept override { return m_entry->metadata.contentType; }
    bool complete() const noexcept override {
        std::lock_guard lock(m_entry->mutex);
        return m_entry->data.size() == size();
    }
    std::unique_ptr<ByteReader> openReader() const override { return std::make_unique<Reader>(m_entry, m_stop); }
    Op<void> whenComplete() const override {
        auto waiter = std::make_shared<CompleteWait>(m_stop);
        auto op = waiter->completion.operation();
        bool ready;
        {
            std::lock_guard lock(m_entry->mutex);
            ready = m_entry->data.size() == size();
            if (!ready) m_entry->waiters.push_back(waiter);
        }
        if (ready) waiter->completion.complete({});
        return op;
    }
private:
    // Clones, readers and the scripted link pin the same revision independently.
    std::shared_ptr<Entry> m_entry;
    std::stop_token m_stop;
};
}

// Thread-safe. mutex guards entries, lookup count and session listeners.
struct Link::State {
    mutable std::mutex mutex;
    std::map<std::string, std::shared_ptr<Entry>> entries;
    std::vector<std::weak_ptr<Session>> sessions;
    std::size_t lookups = 0;
    Result<std::shared_ptr<Entry>> lookup(const MediaRef& ref) {
        std::lock_guard lock(mutex);
        ++lookups;
        auto found = entries.find(key(ref));
        if (found == entries.end()) return Error{Errc::NotFound, "media not found", ref.id};
        if (found->second->metadata.error) return *found->second->metadata.error;
        return found->second;
    }
};

Link::Link() : m_state(std::make_shared<State>()) {}
Link::~Link() = default;
void Link::put(Media media) {
    if (media.bytes.size() > media.size) throw std::invalid_argument("bytes exceed media size");
    if (media.revision.empty()) throw std::invalid_argument("media revision must identify an entry");
    const auto id = key(media.ref);
    auto entry = std::make_shared<Entry>(std::move(media));
    std::lock_guard lock(m_state->mutex);
    m_state->entries.insert_or_assign(id, std::move(entry));
}
void Link::append(MediaRef ref, Bytes bytes) {
    std::shared_ptr<Entry> entry;
    std::vector<std::shared_ptr<Session>> sessions;
    {
        std::lock_guard lock(m_state->mutex);
        entry = m_state->entries.at(key(ref));
        std::erase_if(m_state->sessions, [](const auto& weak) { return weak.expired(); });
        for (auto& weak : m_state->sessions) if (auto session = weak.lock()) sessions.push_back(std::move(session));
    }
    std::vector<std::shared_ptr<CompleteWait>> waiters;
    {
        std::lock_guard lock(entry->mutex);
        if (bytes.size() > entry->metadata.size - entry->data.size()) throw std::invalid_argument("chunk exceeds media size");
        auto view = bytes.view();
        entry->data.insert(entry->data.end(), view.begin(), view.end());
        if (entry->data.size() == entry->metadata.size) waiters.swap(entry->waiters);
    }
    entry->changed.notify_all();
    for (auto& waiter : waiters) waiter->completion.complete({});
    for (auto& session : sessions) session->publish(entry);
}
std::size_t Link::lookups() const { std::lock_guard lock(m_state->mutex); return m_state->lookups; }

namespace {
Result<std::shared_ptr<Entry>> resolveOne(const std::shared_ptr<Session>& session,
                                        const std::shared_ptr<Link::State>& link, const MediaRef& ref, bool refresh) {
    if (auto denied = session->denied(ref)) return *denied;
    if (session->stop.stop_requested()) return detail::cancelled();
    if (!refresh) {
        std::lock_guard lock(session->mutex);
        auto found = session->resolved.find(key(ref));
        if (found != session->resolved.end()) return found->second;
    }
    auto result = link->lookup(ref);
    {
        std::lock_guard lock(session->mutex);
        session->resolved.insert_or_assign(key(ref), result);
    }
    return result;
}

// Thread-safe. Work runs on Lane, all shared data belongs to Session or Link::State.
class Store final : public MediaStore {
public:
    Store(std::shared_ptr<Session> session, std::shared_ptr<Link::State> link, std::shared_ptr<Lane> work)
        : m_session(std::move(session)), m_link(std::move(link)), m_work(std::move(work)) {}
    Op<void> resolve(std::span<const MediaRef> refs, Priority priority) override {
        return m_work->submit<void>(priority,
            [session = m_session, link = m_link, refs = std::vector<MediaRef>(refs.begin(), refs.end())](std::stop_token stop) -> Result<void> {
                for (const auto& ref : refs) {
                    if (stop.stop_requested()) return detail::cancelled();
                    (void)resolveOne(session, link, ref, true);
                }
                return {};
            });
    }
    Op<MediaLease> acquire(MediaRef ref, MediaRequest request) override {
        return m_work->submit<MediaLease>(request.priority,
            [session = m_session, link = m_link, ref = std::move(ref)](std::stop_token stop) -> Result<MediaLease> {
                if (stop.stop_requested()) return detail::cancelled();
                auto entry = resolveOne(session, link, ref, false);
                if (!entry) return entry.error();
                {
                    std::lock_guard lock(session->mutex);
                    session->acquired.insert(entry.value()->cacheKey);
                }
                session->publish(entry.value());
                return MediaLease(std::make_shared<Source>(std::move(entry).value(), session->stop.get_token()));
            });
    }
    void prefetch(MediaRef ref, MediaRequest request) override {
        (void)m_work->post(request.priority,
            [session = m_session, link = m_link, ref = std::move(ref)](std::stop_token stop) {
                if (!stop.stop_requested()) (void)resolveOne(session, link, ref, false);
            });
    }

    Subscription watchProgress(std::shared_ptr<Receiver> on, std::function<void(const MediaProgress&)> fn) override {
        auto watch = std::make_shared<Watch>(Watch{{}, on, std::move(fn)});
        // Publishers retain callback data, but cannot prolong subscription delivery.
        auto lifetime = std::make_shared<std::shared_ptr<Watch>>(watch);
        watch->lifetime = lifetime;
        std::lock_guard lock(m_session->mutex);
        m_session->watches.push_back(watch);
        return Subscription(std::move(lifetime));
    }
private:
    // Store and admitted jobs end independently, so jobs retain session and link state.
    std::shared_ptr<Session> m_session;
    std::shared_ptr<Link::State> m_link;
    std::shared_ptr<Lane> m_work;
};


} // namespace

// Thread-safe. mutex guards every field. changed wakes held saves.
struct DocumentServer::State {
    struct Row { std::string body, projectId; unsigned revision = 0; std::size_t writes = 0; };
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::map<std::pair<DocumentKind, std::string>, Row> rows;
    std::map<std::tuple<DocumentKind, std::string, std::string>, SaveResult> mutations;
    std::optional<Errc> lose, fail;
    bool held = false;
    unsigned saving = 0;
    std::vector<ThreadRole> roles;
    static std::string name(unsigned revision) { return "r" + std::to_string(revision); }
    static std::string text(const Bytes& bytes) {
        const auto view = bytes.view();
        return {reinterpret_cast<const char*>(view.data()), view.size()}; // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte view of UTF-8 text
    }
    static Bytes bytes(std::string_view text) {
        const auto view = std::as_bytes(std::span(text));
        return Bytes(std::vector<std::byte>(view.begin(), view.end()));
    }
    Row& row(DocumentKind kind, const std::string& id) { return rows.at({kind, id}); }
    Result<SaveResult> save(const SaveRequest& request, std::stop_token stop) {
        std::unique_lock lock(mutex);
        roles.push_back(detail::threadRole());
        ++saving;
        changed.notify_all();
        const bool released = changed.wait(lock, stop, [&] { return !held; });
        --saving;
        if (!released) return detail::cancelled();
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
        auto& row = found->second;
        if (request.base.updatedAt != name(row.revision))
            return Error{Errc::Conflict, "document changed", name(row.revision)};
        row.body = text(request.body);
        ++row.revision;
        ++row.writes;
        SaveResult result{{name(row.revision), 0}, {}, row.projectId, false};
        mutations.insert_or_assign(key, result);
        if (auto code = std::exchange(lose, std::nullopt)) return Error{*code, "scripted lost reply", {}, true};
        return result;
    }
};
DocumentServer::DocumentServer() : m_state(std::make_shared<State>()) {}
DocumentServer::~DocumentServer() = default;
void DocumentServer::put(DocumentKind kind, std::string id, std::string body, std::string projectId) {
    std::lock_guard lock(m_state->mutex);
    m_state->rows.insert_or_assign({kind, std::move(id)}, State::Row{std::move(body), std::move(projectId), 0, 0});
}
void DocumentServer::loseNextReply(Errc code) { std::lock_guard lock(m_state->mutex); m_state->lose = code; }
void DocumentServer::failNext(Errc code) { std::lock_guard lock(m_state->mutex); m_state->fail = code; }
void DocumentServer::writeConcurrently(DocumentKind kind, const std::string& id, std::string body) {
    std::lock_guard lock(m_state->mutex);
    auto& row = m_state->row(kind, id);
    row.body = std::move(body);
    ++row.revision;
}
void DocumentServer::hold(bool on) {
    { std::lock_guard lock(m_state->mutex); m_state->held = on; }
    m_state->changed.notify_all();
}
void DocumentServer::moveToProject(DocumentKind kind, const std::string& id, std::string projectId) {
    std::lock_guard lock(m_state->mutex);
    m_state->row(kind, id).projectId = std::move(projectId);
}
std::size_t DocumentServer::writes(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex); return m_state->row(kind, id).writes;
}
std::string DocumentServer::body(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex); return m_state->row(kind, id).body;
}
std::string DocumentServer::revision(DocumentKind kind, const std::string& id) const {
    std::lock_guard lock(m_state->mutex); return State::name(m_state->row(kind, id).revision);
}
std::vector<ThreadRole> DocumentServer::saveRoles() const { std::lock_guard lock(m_state->mutex); return m_state->roles; }
bool DocumentServer::saving() const { std::lock_guard lock(m_state->mutex); return m_state->saving > 0; }

namespace {
bool listed(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}
// Thread-safe. Jobs run on the work lane and retain the session, rows and lane.
class FakeDocuments final : public Documents {
public:
    FakeDocuments(std::shared_ptr<Session> session, std::shared_ptr<DocumentServer::State> rows, std::shared_ptr<Lane> work)
        : m_session(std::move(session)), m_rows(std::move(rows)), m_work(std::move(work)) {}
    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override {
        return m_work->submit<DocumentEnvelope>(p, [session = m_session, rows = m_rows, kind, id = std::move(id)](std::stop_token) -> Result<DocumentEnvelope> {
            if (auto denied = check(*session, kind, false)) return *denied;
            std::lock_guard lock(rows->mutex);
            auto found = rows->rows.find({kind, id});
            if (found == rows->rows.end()) return Error{Errc::NotFound, "document not found", id};
            return DocumentEnvelope{kind, id, {DocumentServer::State::name(found->second.revision), 0},
                                    DocumentServer::State::bytes(found->second.body)};
        });
    }
    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override {
        return m_work->submit<DocumentEnvelope>(Priority::Default, [session = m_session, rows = m_rows, kind, input = std::move(input)](std::stop_token) -> Result<DocumentEnvelope> {
            if (auto denied = check(*session, kind, true)) return *denied;
            std::lock_guard lock(rows->mutex);
            const auto id = "doc" + std::to_string(rows->rows.size() + 1);
            rows->rows.insert_or_assign({kind, id}, DocumentServer::State::Row{DocumentServer::State::text(input), {}, 0, 0});
            return DocumentEnvelope{kind, id, {"r0", 0}, input};
        });
    }
    Op<SaveResult> save(SaveRequest request) override { return send(m_session, m_rows, m_work, std::move(request)); }
    Op<void> remove(DocumentKind kind, std::string id) override {
        return m_work->submit<void>(Priority::Default, [session = m_session, rows = m_rows, kind, id = std::move(id)](std::stop_token) -> Result<void> {
            if (auto denied = check(*session, kind, true)) return *denied;
            std::lock_guard lock(rows->mutex);
            if (!rows->rows.erase({kind, id})) return Error{Errc::NotFound, "document not found", id};
            return {};
        });
    }
    // The fake delivers no changes.
    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>, std::function<void(const Change&)>) override { return {}; }
protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [session = m_session, rows = m_rows, work = m_work](SaveRequest request) { return send(session, rows, work, std::move(request)); };
    }
private:
    static std::optional<Error> check(Session& session, DocumentKind kind, bool write) {
        if (session.stop.stop_requested()) return detail::cancelled();
        std::lock_guard lock(session.mutex);
        if (!listed(write ? session.grants.writeDocuments : session.grants.readDocuments, kind))
            return Error{Errc::NotGranted, "document grant denied", write ? "writeDocuments" : "readDocuments"};
        return {};
    }
    static Op<SaveResult> send(const std::shared_ptr<Session>& session, const std::shared_ptr<DocumentServer::State>& rows,
                               const std::shared_ptr<Lane>& work, SaveRequest request) {
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
            Completion<SaveResult> invalid;
            invalid.complete(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
            return invalid.operation();
        }
        return work->submit<SaveResult>(Priority::Default, [session, rows, request = std::move(request)](std::stop_token stop) -> Result<SaveResult> {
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
};

// Thread-safe facade. Session and Lane survive jobs and readers independently.
class FakeHost final : public Host {
public:
    FakeHost(std::shared_ptr<Session> session, std::shared_ptr<Link::State> link,
             std::shared_ptr<Lane> work, std::string instance, std::shared_ptr<DocumentServer::State> rows)
        : m_session(std::move(session)), m_work(std::move(work)), m_store(m_session, std::move(link), m_work),
          m_documents(m_session, std::move(rows), m_work), m_instance(std::move(instance)) {}
    FakeHost(const FakeHost&) = delete;
    FakeHost& operator=(const FakeHost&) = delete;
    ~FakeHost() override { (void)shutdown(std::chrono::steady_clock::now()); }
    MediaStore& media() override { return m_store; }
    Documents& documents() override { return m_documents; }
    Grants grants() const override { std::lock_guard lock(m_session->mutex); return m_session->grants; }
    void setProject(std::string id) override { std::lock_guard lock(m_session->mutex); m_session->grants.projectId = std::move(id); }
    void grantMediaRoot(std::filesystem::path root) override {
        std::lock_guard lock(m_session->mutex);
        m_session->grants.mediaRoots.push_back(std::move(root));
    }
    std::string_view backend() const noexcept override { return "fake"; }
    std::string_view instanceId() const noexcept override { return m_instance; }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        m_session->stop.request_stop();
        return m_work->shutdown(deadline);
    }
private:
    // Readers and admitted jobs need state after Host destruction.
    std::shared_ptr<Session> m_session;
    std::shared_ptr<Lane> m_work;
    Store m_store;
    FakeDocuments m_documents;
    const std::string m_instance;
};
}

std::unique_ptr<Host> make(FakeOptions options, Grants grants) {
    if (!options.link) options.link = std::make_shared<Link>();
    if (!options.work) options.work = std::make_shared<Lane>(Lane::workThreads());
    if (!options.documents) options.documents = std::make_shared<DocumentServer>();
    auto session = std::make_shared<Session>(std::move(grants));
    {
        std::lock_guard lock(options.link->m_state->mutex);
        options.link->m_state->sessions.push_back(session);
    }
    return std::make_unique<FakeHost>(std::move(session), options.link->m_state, std::move(options.work), std::move(options.instanceId),
                                      options.documents->m_state);
}
} // namespace nodetool::host::fake
