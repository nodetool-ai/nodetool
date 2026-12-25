#include <nodetool/runs/local.h>

#include "hub.h"

#include <nodetool/host_lanes.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <set>
#include <system_error>
#include <vector>
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif
#endif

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
                Handler onMessage, std::string triggerEventJson = {}) override {
        if (!m_runner) return;
        m_runner->submit(std::move(jobId), std::move(workflowId), std::move(graphJson), std::move(paramsJson),
                         std::move(onMessage), std::move(triggerEventJson));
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
    std::function<bool(const std::string&)> assetLookup;
    bool allowAnyProject = false;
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
            if (!assetExists(assetDir, id) && !(assetLookup && assetLookup(id))) return false;
            std::lock_guard lock(mutex);
            localAssets.insert(id);
        }
        return true;
    }

    // Whether the engine runs `request` in this process: Personal's folder
    // (or any project when a local daemon manages project folders), a supported
    // graph, and local assets.
    bool admits(const Engine& engine, const RunRequest& request, RunGraph* out) const {
        if ((!allowAnyProject && !isPersonalProject(request.projectId)) || !engine.ready()) return false;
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
                const std::string triggerEvent = request.triggerEvent.empty() ? std::string{} : textOf(request.triggerEvent);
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
                        },
                        triggerEvent);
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

std::string trimAscii(std::string value) {
    auto isSpace = [](unsigned char c) { return std::isspace(c) != 0; };
    value.erase(value.begin(), std::find_if_not(value.begin(), value.end(), isSpace));
    value.erase(std::find_if_not(value.rbegin(), value.rend(), isSpace).base(), value.end());
    return value;
}

std::string environment(const char* name) {
#if defined(_WIN32)
    char* raw = nullptr;
    size_t len = 0;
    if (_dupenv_s(&raw, &len, name) != 0 || raw == nullptr) return {};
    const std::unique_ptr<char, decltype(&std::free)> owned(raw, &std::free);
    return trimAscii(std::string(owned.get()));
#else
    const char* value = std::getenv(name);  // NOLINT(concurrency-mt-unsafe): read once at backend setup
    return value ? trimAscii(std::string(value)) : std::string{};
#endif
}

std::filesystem::path selfExecutableDir() {
#if defined(_WIN32)
    std::wstring buf(32768, L'\0');
    const DWORD n = GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
    if (n == 0 || n >= buf.size()) return {};
    buf.resize(n);
    return std::filesystem::path(buf).parent_path();
#elif defined(__APPLE__)
    uint32_t size = 0;
    (void)_NSGetExecutablePath(nullptr, &size);
    if (size == 0) return {};
    std::string buf(size, '\0');
    if (_NSGetExecutablePath(buf.data(), &size) != 0) return {};
    return std::filesystem::path(buf.c_str()).parent_path();
#else
    std::error_code ec;
    const auto exe = std::filesystem::read_symlink("/proc/self/exe", ec);
    return ec ? std::filesystem::path{} : exe.parent_path();
#endif
}

std::filesystem::path defaultDataDir() {
    if (const std::string fromEnv = environment("NODETOOL_DATA_DIR"); !fromEnv.empty()) {
        return std::filesystem::path(fromEnv);
    }
#if defined(_WIN32)
    std::string base = environment("APPDATA");
    if (base.empty()) {
        std::string home = environment("USERPROFILE");
        if (home.empty()) home = environment("HOME");
        if (!home.empty()) base = (std::filesystem::path(home) / "AppData" / "Roaming").string();
    }
#else
    std::string base = environment("XDG_DATA_HOME");
    if (base.empty()) {
        if (const std::string home = environment("HOME"); !home.empty()) {
            base = (std::filesystem::path(home) / ".local" / "share").string();
        }
    }
#endif
    if (base.empty()) return {};
    return std::filesystem::path(base) / "nodetool";
}

std::string verifiedExecutable(const std::filesystem::path& candidate) {
    if (candidate.empty()) return {};
    std::error_code ec;
    const std::filesystem::path abs = std::filesystem::absolute(candidate, ec);
    if (ec) return {};
    const std::filesystem::path norm = abs.lexically_normal();
    if (!std::filesystem::is_regular_file(norm, ec) || ec) return {};
#ifndef _WIN32
    if (::access(norm.c_str(), X_OK) != 0) return {};
#endif
    return norm.string();
}

std::string findExecutableOnPath(const std::string& name) {
    const std::string pathEnv = environment("PATH");
    if (pathEnv.empty()) return {};
#if defined(_WIN32)
    constexpr char kPathSep = ';';
#else
    constexpr char kPathSep = ':';
#endif
    std::size_t start = 0;
    while (start <= pathEnv.size()) {
        const std::size_t sep = pathEnv.find(kPathSep, start);
        const std::string entry = trimAscii(
            sep == std::string::npos ? pathEnv.substr(start) : pathEnv.substr(start, sep - start));
        if (!entry.empty()) {
            const std::filesystem::path dir(entry);
            if (std::string found = verifiedExecutable(dir / name); !found.empty()) return found;
#if defined(_WIN32)
            if (!name.ends_with(".exe")) {
                if (std::string found = verifiedExecutable(dir / (name + ".exe")); !found.empty()) return found;
            }
#endif
        }
        if (sep == std::string::npos) break;
        start = sep + 1;
    }
    return {};
}

std::string discoverBlenderBinary(const std::filesystem::path& dataDir) {
    if (const std::string fromEnv = environment("BLENDER_PATH"); !fromEnv.empty()) {
        if (std::string found = verifiedExecutable(fromEnv); !found.empty()) return found;
    }
    if (!dataDir.empty()) {
#if defined(__APPLE__)
        const auto managed = dataDir / "blender" / "Blender.app" / "Contents" / "MacOS" / "Blender";
#elif defined(_WIN32)
        const auto managed = dataDir / "blender" / "blender.exe";
#else
        const auto managed = dataDir / "blender" / "blender";
#endif
        if (std::string found = verifiedExecutable(managed); !found.empty()) return found;
    }
    if (std::string found = findExecutableOnPath("blender"); !found.empty()) return found;
#if defined(__APPLE__)
    for (const char* p : {"/Applications/Blender.app/Contents/MacOS/Blender",
                          "/opt/homebrew/bin/blender",
                          "/usr/local/bin/blender"}) {
        if (std::string found = verifiedExecutable(p); !found.empty()) return found;
    }
    if (const std::string home = environment("HOME"); !home.empty()) {
        const auto userApp =
            std::filesystem::path(home) / "Applications" / "Blender.app" / "Contents" / "MacOS" / "Blender";
        if (std::string found = verifiedExecutable(userApp); !found.empty()) return found;
    }
#elif defined(_WIN32)
    for (const char* rootVar : {"ProgramFiles", "ProgramFiles(x86)"}) {
        const std::string root = environment(rootVar);
        if (root.empty()) continue;
        const std::filesystem::path base = std::filesystem::path(root) / "Blender Foundation";
        std::error_code ec;
        if (!std::filesystem::is_directory(base, ec) || ec) continue;
        std::vector<std::string> dirs;
        for (std::filesystem::directory_iterator it(base, ec), end; !ec && it != end; it.increment(ec)) {
            const std::string name = it->path().filename().string();
            if (name.starts_with("Blender")) dirs.push_back(name);
        }
        std::sort(dirs.rbegin(), dirs.rend());
        for (const auto& name : dirs) {
            if (std::string found = verifiedExecutable(base / name / "blender.exe"); !found.empty()) return found;
        }
    }
#else
    for (const char* p : {"/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender"}) {
        if (std::string found = verifiedExecutable(p); !found.empty()) return found;
    }
#endif
    return {};
}

std::string discoverYtDlpBinary(const std::filesystem::path& dataDir) {
    if (const std::string fromEnv = environment("YT_DLP_PATH"); !fromEnv.empty()) {
        if (std::string found = verifiedExecutable(fromEnv); !found.empty()) return found;
    }
    if (!dataDir.empty()) {
#if defined(_WIN32)
        const auto managed = dataDir / "yt-dlp" / "yt-dlp.exe";
#else
        const auto managed = dataDir / "yt-dlp" / "yt-dlp";
#endif
        if (std::string found = verifiedExecutable(managed); !found.empty()) return found;
    }
    if (std::string found = findExecutableOnPath("yt-dlp"); !found.empty()) return found;
#if defined(__APPLE__)
    for (const char* p : {"/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp", "/usr/bin/yt-dlp"}) {
        if (std::string found = verifiedExecutable(p); !found.empty()) return found;
    }
#elif defined(_WIN32)
    if (const std::string localAppData = environment("LOCALAPPDATA"); !localAppData.empty()) {
        const auto winget = std::filesystem::path(localAppData) / "Microsoft" / "WinGet" / "Links" / "yt-dlp.exe";
        if (std::string found = verifiedExecutable(winget); !found.empty()) return found;
    }
#else
    for (const char* p : {"/usr/local/bin/yt-dlp", "/usr/bin/yt-dlp", "/snap/bin/yt-dlp"}) {
        if (std::string found = verifiedExecutable(p); !found.empty()) return found;
    }
#endif
    return {};
}

std::string discoverTimelineBinary(const std::filesystem::path& bundleDir) {
    if (const std::string fromEnv = environment("NODETOOL_TIMELINE_BIN"); !fromEnv.empty()) {
        if (std::string found = verifiedExecutable(fromEnv); !found.empty()) return found;
    }
    for (const auto& dir : {selfExecutableDir(), bundleDir}) {
        if (dir.empty()) continue;
#if defined(_WIN32)
        if (std::string found = verifiedExecutable(dir / "nodetool-timeline.exe"); !found.empty()) return found;
#elif defined(__APPLE__)
        for (const auto& candidate :
             {dir / "nodetool-timeline",
              dir / ".." / "Helpers" / "nodetool-timeline",
              dir / "nodetool-timeline.app" / "Contents" / "MacOS" / "nodetool-timeline"}) {
            if (std::string found = verifiedExecutable(candidate); !found.empty()) return found;
        }
#else
        if (std::string found = verifiedExecutable(dir / "nodetool-timeline"); !found.empty()) return found;
#endif
    }
    return findExecutableOnPath("nodetool-timeline");
}

std::string discoverTessdataDir(const std::filesystem::path& dataDir, const std::filesystem::path& bundleDir) {
    auto hasTrainedData = [](const std::filesystem::path& dir) -> std::string {
        if (dir.empty()) return {};
        std::error_code ec;
        if (!std::filesystem::is_directory(dir, ec) || ec) return {};
        for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
            if (ec) break;
            if (entry.is_regular_file(ec) && entry.path().extension() == ".traineddata") {
                const auto canon = std::filesystem::weakly_canonical(dir, ec);
                return (ec || canon.empty()) ? dir.lexically_normal().string() : canon.string();
            }
        }
        return {};
    };
    if (const std::string env = environment("TESSDATA_PREFIX"); !env.empty()) {
        if (auto found = hasTrainedData(env); !found.empty()) return found;
        if (auto found = hasTrainedData(std::filesystem::path(env) / "tessdata"); !found.empty()) return found;
    }
    const std::vector<std::filesystem::path> candidates = {
        dataDir.empty() ? std::filesystem::path{} : dataDir / "tessdata",
        bundleDir.empty() ? std::filesystem::path{} : bundleDir / "tessdata",
        bundleDir.empty() ? std::filesystem::path{} : bundleDir / "guest.assets" / "tessdata",
#if defined(__APPLE__)
        std::filesystem::path("/opt/homebrew/share/tessdata"),
        std::filesystem::path("/usr/local/share/tessdata"),
#elif !defined(_WIN32)
        std::filesystem::path("/usr/share/tesseract-ocr/5/tessdata"),
        std::filesystem::path("/usr/share/tesseract-ocr/4.00/tessdata"),
        std::filesystem::path("/usr/share/tessdata"),
#endif
    };
    for (const auto& candidate : candidates) {
        if (auto found = hasTrainedData(candidate); !found.empty()) return found;
    }
    return {};
}

void populateExecHostOptions(gr::HostOptions& options, const std::filesystem::path& bundleDir) {
    const std::filesystem::path dataDir = defaultDataDir();
    if (options.packageAssetsDir.empty()) {
        if (const auto pkgAssets = findPackageAssetsDir(bundleDir); !pkgAssets.empty()) {
            options.packageAssetsDir = pkgAssets.string();
        }
    }
    if (options.context.ocrDataDirectory.empty()) {
        if (std::string tessdata = discoverTessdataDir(dataDir, bundleDir); !tessdata.empty()) {
            options.context.ocrDataDirectory = std::move(tessdata);
        }
    }
    if (std::string blender = discoverBlenderBinary(dataDir); !blender.empty()) {
        options.execPrograms.emplace("blender", std::move(blender));
    }
    if (std::string ytdlp = discoverYtDlpBinary(dataDir); !ytdlp.empty()) {
        options.execPrograms.emplace("yt-dlp", std::move(ytdlp));
    }
    if (std::string timeline = discoverTimelineBinary(bundleDir); !timeline.empty()) {
        options.execPrograms.emplace("nodetool-timeline", std::move(timeline));
    }
    if (options.execScratchDir.empty()) {
        std::error_code ec;
        std::filesystem::path scratch = !dataDir.empty() ? (dataDir / "scratch") : std::filesystem::path{};
        if (!scratch.empty() &&
            (std::filesystem::create_directories(scratch, ec), !ec || std::filesystem::is_directory(scratch, ec))) {
            options.execScratchDir = scratch.lexically_normal().string();
        } else {
            const auto tmp = std::filesystem::temp_directory_path(ec);
            if (!ec && !tmp.empty()) {
                const auto fallback = tmp / "nodetool-exec-scratch";
                if (std::filesystem::create_directories(fallback, ec), !ec || std::filesystem::is_directory(fallback, ec)) {
                    options.execScratchDir = fallback.lexically_normal().string();
                }
            }
        }
    }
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

std::filesystem::path findPackageAssetsDir(const std::filesystem::path& bundleDir) {
    const auto normalizeExistingDir = [](const std::filesystem::path& dir) -> std::filesystem::path {
        if (dir.empty()) return {};
        std::error_code ec;
        if (!std::filesystem::is_directory(dir, ec) || ec) return {};
        const auto canon = std::filesystem::weakly_canonical(dir, ec);
        return (ec || canon.empty()) ? dir.lexically_normal() : canon;
    };
    const auto hasPackageAssets = [&](const std::filesystem::path& dir) -> std::filesystem::path {
        const auto normalized = normalizeExistingDir(dir);
        if (normalized.empty()) return {};
        std::error_code ec;
        if ((std::filesystem::is_directory(normalized / "nodetool-base", ec) && !ec) ||
            (std::filesystem::is_regular_file(normalized / "nodetool-base.media.json", ec) && !ec)) {
            return normalized;
        }
        return {};
    };

    if (const std::string fromEnv = trimAscii(environment("NODETOOL_PACKAGE_ASSETS_DIR")); !fromEnv.empty()) {
        if (auto found = normalizeExistingDir(fromEnv); !found.empty()) return found;
    }
    if (const std::string examplesEnv = trimAscii(environment("NODETOOL_EXAMPLES_DIR")); !examplesEnv.empty()) {
        const std::filesystem::path examplesDir(examplesEnv);
        for (const auto& candidate :
             {examplesDir.parent_path() / "assets", examplesDir.parent_path().parent_path() / "assets"}) {
            if (auto found = hasPackageAssets(candidate); !found.empty()) return found;
        }
    }

    auto probeRepoAncestors = [&](std::filesystem::path probe) -> std::filesystem::path {
        for (int depth = 0; depth < 7 && !probe.empty(); ++depth) {
            if (auto found = hasPackageAssets(probe / "packages" / "base-nodes" / "nodetool" / "assets");
                !found.empty()) {
                return found;
            }
            const auto parent = probe.parent_path();
            if (parent == probe) break;
            probe = parent;
        }
        return {};
    };

    for (const auto& base : {bundleDir, selfExecutableDir()}) {
        if (base.empty()) continue;
        for (const auto& candidate :
             {base / "assets", base / ".." / "Resources" / "assets", base / ".." / "Resources" / "backend" / "assets",
              base / ".." / "share" / "nodetool" / "assets"}) {
            if (auto found = hasPackageAssets(candidate); !found.empty()) return found;
        }
        if (auto found = probeRepoAncestors(base); !found.empty()) return found;
    }

    std::error_code ec;
    const auto cwd = std::filesystem::current_path(ec);
    if (!ec && !cwd.empty()) {
        if (auto found = probeRepoAncestors(cwd); !found.empty()) return found;
    }
    return {};
}

std::shared_ptr<gr::GraphRunner> startRunner(const std::filesystem::path& bundle,
                                             const std::filesystem::path& workspaceDir,
                                             const std::filesystem::path& assetDir,
                                             std::function<std::string(gr::OutputImage)> imageSink,
                                             std::function<void(gr::HostOptions&)> configureHost) {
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
    // Allow public HTTPS fetches under nodetool_net's safeFetch SSRF policy.
    options.allowHttpFetch = true;
    options.allowMedia = true;
    options.mediaEncoders = {
        "libx264", "h264_videotoolbox", "h264_mf", "h264_vaapi",
        "libx265", "libvpx", "libvpx-vp9",
        "aac", "aac_at", "libmp3lame", "libopus", "libvorbis", "flac", "pcm_s16le", "pcm_f32le",
    };
    if (!workspaceDir.empty() && options.sqliteDirectory.empty()) {
        const auto dataDir = defaultDataDir();
        if (!dataDir.empty()) {
            const auto sqliteDir = dataDir / "sqlite";
            if ((std::filesystem::create_directories(sqliteDir, ec), !ec || std::filesystem::is_directory(sqliteDir, ec))) {
                options.sqliteDirectory = sqliteDir.lexically_normal().string();
            }
        }
    }
    populateExecHostOptions(options, bundle.parent_path());
    // One admission ledger per runner, so its host jobs share one set of process limits.
    options.admissionLedger = gr::newAdmissionLedger();
    if (configureHost) configureHost(options);
    if (options.allowHttpFetch) {
        (void)gr::installSafeHttpRequest(options);
    }
    // Shared: the runner's lanes and every backend over it hold it.
    return std::make_shared<gr::GraphRunner>(bundle.string(), std::move(options));
}

std::unique_ptr<Runs> make(LocalOptions options) {
    auto shared = std::make_shared<Shared>();
    shared->assetDir = std::move(options.assetDir);
    shared->assetLookup = std::move(options.assetLookup);
    shared->allowAnyProject = options.allowAnyProject;
    std::shared_ptr<Engine> engine = options.engine ? std::move(options.engine) : graphRunnerEngine(nullptr);
    auto work = options.work ? std::move(options.work) : std::make_shared<Lane>(1);
    return std::make_unique<LocalRuns>(std::move(shared), std::move(engine), std::move(work));
}

std::size_t finishHostJobs(std::chrono::steady_clock::time_point deadline) {
    const gr::HostShutdown lanes = gr::shutdownHostLanes(deadline);
    return lanes.status == gr::HostShutdownStatus::TimedOut && lanes.supervisor ? lanes.supervisor->liveThreads() : 0;
}

} // namespace nodetool::runs::local
