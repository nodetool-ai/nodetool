#include <nodetool/runs/local.h>

#include "hub.h"

#include <nodetool/host_lanes.h>

#include <nlohmann/json.hpp>

#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <set>
#include <system_error>

namespace nodetool::runs::local {
namespace {

using Json = nlohmann::json;

// Thread-safe: gr::GraphRunner is thread-safe. The adapter shares the runner
// with its lanes and with other backends in the process.
class GraphRunnerEngine final : public Engine {
public:
    explicit GraphRunnerEngine(std::shared_ptr<gr::GraphRunner> runner) : m_runner(std::move(runner)) {}
    bool ready() const override { return m_runner && m_runner->ready(); }
    bool canRun(const std::string& graphJson) const override { return m_runner && m_runner->canRun(graphJson); }
    void submit(std::string jobId, std::string workflowId, std::string graphJson, std::string paramsJson,
                Handler onMessage) override {
        if (!m_runner) return;
        m_runner->submit(std::move(jobId), std::move(workflowId), std::move(graphJson), std::move(paramsJson),
                         std::move(onMessage));
    }
    bool cancel(const std::string& jobId) override { return m_runner && m_runner->cancel(jobId); }
    bool updateNodeProperties(const std::string& jobId, const std::string& nodeId,
                              const std::string& propertiesJson) override {
        return m_runner && m_runner->updateNodeProperties(jobId, nodeId, propertiesJson);
    }

private:
    std::shared_ptr<gr::GraphRunner> m_runner;
};

// The asset ids a node value names, through asset://<id> URIs and asset_id keys, at any depth.
void collectAssetIds(const Json& value, std::set<std::string>& ids) {
    if (value.is_string()) {
        const auto& text = value.get_ref<const std::string&>();
        if (!text.starts_with("asset://")) return;
        auto id = text.substr(8);
        id = id.substr(0, id.find_first_of("/?#"));
        id = id.substr(0, id.find('.'));
        if (!id.empty()) ids.insert(id);
    } else if (value.is_array()) {
        for (const auto& item : value) collectAssetIds(item, ids);
    } else if (value.is_object()) {
        for (auto it = value.begin(); it != value.end(); ++it) {
            if (it.key() == "asset_id" && it->is_string() && !it->get_ref<const std::string&>().empty()) {
                ids.insert(it->get<std::string>());
            } else {
                collectAssetIds(*it, ids);
            }
        }
    }
}

bool assetExists(const std::filesystem::path& root, const std::string& id) {
    for (const auto& dir : {root / "1", root}) {
        std::error_code ec;
        if (std::filesystem::is_regular_file(dir / id, ec)) return true;
        for (std::filesystem::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
            const auto name = it->path().filename().string();
            if (name.size() > id.size() && name.starts_with(id) && name[id.size()] == '.' && it->is_regular_file(ec)) {
                return true;
            }
        }
    }
    return false;
}

// Thread-safe. mutex guards jobs, the asset cache and stopped. Runner callbacks
// reach it through a weak reference, so none reaches a destroyed backend. It holds
// no engine: a callback that ends up with the last reference must not destroy the
// runner on the runner's own worker thread.
struct Shared {
    std::filesystem::path assetDir;
    mutable std::mutex mutex;
    std::condition_variable_any finished;
    std::set<std::string> active;               // guarded by mutex: jobs before their last message
    std::set<std::string> submitting;           // guarded by mutex: active jobs before engine->submit() returns
    std::set<std::string> cancelWanted;         // guarded by mutex: Stops that came while submitting
    mutable std::set<std::string> localAssets;  // guarded by mutex: a found file stays found
    bool stopped = false;                       // guarded by mutex
    detail::Hub<const RunEvent&> events;
    detail::Hub<LinkState, int> link;

    bool assetsAreLocal(const std::string& graphJson) const {
        if (assetDir.empty()) return true;
        const Json graph = Json::parse(graphJson, nullptr, false);
        std::set<std::string> ids;
        if (graph.is_object() && graph.contains("nodes") && graph["nodes"].is_array()) {
            for (const auto& node : graph["nodes"]) {
                if (node.is_object() && node.contains("data")) collectAssetIds(node["data"], ids);
            }
        }
        for (const auto& id : ids) {
            {
                std::lock_guard lock(mutex);
                if (localAssets.contains(id)) continue;
            }
            if (!assetExists(assetDir, id)) return false;
            std::lock_guard lock(mutex);
            localAssets.insert(id);
        }
        return true;
    }

    // Whether the engine runs `request` in this process: Personal's folder,
    // a supported graph, and local assets.
    bool admits(const Engine& engine, const RunRequest& request, RunGraph* out) const {
        if (!isPersonalProject(request.projectId) || !engine.ready()) return false;
        auto graph = runGraph(request.graph.view());
        if (!graph) return false;
        if (!engine.canRun(graph.value().graph) || !assetsAreLocal(graph.value().graph)) return false;
        if (out) *out = std::move(graph).value();
        return true;
    }
};

// The runner's message with job_id and workflow_id stamped, as the server relay
// stamps every message of a job. The kernel stream carries them only on job and edge updates.
std::string stamp(const std::string& message, const std::string& jobId, const std::string& workflowId) {
    Json event = Json::parse(message, nullptr, false);
    if (!event.is_object()) return message;
    if (!event.contains("job_id")) event["job_id"] = jobId;
    if (!event.contains("workflow_id")) event["workflow_id"] = workflowId;
    return event.dump();
}

// Thread-safe facade. Owns the shared state with runner callbacks, which hold it weakly.
class LocalRuns final : public Runs {
public:
    LocalRuns(std::shared_ptr<Shared> shared, std::shared_ptr<Engine> engine, std::shared_ptr<Lane> work)
        : m_shared(std::move(shared)), m_engine(std::move(engine)), m_work(std::move(work)) {}
    ~LocalRuns() override {
        // A destructor must not throw. shutdown reports its own failures, so an exception here means a lock or an
        // allocation failed.
        try {
            (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        } catch (const std::exception& e) {
            std::fprintf(stderr, "nodetool_runs: local shutdown failed: %s\n", e.what());
        } catch (...) {
            std::fputs("nodetool_runs: local shutdown failed\n", stderr);
        }
    }
    LocalRuns(const LocalRuns&) = delete;
    LocalRuns& operator=(const LocalRuns&) = delete;

    bool admits(const RunRequest& request) const override {
        {
            std::lock_guard lock(m_shared->mutex);
            if (m_shared->stopped) return false;
        }
        return m_shared->admits(*m_engine, request, nullptr);
    }

    Op<std::string> start(RunRequest request) override {
        return m_work->submit<std::string>(Priority::Interactive,
            [shared = m_shared, engine = m_engine, request = std::move(request)](std::stop_token) -> Result<std::string> {
                {
                    std::lock_guard lock(shared->mutex);
                    if (shared->stopped) return detail::cancelledError();
                }
                RunGraph graph;
                if (!shared->admits(*engine, request, &graph)) {
                    return Error{Errc::Unsupported, "This workflow cannot run in this process", {}};
                }
                auto id = jobIdOf(request);
                {
                    // A shutdown that began during admits() cancels nothing it cannot see.
                    std::lock_guard lock(shared->mutex);
                    if (shared->stopped) return detail::cancelledError();
                    shared->active.insert(id);
                    shared->submitting.insert(id);
                }
                const std::string params = request.params.empty() ? std::string("{}") : textOf(request.params);
                std::weak_ptr<Shared> weak = shared;
                const auto untrack = [&shared, &id] {
                    {
                        std::lock_guard lock(shared->mutex);
                        shared->active.erase(id);
                        shared->submitting.erase(id);
                        shared->cancelWanted.erase(id);
                    }
                    shared->finished.notify_all();
                };
                try {
                    engine->submit(id, request.workflowId, std::move(graph.graph), params,
                        [weak, id, workflowId = request.workflowId](const std::string& message, bool last) {
                            auto target = weak.lock();
                            if (!target) return;
                            target->events.publish(RunEvent{id, bytesOf(stamp(message, id, workflowId))});
                            if (!last) return;
                            {
                                std::lock_guard lock(target->mutex);
                                target->active.erase(id);
                            }
                            target->finished.notify_all();
                        });
                } catch (const std::exception& e) {
                    untrack();
                    return Error{Errc::Internal, std::string("The runner refused the run: ") + e.what(), id};
                } catch (...) {
                    untrack();
                    return Error{Errc::Internal, "The runner refused the run", id};
                }
                bool cancel = false;
                {
                    std::lock_guard lock(shared->mutex);
                    shared->submitting.erase(id);
                    cancel = shared->cancelWanted.erase(id) > 0;
                }
                // A Stop that came before the engine knew the job cancels it now.
                if (cancel) (void)engine->cancel(id);
                return id;
            });
    }

    // A known job cancels on the calling thread: Engine::cancel is thread-safe, and a
    // start() on the lane must not delay it. An unknown job may still wait on the lane
    // for its start(), so its cancel queues behind it.
    Op<void> cancel(std::string jobId) override {
        {
            std::lock_guard lock(m_shared->mutex);
            if (m_shared->stopped) return detail::ready<void>(detail::cancelledError());
            if (!m_shared->active.contains(jobId)) return queuedCancel(std::move(jobId));
            // start() cancels the job once engine->submit() returns.
            if (m_shared->submitting.contains(jobId)) {
                m_shared->cancelWanted.insert(jobId);
                return detail::ready<void>(Result<void>{});
            }
        }
        // The lock ends before cancel(): the engine delivers the job's last message inside it.
        return detail::ready<void>(cancelNow(*m_engine, jobId));
    }

private:
    static Result<void> cancelNow(Engine& engine, const std::string& jobId) {
        if (!engine.cancel(jobId)) return Error{Errc::NotFound, "Unknown job ID", jobId};
        return {};
    }

    Op<void> queuedCancel(std::string jobId) {
        return m_work->submit<void>(Priority::Interactive, [shared = m_shared, engine = m_engine, jobId = std::move(jobId)](std::stop_token) -> Result<void> {
            {
                std::lock_guard lock(shared->mutex);
                if (shared->stopped) return detail::cancelledError();
                if (!shared->active.contains(jobId)) return Error{Errc::NotFound, "Unknown job ID", jobId};
            }
            return cancelNow(*engine, jobId);
        });
    }

public:
    Op<void> updateNode(std::string jobId, std::string nodeId, Bytes properties) override {
        return m_work->submit<void>(Priority::Interactive,
            [shared = m_shared, engine = m_engine, jobId = std::move(jobId), nodeId = std::move(nodeId), properties](std::stop_token) -> Result<void> {
                if (nodeId.empty() || properties.empty()) return Error{Errc::Invalid, "node id and properties are required", {}};
                {
                    std::lock_guard lock(shared->mutex);
                    if (shared->stopped) return detail::cancelledError();
                    if (!shared->active.contains(jobId)) return Error{Errc::NotFound, "Unknown job ID", jobId};
                }
                if (!engine->updateNodeProperties(jobId, nodeId, textOf(properties))) {
                    return Error{Errc::NotFound, "The run took no live change", jobId};
                }
                return {};
            });
    }

    Subscription watch(std::shared_ptr<Receiver> on, std::function<void(const RunEvent&)> fn) override {
        return m_shared->events.add(std::move(on), std::move(fn));
    }

    // In-process runs need no link: always Ready.
    Subscription watchLink(std::shared_ptr<Receiver> on, std::function<void(LinkState, int)> fn) override {
        return m_shared->link.addWith(std::move(on), std::move(fn), LinkState::Ready, 0);
    }

    std::string_view backend() const noexcept override { return "local"; }

    // Cancels every active job and waits for each job's last message until `deadline`.
    // The editor passes now + 2 s; TimedOut then leads it to std::quick_exit.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        std::set<std::string> active;
        {
            std::lock_guard lock(m_shared->mutex);
            if (m_done) return m_status;
            m_shared->stopped = true;
            active = m_shared->active;
        }
        for (const auto& id : active) (void)m_engine->cancel(id);
        auto status = m_work->shutdown(deadline);
        {
            std::unique_lock lock(m_shared->mutex);
            if (!m_shared->finished.wait_until(lock, deadline, [&] { return m_shared->active.empty(); })) {
                status = ShutdownStatus::TimedOut;
            }
            m_done = true;
            m_status = status;
        }
        m_shared->events.stop();
        m_shared->link.stop();
        return status;
    }

private:
    // Shared with lane jobs; runner callbacks hold it weakly.
    std::shared_ptr<Shared> m_shared;
    // Shared with lane jobs, which use it while a call runs. Released on the
    // owning thread, never from a runner callback.
    std::shared_ptr<Engine> m_engine;
    // Shared: an external owner can retry shutdown after this facade is gone.
    std::shared_ptr<Lane> m_work;
    bool m_done = false;                               // guarded by m_shared->mutex
    ShutdownStatus m_status = ShutdownStatus::Complete;  // guarded by m_shared->mutex
};

std::string environment(const char* name) {
    const char* value = std::getenv(name);  // NOLINT(concurrency-mt-unsafe): read once at backend setup
    return value ? std::string(value) : std::string{};
}

} // namespace

std::unique_ptr<Engine> graphRunnerEngine(std::shared_ptr<gr::GraphRunner> runner) {
    return std::make_unique<GraphRunnerEngine>(std::move(runner));
}

std::filesystem::path findGuestBundle(const std::filesystem::path& explicitPath,
                                      const std::filesystem::path& executableDir) {
    if (environment("NODETOOL_LOCAL_RUNNER") == "0") return {};
    std::error_code ec;
    const auto existing = [&](const std::filesystem::path& p) { return !p.empty() && std::filesystem::exists(p, ec); };
    if (!explicitPath.empty()) return existing(explicitPath) ? explicitPath : std::filesystem::path{};
    if (const auto variable = environment("NODETOOL_GUEST_BUNDLE"); !variable.empty()) {
        return existing(variable) ? std::filesystem::path(variable) : std::filesystem::path{};
    }
    if (executableDir.empty()) return {};
    for (const char* name : {"guest.bin", "guest.js"}) {
        if (existing(executableDir / name)) return executableDir / name;
    }
    return {};
}

std::shared_ptr<gr::GraphRunner> startRunner(const std::filesystem::path& bundle,
                                             const std::filesystem::path& workspaceDir,
                                             const std::filesystem::path& assetDir,
                                             std::function<std::string(gr::OutputImage)> imageSink) {
    std::error_code ec;
    if (bundle.empty() || !std::filesystem::exists(bundle, ec)) return {};
    gr::HostOptions options;
    if (!workspaceDir.empty() && (std::filesystem::create_directories(workspaceDir, ec), !ec || std::filesystem::is_directory(workspaceDir))) {
        options.workspaceDir = workspaceDir.string();
    }
    if (!assetDir.empty() && (std::filesystem::create_directories(assetDir, ec), !ec || std::filesystem::is_directory(assetDir))) {
        options.assetDir = assetDir.string();
    }
    // Runs act as the local user, so asset://<id> resolves to its key <user>/<id>.<ext>.
    options.context.userId = "1";
    // Write the node type snapshot when missing or older than the bundle, so
    // daemon-mode editors have the catalog without a separate compile step.
    const std::filesystem::path assetsDir = gr::defaultBundleAssetsDir(bundle.string());
    if (!assetsDir.empty() && std::filesystem::is_directory(assetsDir, ec)) {
        const std::filesystem::path snapshot = assetsDir / "types.json";
        bool writeSnapshot = !std::filesystem::exists(snapshot, ec);
        if (!writeSnapshot) {
            std::error_code bundleEc;
            std::error_code snapEc;
            const auto bundleTime = std::filesystem::last_write_time(bundle, bundleEc);
            const auto snapTime = std::filesystem::last_write_time(snapshot, snapEc);
            if (!bundleEc && !snapEc && bundleTime > snapTime) {
                std::filesystem::remove(snapshot, ec);
                writeSnapshot = true;
            }
        }
        options.writeTypeSnapshot = writeSnapshot;
    }
    options.gpu.enabled = true;
    // Image outputs stay in this process as pixels, behind the URI the sink returns.
    options.gpu.outputImages = std::move(imageSink);
    options.allowMedia = true;
    options.mediaEncoders = {"libx264", "aac", "libmp3lame", "libopus"};
    // One admission ledger per runner, so its host jobs share one set of process limits.
    options.admissionLedger = gr::newAdmissionLedger();
    // Shared: the runner's lanes and every backend over it hold it.
    return std::make_shared<gr::GraphRunner>(bundle.string(), std::move(options));
}

std::unique_ptr<Runs> make(LocalOptions options) {
    auto shared = std::make_shared<Shared>();
    shared->assetDir = std::move(options.assetDir);
    std::shared_ptr<Engine> engine = options.engine ? std::move(options.engine) : graphRunnerEngine(nullptr);
    auto work = options.work ? std::move(options.work) : std::make_shared<Lane>(1);
    return std::make_unique<LocalRuns>(std::move(shared), std::move(engine), std::move(work));
}

std::size_t finishHostJobs(std::chrono::steady_clock::time_point deadline) {
    const gr::HostShutdown lanes = gr::shutdownHostLanes(deadline);
    return lanes.status == gr::HostShutdownStatus::TimedOut && lanes.supervisor ? lanes.supervisor->liveThreads() : 0;
}

} // namespace nodetool::runs::local
