#pragma once

#include <nodetool/graph_runner.h>
#include <nodetool/runs/runs.h>

#include <chrono>
#include <cstddef>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>


namespace nodetool::runs::local {

// The engine a local backend submits to. Thread-safe. The GraphRunner adapter
// forwards to gr::GraphRunner; tests script their own engine.
class Engine {
public:
    // One message as JSON. Called on the engine's worker thread. `last` is true
    // on the job's final message.
    using Handler = std::function<void(const std::string& message, bool last)>;
    virtual ~Engine() = default;
    virtual bool ready() const = 0;
    virtual bool canRun(const std::string& graphJson) const = 0;
    virtual void submit(std::string jobId, std::string workflowId, std::string graphJson,
                        std::string paramsJson, Handler onMessage,
                        std::string triggerEventJson = {}) = 0;
    virtual bool cancel(const std::string& jobId) = 0;
    virtual bool updateNodeProperties(const std::string& jobId, const std::string& nodeId,
                                      const std::string& propertiesJson) = 0;
};

// Shares `runner`: the runner's lanes hold it while a native job finishes, and one
// loaded guest serves every window of the process.
std::unique_ptr<Engine> graphRunnerEngine(std::shared_ptr<gr::GraphRunner> runner);

// The guest bundle for in-process runs: `explicitPath`, then NODETOOL_GUEST_BUNDLE,
// then guest.bin or guest.js in `executableDir`. Empty when none exists or
// NODETOOL_LOCAL_RUNNER is 0. Port of node-editor's guestBundlePath.
std::filesystem::path findGuestBundle(const std::filesystem::path& explicitPath,
                                      const std::filesystem::path& executableDir);

// The shipped or checkout package assets root (`<dir>/<pkg>/<path>`):
// NODETOOL_PACKAGE_ASSETS_DIR, NODETOOL_EXAMPLES_DIR's sibling assets folder,
// packaged assets next to `bundleDir` or the executable, or a checkout's
// `packages/base-nodes/nodetool/assets`. Empty when none is found.
std::filesystem::path findPackageAssetsDir(const std::filesystem::path& bundleDir = {});

// Starts a runner on `bundle` with the editor's host options: GPU on, media on,
// the media nodes' encoders, a fresh admission ledger, the local user "1".
// `imageSink` takes the pixels of image outputs and returns the URI that run
// messages carry. Null when the bundle is missing.
std::shared_ptr<gr::GraphRunner> startRunner(const std::filesystem::path& bundle,
                                             const std::filesystem::path& workspaceDir,
                                             const std::filesystem::path& assetDir,
                                             std::function<std::string(gr::OutputImage)> imageSink,
                                             std::function<void(gr::HostOptions&)> configureHost = {});

// Value options.
struct LocalOptions {
    std::unique_ptr<Engine> engine;
    // The local asset store. When set, a run whose nodes name an asset missing
    // here is not admitted unless `assetLookup` resolves it. Assets live at
    // <assetDir>/1/<id>.<ext> or <assetDir>/<id>.<ext>.
    std::filesystem::path assetDir;
    // Optional fallback resolver (e.g. daemon assets.localPath) for project-folder
    // assets that live outside `assetDir`.
    std::function<bool(const std::string& assetId)> assetLookup;
    // True when a local daemon owns project folders so pure-local graphs inside
    // named projects can run without a remote server.
    bool allowAnyProject = false;
    std::shared_ptr<Lane> work;
};

std::unique_ptr<Runs> make(LocalOptions options);

// Gives native host jobs of local runs until `deadline` to finish. They run on
// the graph runner's process lanes, which outlive every runner. Call it once,
// after every local backend and runner is gone. Returns how many lane threads
// still ran a job at the deadline. While any does, the caller must not run
// static destructors and should end the process with std::quick_exit.
std::size_t finishHostJobs(std::chrono::steady_clock::time_point deadline);

} // namespace nodetool::runs::local
