#include <nodetool/runs/server.h>

#include "hub.h"

#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>
#include <nodetool/runs/msgpack.h>
#include <nodetool/session/change_feed.h>

#include <nlohmann/json.hpp>

#include <condition_variable>
#include <deque>
#include <map>
#include <mutex>
#include <optional>
#include <random>
#include <thread>

namespace nodetool::runs::server {
namespace {

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;

bool settles(const std::string& status) {
    return status == "completed" || status == "failed" || status == "cancelled" || status == "finished" ||
           status == "error" || status == "timed_out";
}

std::string text(const Json& obj, const char* key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    return it != obj.end() && it->is_string() ? it->get<std::string>() : std::string{};
}

std::string text2(const Json& obj, const char* snake, const char* camel) {
    auto value = text(obj, snake);
    return value.empty() ? text(obj, camel) : value;
}

// The /ws URL of `baseUrl`, and whether a bearer token may go over it: https, or loopback.
struct Endpoint {
    std::string url;
    bool allowAuth = false;
};

std::optional<Endpoint> endpointOf(std::string_view baseUrl) {
    const std::string origin = nodetool::net::originOf(baseUrl);
    std::string_view rest;
    bool https = false;
    if (origin.starts_with("https://")) { https = true; rest = std::string_view(origin).substr(8); }
    else if (origin.starts_with("http://")) { rest = std::string_view(origin).substr(7); }
    else return std::nullopt;
    if (rest.empty()) return std::nullopt;
    std::string host(rest);
    if (host.starts_with('[')) host = host.substr(1, host.find(']') - 1);
    else if (const auto colon = host.rfind(':'); colon != std::string::npos) host = host.substr(0, colon);
    const bool loopback = nodetool::net::isLoopbackIpLiteral(host) || host == "localhost";
    return Endpoint{(https ? "wss://" : "ws://") + std::string(rest) + "/ws", https || loopback};
}

// Whether the JSON text nests at most `limit` arrays and objects. Text frames
// skip decodeMsgPack's depth limit, and dump() and the receivers recurse.
bool nestsWithin(std::string_view json, int limit) {
    int depth = 0;
    bool quoted = false;
    for (std::size_t i = 0; i < json.size(); ++i) {
        const char c = json[i];
        if (quoted) {
            if (c == '\\') ++i;
            else if (c == '"') quoted = false;
        } else if (c == '"') {
            quoted = true;
        } else if (c == '[' || c == '{') {
            if (++depth > limit) return false;
        } else if (c == ']' || c == '}') {
            --depth;
        }
    }
    return true;
}

// The most jobs that keep their record after they settle. A late frame of a pruned job still arrives.
constexpr std::size_t kSettledJobs = 256;

// The change feed event of a resource_change frame, as node-editor's forwardResourceChange builds it.
std::optional<nodetool::session::ResourceChangeEvent> changeOf(const Json& event) {
    nodetool::session::ResourceChangeEvent change;
    const auto kind = text(event, "event");
    if (kind == "created") change.event = nodetool::session::EventKind::Created;
    else if (kind == "updated") change.event = nodetool::session::EventKind::Updated;
    else if (kind == "deleted") change.event = nodetool::session::EventKind::Deleted;
    else return std::nullopt;
    change.resourceType = text(event, "resource_type");
    for (auto& c : change.resourceType) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    if (change.resourceType.empty()) return std::nullopt;
    const Json resource = event.contains("resource") && event["resource"].is_object() ? event["resource"] : Json::object();
    change.id = text(resource, "id");
    change.updatedAt = text2(resource, "updated_at", "updatedAt");
    change.projectId = text2(resource, "project_id", "projectId");
    if (change.projectId.empty()) change.projectId = text2(event, "project_id", "projectId");
    const auto schema = [](const Json& obj, int fallback) {
        for (const char* key : {"schema_version", "schemaVersion"}) {
            if (obj.contains(key)) return obj[key].is_number() ? obj[key].get<int>() : fallback;
        }
        return fallback;
    };
    change.schemaVersion = schema(event, schema(resource, 0));
    change.writerInstance = text2(event, "writer_instance", "writerInstance");
    if (event.contains("ops") && event["ops"].is_array() && !event["ops"].empty()) change.ops = bytesOf(event["ops"].dump());
    return change;
}

// Thread-safe. mutex guards every field below it except the hubs and the generator
// input, and cv wakes the supervisor. Socket handlers, lane jobs and the supervisor
// thread share it; handlers hold it weakly.
struct State : std::enable_shared_from_this<State> {
    std::string baseUrl;
    std::string token;
    std::string userId;
    std::optional<Endpoint> endpoint;
    ReconnectPolicy policy;
    // Shared with the embedder's other domains; the caller owns its shutdown.
    std::shared_ptr<nodetool::session::ServerSession> session;
    std::shared_ptr<nodetool::net::Client> client;

    struct Job {
        std::string workflowId;
        double lastSeq = 0;
        bool terminal = false;
        // run_job is queued on the socket. A cancel before that waits for it.
        bool sent = false;
        bool cancelWanted = false;
    };

    std::mutex mutex;
    std::condition_variable cv;
    // Shared: the WebSocket handle is used outside the mutex by senders while a
    // reconnect may replace it.
    std::shared_ptr<nodetool::net::WebSocket> ws;   // guarded by mutex
    std::uint64_t generation = 0;                  // guarded by mutex: the current socket
    std::uint64_t closedGeneration = 0;            // guarded by mutex: the last socket whose close was handled
    bool connected = false;                        // guarded by mutex
    bool opening = false;                          // guarded by mutex
    bool stopping = false;                         // guarded by mutex
    bool gaveUp = false;                           // guarded by mutex
    bool wasOpen = false;                          // guarded by mutex: a socket opened before
    bool supervisorDone = false;                   // guarded by mutex: the supervisor thread returned
    int attempt = 0;                               // guarded by mutex
    std::optional<Clock::time_point> retryAt;      // guarded by mutex
    std::string openProject;                       // guarded by mutex
    std::map<std::string, Job> jobs;               // guarded by mutex
    std::deque<std::string> settled;               // guarded by mutex: settled jobs, oldest first
    std::optional<Clock::time_point> stopDeadline; // guarded by mutex: the deadline shutdown() was given
    std::mt19937 random{std::random_device{}()};   // guarded by mutex
    LinkState linkState = LinkState::Connecting;   // guarded by mutex
    int linkAttempt = 0;                           // guarded by mutex

    detail::Hub<const RunEvent&> events;
    detail::Hub<LinkState, int> link;
    // Orders link publications with watchLink's initial state, so a new watcher
    // sees every state after the one it starts from. Taken without mutex held.
    std::mutex linkOrder;
    LinkState publishedState = LinkState::Connecting;  // guarded by linkOrder
    int publishedAttempt = 0;                          // guarded by linkOrder

    nodetool::session::ResourceChangeFeed* feed() const { return session ? &session->changeFeed() : nullptr; }

    void setLink(std::unique_lock<std::mutex>& lock, LinkState state, int n) {
        linkState = state;
        linkAttempt = n;
        lock.unlock();
        {
            std::lock_guard order(linkOrder);
            publishedState = state;
            publishedAttempt = n;
            link.publish(state, n);
        }
        lock.lock();
    }

    static Result<Bytes> frame(const std::string& command, Json data) {
        return encodeMsgPack(Json{{"type", command}, {"command", command}, {"data", std::move(data)}}.dump());
    }

    Result<void> send(const std::shared_ptr<nodetool::net::WebSocket>& socket, const Result<Bytes>& bytes) {
        if (!bytes) return bytes.error();
        if (!socket) return Error{Errc::Offline, "Connect before sending a run command", {}};
        return socket->sendBinary(bytes.value());
    }

    // How long a replaced socket may take to close: 500 ms, or less once shutdown() set a deadline.
    Clock::time_point closeDeadline() {
        std::lock_guard lock(mutex);
        const auto soon = Clock::now() + std::chrono::milliseconds(500);
        return stopDeadline && *stopDeadline < soon ? *stopDeadline : soon;
    }

    void markSettled(const std::string& id) {
        settled.push_back(id);
        while (settled.size() > kSettledJobs) {
            jobs.erase(settled.front());
            settled.pop_front();
        }
    }

    static Json openProjectData(const std::string& projectId) {
        return Json{{"project_id", isPersonalProject(projectId) ? std::string("default") : projectId}};
    }

    // Supervisor thread or reconnectNow caller. Opens a new socket, replacing the old one.
    void connect() {
        std::shared_ptr<nodetool::net::WebSocket> old;
        std::uint64_t gen = 0;
        nodetool::net::WsRequest request;
        {
            std::unique_lock lock(mutex);
            if (stopping || connected || opening || !endpoint) return;
            opening = true;
            retryAt.reset();
            gen = ++generation;
            old = std::exchange(ws, nullptr);
            request.url = endpoint->url;
            request.maxMessageBytes = std::size_t{32} * 1024 * 1024;
            request.headers.push_back({"x-nodetool-client", "native-runs/0.1.0"});
            if (!token.empty() && endpoint->allowAuth) request.headers.push_back({"Authorization", "Bearer " + token});
            if (linkState != LinkState::Reconnecting) setLink(lock, LinkState::Connecting, 0);
            if (stopping) {
                opening = false;
                lock.unlock();
                if (old) (void)old->shutdown(closeDeadline());
                return;
            }
        }
        if (old) (void)old->shutdown(closeDeadline());
        std::weak_ptr<State> weak = weak_from_this();
        nodetool::net::WsHandlers handlers;
        handlers.onOpen = [weak, gen](const nodetool::net::ResponseHead&) { if (auto s = weak.lock()) s->opened(gen); };
        handlers.onMessage = [weak, gen](nodetool::net::WsMessage message) { if (auto s = weak.lock()) s->received(gen, std::move(message)); };
        handlers.onClose = [weak, gen](std::uint16_t code, std::string) { if (auto s = weak.lock()) s->closed(gen, code); };
        handlers.onError = [weak, gen](Error) { if (auto s = weak.lock()) s->closed(gen, 0); };
        auto socket = std::make_shared<nodetool::net::WebSocket>(
            client ? client->connectWebSocket(std::move(request), std::move(handlers))
                   : nodetool::net::WebSocket::connect(std::move(request), std::move(handlers)));
        std::shared_ptr<nodetool::net::WebSocket> discard;
        {
            std::lock_guard lock(mutex);
            if (gen == generation && !stopping) ws = socket;
            else discard = socket;
        }
        cv.notify_all();
        if (discard) (void)discard->shutdown(closeDeadline());
    }

    // Socket thread. Sends set_open_project and reconnect_job for every run still in flight.
    void opened(std::uint64_t gen) {
        std::vector<Result<Bytes>> frames;
        std::shared_ptr<nodetool::net::WebSocket> socket;
        std::string project;
        bool resync = false;
        {
            std::unique_lock lock(mutex);
            // The handler can run before connect() stored the handle.
            cv.wait(lock, [&] { return ws || gen != generation || stopping; });
            if (gen != generation || stopping) return;
            connected = true;
            opening = false;
            attempt = 0;
            gaveUp = false;
            resync = std::exchange(wasOpen, true);
            socket = ws;
            project = openProject;
            frames.push_back(frame("set_open_project", openProjectData(project)));
            for (const auto& [id, job] : jobs) {
                // Like resumeInFlightJobs on the web, only runs still in flight resume.
                if (job.terminal) continue;
                frames.push_back(frame("reconnect_job", Json{{"workflow_id", job.workflowId}, {"last_seq", job.lastSeq}, {"job_id", id}}));
            }
            setLink(lock, LinkState::Ready, 0);
        }
        // Changes missed while the socket was closed reach the feed's watchers as a
        // resync. The first open missed nothing, and the watchers load on their own.
        if (auto* f = feed(); f && resync) f->deliverResync();
        for (const auto& bytes : frames) (void)send(socket, bytes);
        // A setOpenProject() between the snapshot and the send above may have gone out
        // first: the last frame must name the project open now.
        while (true) {
            {
                std::lock_guard lock(mutex);
                if (gen != generation || stopping || !connected || openProject == project) return;
                project = openProject;
            }
            (void)send(socket, frame("set_open_project", openProjectData(project)));
        }
    }

    // Socket thread. Decodes MsgPack to JSON here, so receivers get one format from both backends.
    void received(std::uint64_t gen, nodetool::net::WsMessage message) {
        std::shared_ptr<nodetool::net::WebSocket> socket;
        {
            std::lock_guard lock(mutex);
            if (gen != generation || stopping) return;
            socket = ws;
        }
        std::string json;
        if (message.kind == nodetool::net::WsFrameKind::Binary) {
            auto decoded = decodeMsgPack(message.payload.view());
            if (!decoded) return;
            json = std::move(decoded).value();
        } else {
            json = textOf(message.payload);
            if (!nestsWithin(json, 64)) return;
        }
        Json event = Json::parse(json, nullptr, false);
        if (!event.is_object()) return;
        const auto type = text(event, "type");
        if (type == "ping") {
            (void)send(socket, encodeMsgPack(R"({"type":"pong"})"));
            return;
        }
        if (type == "resource_resync") {
            if (auto* f = feed()) f->deliverResync();
        } else if (type == "resource_change") {
            if (auto* f = feed()) {
                if (auto change = changeOf(event)) f->deliver(std::move(*change));
            }
        }
        const auto id = text(event, "job_id");
        if (!id.empty()) {
            std::lock_guard lock(mutex);
            if (const auto it = jobs.find(id); it != jobs.end()) {
                auto& job = it->second;
                const double seq = event.contains("job_seq") && event["job_seq"].is_number() ? event["job_seq"].get<double>() : 0;
                // A replayed frame the run already delivered.
                if (seq > 0 && seq <= job.lastSeq) return;
                if (seq > 0) job.lastSeq = seq;
                const auto status = text(event, "status");
                const bool lifecycle = type == "job_update" || type == "job_resumed";
                const bool awaitingReplay = type == "job_resumed" && status == "finished" &&
                                            event.contains("replay_count") && event["replay_count"].is_number() &&
                                            event["replay_count"].get<double>() > 0;
                if ((lifecycle && settles(status) && !awaitingReplay) || (type == "job_resumed" && status == "unknown") ||
                    (type == "error" && text(event, "node_id").empty())) {
                    // markSettled() may evict this record, so it comes last.
                    if (!job.terminal) {
                        job.terminal = true;
                        markSettled(id);
                    }
                }
            }
        }
        events.publish(RunEvent{id, bytesOf(std::move(json))});
    }

    // Socket thread. Source: handleClose and shouldReconnect in web/src/lib/websocket/WebSocketManager.ts.
    // Every close the caller did not ask for retries.
    void closed(std::uint64_t gen, std::uint16_t code) {
        std::unique_lock lock(mutex);
        if (gen != generation || closedGeneration == gen || stopping) return;
        closedGeneration = gen;
        // A close code belongs to this attempt only when the socket opened.
        const bool wasOpen = connected;
        connected = false;
        opening = false;
        if ((wasOpen && ReconnectPolicy::terminalCloseCode(code)) || !policy.allows(attempt)) {
            gaveUp = true;
            setLink(lock, LinkState::Down, attempt);
            return;
        }
        std::uniform_real_distribution<double> unit(0.0, 1.0);
        double jitter = 0;
        if (policy.jitter) {
            // The embedder's function runs unlocked: it may call back into this backend.
            lock.unlock();
            jitter = policy.jitter();
            lock.lock();
            if (gen != generation || stopping) return;
        } else {
            jitter = unit(random);
        }
        const int delay = policy.delayMs(attempt, jitter);
        ++attempt;
        retryAt = Clock::now() + std::chrono::milliseconds(delay);
        setLink(lock, LinkState::Reconnecting, attempt);
        cv.notify_all();
    }

    // Supervisor thread: opens the first socket, then each scheduled retry.
    void supervise(std::stop_token stop) {
        connect();
        std::unique_lock lock(mutex);
        while (!stopping && !stop.stop_requested()) {
            if (retryAt) {
                const auto at = *retryAt;
                if (cv.wait_until(lock, at, [&] { return stopping || !retryAt || *retryAt != at; })) continue;
                if (stopping || !retryAt || Clock::now() < *retryAt) continue;
                lock.unlock();
                connect();
                lock.lock();
            } else {
                cv.wait(lock, [&] { return stopping || retryAt.has_value(); });
            }
        }
    }
};

// Thread-safe facade. Owns the state's supervisor thread and work lane.
class ServerRuns final : public Runs {
public:
    ServerRuns(std::shared_ptr<State> state, std::shared_ptr<Lane> work) : m_state(std::move(state)), m_work(std::move(work)) {
        m_supervisor = std::jthread([state = m_state](std::stop_token stop) {
            state->supervise(stop);
            {
                std::lock_guard lock(state->mutex);
                state->supervisorDone = true;
            }
            state->cv.notify_all();
        });
    }
    ~ServerRuns() override { (void)shutdown(Clock::now() + std::chrono::milliseconds(500)); }
    ServerRuns(const ServerRuns&) = delete;
    ServerRuns& operator=(const ServerRuns&) = delete;

    State& state() { return *m_state; }

    bool admits(const RunRequest&) const override {
        std::lock_guard lock(m_state->mutex);
        return m_state->connected && !m_state->stopping;
    }

    Op<std::string> start(RunRequest request) override {
        return m_work->submit<std::string>(Priority::Interactive, [state = m_state, request = std::move(request)](std::stop_token) -> Result<std::string> {
            auto graph = runGraph(request.graph.view());
            if (!graph) return graph.error();
            Json params = request.params.empty() ? Json::object() : Json::parse(textOf(request.params), nullptr, false);
            if (!params.is_object()) return Error{Errc::Invalid, "run params must be a JSON object", {}};
            auto id = jobIdOf(request);
            Json data{{"type", "run_job_request"},
                      {"job_id", id},
                      {"workflow_id", request.workflowId},
                      {"job_name", graph.value().name},
                      {"job_type", "workflow"},
                      {"execution_strategy", "threaded"},
                      {"api_url", state->baseUrl},
                      {"user_id", state->userId},
                      {"params", std::move(params)},
                      {"explicit_types", false},
                      {"concurrent", true},
                      {"settings", Json::parse(graph.value().settings)},
                      {"graph", Json::parse(graph.value().graph)}};
            // A request with a graph names its project itself, because the server
            // reads the workflow row only for a request without one.
            if (!isPersonalProject(request.projectId)) data["project_id"] = request.projectId;
            if (!request.triggerEvent.empty()) {
                Json triggerEvent = Json::parse(textOf(request.triggerEvent), nullptr, false);
                if (!triggerEvent.is_object()) {
                    return Error{Errc::Invalid, "trigger_event must be a JSON object", {}};
                }
                data["trigger_event"] = std::move(triggerEvent);
            }
            // The token goes where the handshake's Authorization header goes: https or loopback.
            if (state->endpoint && state->endpoint->allowAuth) data["auth_token"] = state->token;
            auto bytes = State::frame("run_job", std::move(data));
            std::shared_ptr<nodetool::net::WebSocket> socket;
            {
                std::lock_guard lock(state->mutex);
                if (state->stopping) return detail::cancelledError();
                if (!state->connected) return Error{Errc::Offline, "Connect before running", {}};
                socket = state->ws;
                // A reused job ID starts a new record, so the old record's settled entry goes.
                std::erase(state->settled, id);
                state->jobs[id] = State::Job{request.workflowId};
            }
            if (auto sent = state->send(socket, bytes); !sent) {
                // A send error queues nothing, so the run never left: forget it.
                std::lock_guard lock(state->mutex);
                state->jobs.erase(id);
                return Error{sent.error().code, "The run was not sent: " + sent.error().message, {}};
            }
            bool cancelWanted = false;
            {
                std::lock_guard lock(state->mutex);
                if (const auto it = state->jobs.find(id); it != state->jobs.end()) {
                    it->second.sent = true;
                    cancelWanted = std::exchange(it->second.cancelWanted, false);
                }
            }
            // A Stop that came before run_job was queued follows it now.
            if (cancelWanted) (void)cancelNow(*state, id);
            return id;
        });
    }

    // A known job cancels on the calling thread: sendBinary only queues the frame, and a
    // start() on the lane must not delay it. An unknown job may still wait on the lane
    // for its start(), so its cancel queues behind it.
    Op<void> cancel(std::string jobId) override {
        {
            std::lock_guard lock(m_state->mutex);
            if (!m_state->stopping && !m_state->jobs.contains(jobId)) {
                return m_work->submit<void>(Priority::Interactive, [state = m_state, jobId = std::move(jobId)](std::stop_token) {
                    return cancelNow(*state, jobId);
                });
            }
        }
        return detail::ready<void>(cancelNow(*m_state, jobId));
    }

    static Result<void> cancelNow(State& state, const std::string& jobId) {
        std::shared_ptr<nodetool::net::WebSocket> socket;
        std::string workflowId;
        {
            std::lock_guard lock(state.mutex);
            if (state.stopping) return detail::cancelledError();
            const auto it = state.jobs.find(jobId);
            if (it == state.jobs.end() || it->second.terminal) return Error{Errc::NotFound, "Unknown job ID", jobId};
            // start() sends this cancel once its run_job is queued.
            if (!it->second.sent) {
                it->second.cancelWanted = true;
                return {};
            }
            if (!state.connected) return Error{Errc::Offline, "Connect before sending a run command", {}};
            workflowId = it->second.workflowId;
            socket = state.ws;
        }
        return state.send(socket, State::frame("cancel_job", Json{{"job_id", jobId}, {"workflow_id", workflowId}}));
    }

    Op<void> updateNode(std::string jobId, std::string nodeId, Bytes properties) override {
        return m_work->submit<void>(Priority::Interactive,
            [state = m_state, jobId = std::move(jobId), nodeId = std::move(nodeId), properties](std::stop_token) -> Result<void> {
                Json props = properties.empty() ? Json() : Json::parse(textOf(properties), nullptr, false);
                if (nodeId.empty() || !props.is_object() || props.empty()) return Error{Errc::Invalid, "node id and properties are required", {}};
                std::shared_ptr<nodetool::net::WebSocket> socket;
                std::string workflowId;
                {
                    std::lock_guard lock(state->mutex);
                    if (state->stopping) return detail::cancelledError();
                    const auto it = state->jobs.find(jobId);
                    if (it == state->jobs.end() || it->second.terminal) return Error{Errc::NotFound, "Unknown job ID", jobId};
                    // A change that cannot reach the server stays in the document for the next run.
                    if (!state->connected) return Error{Errc::Offline, "run socket is closed", {}};
                    workflowId = it->second.workflowId;
                    socket = state->ws;
                }
                return state->send(socket, State::frame("update_node_properties",
                    Json{{"job_id", jobId}, {"workflow_id", workflowId}, {"node_id", nodeId}, {"properties", std::move(props)}}));
            });
    }

    Subscription watch(std::shared_ptr<Receiver> on, std::function<void(const RunEvent&)> fn) override {
        return m_state->events.add(std::move(on), std::move(fn));
    }

    Subscription watchLink(std::shared_ptr<Receiver> on, std::function<void(LinkState, int)> fn) override {
        // Under linkOrder, no publication falls between the state read and the registration,
        // and the initial state is posted before any later one.
        std::lock_guard order(m_state->linkOrder);
        return m_state->link.addWith(std::move(on), std::move(fn), m_state->publishedState, m_state->publishedAttempt);
    }

    std::string_view backend() const noexcept override { return "server"; }

    // Concurrent calls run one at a time; a later one returns the first outcome.
    ShutdownStatus shutdown(Clock::time_point deadline) override {
        std::lock_guard once(m_shutdown);
        std::shared_ptr<nodetool::net::WebSocket> socket;
        {
            std::lock_guard lock(m_state->mutex);
            if (m_done) return m_status;
            m_state->stopping = true;
            m_state->stopDeadline = deadline;
            socket = std::exchange(m_state->ws, nullptr);
            m_state->cv.notify_all();
        }
        m_state->events.stop();
        m_state->link.stop();
        auto status = ShutdownStatus::Complete;
        if (m_supervisor.joinable()) {
            m_supervisor.request_stop();
            // The supervisor may be closing a stalled socket: wait for it only until the deadline.
            std::unique_lock lock(m_state->mutex);
            if (m_state->cv.wait_until(lock, deadline, [&] { return m_state->supervisorDone; })) {
                lock.unlock();
                m_supervisor.join();
            } else {
                lock.unlock();
                // It holds the state, so it ends on its own, after the closing socket's own deadline.
                m_supervisor.detach();
                status = ShutdownStatus::TimedOut;
            }
        }
        if (socket && socket->shutdown(deadline) == ShutdownStatus::TimedOut) status = ShutdownStatus::TimedOut;
        if (m_work->shutdown(deadline) == ShutdownStatus::TimedOut) status = ShutdownStatus::TimedOut;
        std::lock_guard lock(m_state->mutex);
        m_done = true;
        m_status = status;
        return status;
    }

    void setOpenProject(std::string projectId) {
        if (auto* f = m_state->feed()) f->setOpenProject(projectId);
        std::shared_ptr<nodetool::net::WebSocket> socket;
        {
            std::lock_guard lock(m_state->mutex);
            if (projectId == m_state->openProject) return;
            m_state->openProject = projectId;
            if (!m_state->connected) return;
            socket = m_state->ws;
        }
        (void)m_state->send(socket, State::frame("set_open_project", State::openProjectData(projectId)));
    }

    Op<void> resumeRuns() {
        return m_work->submit<void>(Priority::Interactive, [state = m_state](std::stop_token) -> Result<void> {
            std::vector<Result<Bytes>> frames;
            std::shared_ptr<nodetool::net::WebSocket> socket;
            {
                std::lock_guard lock(state->mutex);
                if (state->stopping) return detail::cancelledError();
                if (!state->connected) return Error{Errc::Offline, "run socket is closed", {}};
                socket = state->ws;
                for (const auto& [id, job] : state->jobs) {
                    if (job.terminal) continue;
                    frames.push_back(State::frame("reconnect_job", Json{{"workflow_id", job.workflowId}, {"last_seq", job.lastSeq}, {"job_id", id}}));
                }
            }
            for (const auto& bytes : frames) {
                if (auto sent = state->send(socket, bytes); !sent) return sent.error();
            }
            return {};
        });
    }

    void reconnectNow() {
        {
            std::lock_guard lock(m_state->mutex);
            if (m_state->stopping || m_state->connected || m_state->opening) return;
            // The web's retryNow counts the attempt it starts. A backend that gave up starts from the first.
            m_state->attempt = m_state->gaveUp ? 0 : 1;
            m_state->gaveUp = false;
            m_state->retryAt = Clock::now();
            m_state->cv.notify_all();
        }
    }

private:
    // Shared with lane jobs, socket handlers (weakly) and the supervisor thread.
    std::shared_ptr<State> m_state;
    // Shared: an external owner can retry shutdown after this facade is gone.
    std::shared_ptr<Lane> m_work;
    std::jthread m_supervisor;
    std::mutex m_shutdown;  // serializes shutdown()
    bool m_done = false;                                 // guarded by m_state->mutex
    ShutdownStatus m_status = ShutdownStatus::Complete;  // guarded by m_state->mutex
};

} // namespace

Result<std::unique_ptr<Runs>> open(ServerOptions options) {
    auto state = std::make_shared<State>();
    if (options.session) {
        state->baseUrl = options.session->baseUrl();
        state->token = options.session->token();
        state->client = options.session->client();
        state->session = std::move(options.session);
        // The run socket is the feed's source, as in the editor. Refused when the
        // feed already runs its own socket; then the feed keeps it.
        (void)state->session->changeFeed().useExternalSource();
    } else {
        state->baseUrl = std::move(options.baseUrl);
        state->token = std::move(options.token);
    }
    state->endpoint = endpointOf(state->baseUrl);
    if (!state->endpoint) return Error{Errc::Invalid, "server URL must be http or https", state->baseUrl};
    state->userId = std::move(options.userId);
    state->policy = std::move(options.policy);
    auto work = options.work ? std::move(options.work) : std::make_shared<Lane>(1);
    return std::unique_ptr<Runs>(std::make_unique<ServerRuns>(std::move(state), std::move(work)));
}

void setOpenProject(Runs& runs, std::string projectId) {
    if (auto* server = dynamic_cast<ServerRuns*>(&runs)) server->setOpenProject(std::move(projectId));
}

void reconnectNow(Runs& runs) {
    if (auto* server = dynamic_cast<ServerRuns*>(&runs)) server->reconnectNow();
}

Op<void> resumeRuns(Runs& runs) {
    if (auto* server = dynamic_cast<ServerRuns*>(&runs)) return server->resumeRuns();
    Completion<void> done;
    auto op = done.operation();
    done.complete(Error{Errc::Unsupported, "not a server run backend", {}});
    return op;
}

} // namespace nodetool::runs::server
