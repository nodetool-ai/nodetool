#include <nodetool/runs/fake.h>

#include "hub.h"

#include <atomic>
#include <map>
#include <mutex>
#include <optional>

namespace nodetool::runs::fake {

// Thread-safe. mutex guards every field except the hubs, which lock themselves.
struct RunServer::State {
    struct Job {
        std::string workflowId;
        double lastSeq = 0;
        bool terminal = false;
    };
    mutable std::mutex mutex;
    bool admits = true;
    std::optional<Errc> failStart;
    bool linkUp = true;
    bool stopped = false;
    std::map<std::string, Job> jobs;
    std::vector<std::string> order;
    std::vector<std::string> cancelled;
    std::vector<std::string> updates;
    std::vector<RunRequest> requests;
    detail::Hub<const RunEvent&> events;
    detail::Hub<LinkState, int> link;
};

namespace {

std::string field(const std::string& json, const std::string& key) {
    // The fake reads only flat string and number fields it wrote or the script gave.
    const auto at = json.find("\"" + key + "\"");
    if (at == std::string::npos) return {};
    auto colon = json.find(':', at);
    if (colon == std::string::npos) return {};
    ++colon;
    while (colon < json.size() && json[colon] == ' ') ++colon;
    if (colon < json.size() && json[colon] == '"') {
        const auto end = json.find('"', colon + 1);
        return end == std::string::npos ? std::string{} : json.substr(colon + 1, end - colon - 1);
    }
    auto end = colon;
    while (end < json.size() && json[end] != ',' && json[end] != '}') ++end;
    return json.substr(colon, end - colon);
}

bool settles(const std::string& status) {
    return status == "completed" || status == "failed" || status == "cancelled" || status == "finished" ||
           status == "error" || status == "timed_out";
}

// Thread-safe facade over the shared state and its work lane.
class FakeRuns final : public Runs {
public:
    FakeRuns(std::shared_ptr<RunServer::State> state, std::shared_ptr<Lane> work)
        : m_state(std::move(state)), m_work(std::move(work)) {}
    ~FakeRuns() override { (void)shutdown(std::chrono::steady_clock::now()); }
    FakeRuns(const FakeRuns&) = delete;
    FakeRuns& operator=(const FakeRuns&) = delete;

    bool admits(const RunRequest&) const override {
        std::lock_guard lock(m_state->mutex);
        return m_state->admits && !m_state->stopped;
    }

    Op<std::string> start(RunRequest request) override {
        return m_work->submit<std::string>(Priority::Interactive,
            [state = m_state, request = std::move(request)](std::stop_token) -> Result<std::string> {
                std::lock_guard lock(state->mutex);
                if (state->stopped) return detail::cancelledError();
                if (auto code = std::exchange(state->failStart, std::nullopt)) return Error{*code, "scripted start failure", {}};
                if (!state->linkUp) return Error{Errc::Offline, "Connect before running", {}};
                auto id = jobIdOf(request);
                state->jobs[id] = RunServer::State::Job{request.workflowId};
                state->order.push_back(id);
                state->requests.push_back(request);
                return id;
            });
    }

    Op<void> cancel(std::string jobId) override {
        return m_work->submit<void>(Priority::Interactive, [state = m_state, jobId = std::move(jobId)](std::stop_token) -> Result<void> {
            {
                std::lock_guard lock(state->mutex);
                if (state->stopped) return detail::cancelledError();
                const auto it = state->jobs.find(jobId);
                if (it == state->jobs.end() || it->second.terminal) return Error{Errc::NotFound, "Unknown job ID", jobId};
                it->second.terminal = true;
                state->cancelled.push_back(jobId);
            }
            state->events.publish(RunEvent{jobId, bytesOf(R"({"type":"job_update","status":"cancelled","job_id":")" + jobId + "\"}")});
            return {};
        });
    }

    Op<void> updateNode(std::string jobId, std::string nodeId, Bytes properties) override {
        return m_work->submit<void>(Priority::Interactive,
            [state = m_state, jobId = std::move(jobId), nodeId = std::move(nodeId), properties](std::stop_token) -> Result<void> {
                if (nodeId.empty() || properties.empty()) return Error{Errc::Invalid, "node id and properties are required", {}};
                std::lock_guard lock(state->mutex);
                if (state->stopped) return detail::cancelledError();
                const auto it = state->jobs.find(jobId);
                if (it == state->jobs.end() || it->second.terminal) return Error{Errc::NotFound, "Unknown job ID", jobId};
                if (!state->linkUp) return Error{Errc::Offline, "run socket is closed", {}};
                state->updates.push_back(jobId + "/" + nodeId + "=" + textOf(properties));
                return {};
            });
    }

    Subscription watch(std::shared_ptr<Receiver> on, std::function<void(const RunEvent&)> fn) override {
        return m_state->events.add(std::move(on), std::move(fn));
    }

    Subscription watchLink(std::shared_ptr<Receiver> on, std::function<void(LinkState, int)> fn) override {
        LinkState now;
        {
            std::lock_guard lock(m_state->mutex);
            now = m_state->linkUp ? LinkState::Ready : LinkState::Reconnecting;
        }
        return m_state->link.addWith(std::move(on), std::move(fn), now, now == LinkState::Ready ? 0 : 1);
    }

    std::string_view backend() const noexcept override { return "fake"; }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        {
            std::lock_guard lock(m_state->mutex);
            m_state->stopped = true;
        }
        m_state->events.stop();
        m_state->link.stop();
        return m_work->shutdown(deadline);
    }

private:
    std::shared_ptr<RunServer::State> m_state;
    // Shared: an external owner can retry shutdown after this facade is gone.
    std::shared_ptr<Lane> m_work;
};

} // namespace

RunServer::RunServer() : m_state(std::make_shared<State>()) {}
RunServer::~RunServer() = default;

void RunServer::setAdmits(bool admits) {
    std::lock_guard lock(m_state->mutex);
    m_state->admits = admits;
}

void RunServer::failNextStart(Errc code) {
    std::lock_guard lock(m_state->mutex);
    m_state->failStart = code;
}

void RunServer::emit(const std::string& jobId, std::string json) {
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopped) return;
        if (const auto it = m_state->jobs.find(jobId); it != m_state->jobs.end()) {
            auto& job = it->second;
            const auto seqText = field(json, "job_seq");
            const double seq = seqText.empty() ? 0 : std::stod(seqText);
            if (seq > 0 && seq <= job.lastSeq) return;
            if (seq > 0) job.lastSeq = seq;
            const auto type = field(json, "type");
            if ((type == "job_update" || type == "job_resumed") && settles(field(json, "status"))) job.terminal = true;
        }
    }
    m_state->events.publish(RunEvent{jobId, bytesOf(std::move(json))});
}

void RunServer::dropLink() {
    {
        std::lock_guard lock(m_state->mutex);
        m_state->linkUp = false;
    }
    m_state->link.publish(LinkState::Reconnecting, 1);
}

void RunServer::restoreLink() {
    std::vector<std::pair<std::string, double>> resumed;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->linkUp = true;
        for (const auto& [id, job] : m_state->jobs) {
            if (!job.terminal) resumed.emplace_back(id, job.lastSeq);
        }
    }
    m_state->link.publish(LinkState::Ready, 0);
    for (const auto& [id, seq] : resumed) {
        m_state->events.publish(RunEvent{id, bytesOf(R"({"type":"job_resumed","status":"running","job_id":")" + id +
                                                     R"(","last_seq":)" + std::to_string(static_cast<long long>(seq)) + "}")});
    }
}

std::vector<std::string> RunServer::jobs() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->order;
}
std::vector<std::string> RunServer::cancelled() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->cancelled;
}
std::vector<std::string> RunServer::updates() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->updates;
}
std::vector<RunRequest> RunServer::requests() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->requests;
}

std::unique_ptr<Runs> make(FakeOptions options) {
    auto work = options.work ? std::move(options.work) : std::make_shared<Lane>(1);
    auto server = options.server ? std::move(options.server) : std::make_shared<RunServer>();
    return std::make_unique<FakeRuns>(server->m_state, std::move(work));
}

} // namespace nodetool::runs::fake
