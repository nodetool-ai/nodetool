#include <nodetool/rows/fake.h>

#include <algorithm>
#include <condition_variable>
#include <cstring>
#include <map>
#include <mutex>
#include <optional>
#include <utility>
#include <vector>

namespace nodetool::rows::fake {

namespace {

// Immutable after setup. Delivery runs on the receiver thread. State holds weak references.
struct Watch {
    Kind kind = Kind::Asset;
    std::weak_ptr<void> lifetime;
    std::weak_ptr<Receiver> receiver;
    std::function<void(const RowEvent&)> callback;
    std::stop_token sessionStop;
};

// Thread-safe. mutex guards grants. stop synchronizes session shutdown.
struct Session {
    explicit Session(RowGrants initial) : grants(std::move(initial)) {}
    mutable std::mutex mutex;
    RowGrants grants;
    std::stop_source stop;
};

template<class K> bool listed(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

Bytes bytesOf(std::string_view text) {
    const auto view = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

std::string quoteJson(std::string_view text) {
    std::string out = "\"";
    for (const char c : text) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += c;
        } else {
            out += c;
        }
    }
    out += '"';
    return out;
}

// Extracts a string field like "project_id":"..." from a flat query JSON object.
std::string extractJsonString(std::string_view json, std::string_view key) {
    const std::string needle = "\"" + std::string(key) + "\"";
    auto pos = json.find(needle);
    if (pos == std::string_view::npos) return {};
    pos = json.find(':', pos + needle.size());
    if (pos == std::string_view::npos) return {};
    pos = json.find('"', pos + 1);
    if (pos == std::string_view::npos) return {};
    std::string value;
    for (std::size_t i = pos + 1; i < json.size(); ++i) {
        if (json[i] == '\\' && i + 1 < json.size()) {
            value += json[++i];
            continue;
        }
        if (json[i] == '"') return value;
        value += json[i];
    }
    return {};
}

} // namespace

// Thread-safe. mutex guards rows, documents, watches, and scripted faults.
struct RowServer::State {
    struct Entry {
        std::string id;
        std::string body;
        std::string projectId;
    };

    mutable std::mutex mutex;
    std::condition_variable_any changed;
    // Insertion order preserved per kind for deterministic pagination.
    std::map<Kind, std::vector<Entry>> rows;
    std::map<std::pair<DocumentKind, std::string>, std::string> documents;
    std::vector<std::weak_ptr<Watch>> watches;
    std::optional<Errc> fail;
    bool held = false;
    unsigned reading = 0;
    std::size_t reads = 0;

    std::optional<Error> beginRead(std::stop_token stop) {
        std::unique_lock lock(mutex);
        ++reading;
        ++reads;
        changed.notify_all();
        const bool released = changed.wait(lock, stop, [&] { return !held; });
        --reading;
        if (!released) return nodetool::detail::cancelled();
        if (auto code = std::exchange(fail, std::nullopt)) return Error{*code, "scripted failure", {}, true};
        return {};
    }

    void publish(RowEvent event) {
        std::vector<std::shared_ptr<Watch>> listeners;
        {
            std::lock_guard lock(mutex);
            std::erase_if(watches, [](const auto& weak) { return weak.expired(); });
            for (const auto& weak : watches) {
                if (auto watch = weak.lock()) {
                    if (watch->kind == event.kind) listeners.push_back(std::move(watch));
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

RowServer::RowServer() : m_state(std::make_shared<State>()) {}
RowServer::~RowServer() = default;

void RowServer::put(Kind kind, std::string id, std::string body, std::string projectId) {
    std::lock_guard lock(m_state->mutex);
    auto& list = m_state->rows[kind];
    for (auto& entry : list) {
        if (entry.id == id) {
            entry.body = std::move(body);
            entry.projectId = std::move(projectId);
            return;
        }
    }
    list.push_back({std::move(id), std::move(body), std::move(projectId)});
}

void RowServer::remove(Kind kind, const std::string& id) {
    std::lock_guard lock(m_state->mutex);
    auto it = m_state->rows.find(kind);
    if (it == m_state->rows.end()) return;
    std::erase_if(it->second, [&](const State::Entry& e) { return e.id == id; });
}

void RowServer::putDocument(DocumentKind kind, std::string id, std::string body) {
    std::lock_guard lock(m_state->mutex);
    m_state->documents.insert_or_assign({kind, std::move(id)}, std::move(body));
}

void RowServer::failNext(Errc code) {
    std::lock_guard lock(m_state->mutex);
    m_state->fail = code;
}

void RowServer::hold(bool on) {
    {
        std::lock_guard lock(m_state->mutex);
        m_state->held = on;
    }
    m_state->changed.notify_all();
}

void RowServer::publish(RowEvent event) { m_state->publish(std::move(event)); }

bool RowServer::reading() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->reading > 0;
}

std::size_t RowServer::reads() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->reads;
}

namespace {

// Thread-safe. Jobs run on the work lane and retain session, rows, and lane.
class FakeRows final : public Rows {
public:
    FakeRows(std::shared_ptr<Session> session, std::shared_ptr<RowServer::State> rows, std::shared_ptr<Lane> work,
             std::string instance)
        : m_session(std::move(session)), m_rows(std::move(rows)), m_work(std::move(work)),
          m_instance(std::move(instance)) {}
    FakeRows(const FakeRows&) = delete;
    FakeRows& operator=(const FakeRows&) = delete;
    ~FakeRows() override { (void)shutdown(std::chrono::steady_clock::now()); }

    Op<Bytes> get(Kind kind, std::string_view id, Priority priority) override {
        return m_work->submit<Bytes>(
            priority, [session = m_session, rows = m_rows, kind, id = std::string(id)](std::stop_token stop) -> Result<Bytes> {
                if (auto denied = checkRow(*session, kind)) return *denied;
                std::stop_source combined;
                std::stop_callback c1(stop, [combined]() mutable { combined.request_stop(); });
                std::stop_callback c2(session->stop.get_token(), [combined]() mutable { combined.request_stop(); });
                if (auto err = rows->beginRead(combined.get_token())) return *err;
                std::lock_guard lock(rows->mutex);
                const auto it = rows->rows.find(kind);
                if (it != rows->rows.end()) {
                    for (const auto& entry : it->second) {
                        if (entry.id == id) return bytesOf(entry.body);
                    }
                }
                return bytesOf("null");
            });
    }

    Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority) override {
        std::vector<std::string> wanted(ids.begin(), ids.end());
        return m_work->submit<Bytes>(
            priority, [session = m_session, rows = m_rows, kind, wanted = std::move(wanted)](std::stop_token stop) -> Result<Bytes> {
                if (auto denied = checkRow(*session, kind)) return *denied;
                std::stop_source combined;
                std::stop_callback c1(stop, [combined]() mutable { combined.request_stop(); });
                std::stop_callback c2(session->stop.get_token(), [combined]() mutable { combined.request_stop(); });
                if (auto err = rows->beginRead(combined.get_token())) return *err;
                std::lock_guard lock(rows->mutex);
                std::string json = "[";
                bool first = true;
                const auto it = rows->rows.find(kind);
                if (it != rows->rows.end()) {
                    for (const auto& id : wanted) {
                        for (const auto& entry : it->second) {
                            if (entry.id == id) {
                                if (!first) json += ',';
                                first = false;
                                json += entry.body;
                                break;
                            }
                        }
                    }
                }
                json += ']';
                return bytesOf(json);
            });
    }

    Op<Bytes> list(Kind kind, std::string query, Priority priority) override {
        ListOptions options;
        options.projectId = extractJsonString(query, "project_id");
        options.cursor = extractJsonString(query, "cursor");
        return m_work->submit<Bytes>(
            priority, [session = m_session, rows = m_rows, kind, options](std::stop_token stop) -> Result<Bytes> {
                auto page = runList(session, rows, kind, options, stop);
                if (!page) return page.error();
                return std::move(page).value().body;
            });
    }

    Op<RowPage> listPage(Kind kind, ListOptions options, Priority priority) override {
        return m_work->submit<RowPage>(
            priority, [session = m_session, rows = m_rows, kind, options = std::move(options)](std::stop_token stop) -> Result<RowPage> {
                return runList(session, rows, kind, options, stop);
            });
    }

    Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority) override {
        return m_work->submit<Bytes>(
            priority, [session = m_session, rows = m_rows, kind, id = std::string(id)](std::stop_token stop) -> Result<Bytes> {
                if (auto denied = checkDocument(*session, kind)) return *denied;
                std::stop_source combined;
                std::stop_callback c1(stop, [combined]() mutable { combined.request_stop(); });
                std::stop_callback c2(session->stop.get_token(), [combined]() mutable { combined.request_stop(); });
                if (auto err = rows->beginRead(combined.get_token())) return *err;
                std::lock_guard lock(rows->mutex);
                const auto found = rows->documents.find({kind, id});
                if (found == rows->documents.end()) return Error{Errc::NotFound, "document not found", id};
                return bytesOf(found->second);
            });
    }

    Subscription watch(Kind kind, std::shared_ptr<Receiver> on, std::function<void(const RowEvent&)> fn) override {
        auto watch = std::make_shared<Watch>(Watch{kind, {}, std::move(on), std::move(fn), m_session->stop.get_token()});
        auto lifetime = std::make_shared<std::shared_ptr<Watch>>(watch);
        watch->lifetime = lifetime;
        std::lock_guard lock(m_rows->mutex);
        m_rows->watches.push_back(watch);
        return Subscription(std::move(lifetime));
    }

    std::string_view backend() const noexcept override { return "fake"; }
    std::string_view instanceId() const noexcept override { return m_instance; }

    RowGrants grants() const override {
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

private:
    static std::optional<Error> checkRow(Session& session, Kind kind) {
        if (session.stop.stop_requested()) return nodetool::detail::cancelled();
        std::lock_guard lock(session.mutex);
        if (!listed(session.grants.readRows, kind)) {
            return Error{Errc::NotGranted, "row grant denied", "readRows"};
        }
        return {};
    }

    static std::optional<Error> checkDocument(Session& session, DocumentKind kind) {
        if (session.stop.stop_requested()) return nodetool::detail::cancelled();
        std::lock_guard lock(session.mutex);
        if (!listed(session.grants.readDocuments, kind)) {
            return Error{Errc::NotGranted, "document grant denied", "readDocuments"};
        }
        return {};
    }

    static Result<RowPage> runList(const std::shared_ptr<Session>& session,
                                   const std::shared_ptr<RowServer::State>& rows, Kind kind,
                                   const ListOptions& options, std::stop_token stop) {
        if (auto denied = checkRow(*session, kind)) return *denied;
        std::stop_source combined;
        std::stop_callback c1(stop, [combined]() mutable { combined.request_stop(); });
        std::stop_callback c2(session->stop.get_token(), [combined]() mutable { combined.request_stop(); });
        if (auto err = rows->beginRead(combined.get_token())) return *err;

        std::string projectFilter = options.projectId;
        if (projectFilter.empty() && !options.rawQueryJson.empty()) {
            projectFilter = extractJsonString(options.rawQueryJson, "project_id");
        }
        std::size_t startOffset = 0;
        if (!options.cursor.empty()) {
            try {
                startOffset = static_cast<std::size_t>(std::stoul(options.cursor));
            } catch (...) {
                startOffset = 0;
            }
        }

        std::vector<std::string> matched;
        {
            std::lock_guard lock(rows->mutex);
            const auto it = rows->rows.find(kind);
            if (it != rows->rows.end()) {
                for (const auto& entry : it->second) {
                    if (!projectFilter.empty() && entry.projectId != projectFilter) continue;
                    matched.push_back(entry.body);
                }
            }
        }
        const std::size_t begin = std::min(startOffset, matched.size());
        const std::size_t count = options.limit ? std::min<std::size_t>(*options.limit, matched.size() - begin)
                                                : (matched.size() - begin);
        const std::size_t end = begin + count;
        const bool hasMore = end < matched.size();
        const std::string nextCursor = hasMore ? std::to_string(end) : std::string{};

        std::string json = "{\"items\":[";
        for (std::size_t i = begin; i < end; ++i) {
            if (i > begin) json += ',';
            json += matched[i];
        }
        json += "]";
        if (hasMore) {
            json += ",\"next_cursor\":";
            json += quoteJson(nextCursor);
        }
        json += "}";
        return RowPage{bytesOf(json), nextCursor, hasMore};
    }

    // Jobs outlive this facade, so they hold these instead of this.
    std::shared_ptr<Session> m_session;
    std::shared_ptr<RowServer::State> m_rows;
    std::shared_ptr<Lane> m_work;
    const std::string m_instance;
};

} // namespace

std::unique_ptr<Rows> make(FakeOptions options, RowGrants grants) {
    if (!options.work) options.work = std::make_shared<Lane>(Lane::workThreads());
    if (!options.server) options.server = std::make_shared<RowServer>();
    auto session = std::make_shared<Session>(std::move(grants));
    return std::make_unique<FakeRows>(std::move(session), options.server->m_state, std::move(options.work),
                                      std::move(options.instanceId));
}

} // namespace nodetool::rows::fake
