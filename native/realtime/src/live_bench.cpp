#include "nodetool/realtime/live_bench.h"

#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/render_loop.h"
#ifdef NT_LIVE_GPU
#include "live_bench_gpu.h"
#endif

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <set>
#include <stdexcept>
#include <thread>
#include <vector>

namespace nt::realtime {
namespace {
using namespace std::chrono_literals;
using Json = nlohmann::json;

std::filesystem::path pathFromUtf8(const std::string& value) {
    return std::filesystem::path(std::u8string(value.begin(), value.end()));
}

std::string readFile(const std::filesystem::path& path, std::uintmax_t limit) {
    const auto size = std::filesystem::file_size(path);
    if (size > limit) { throw std::runtime_error("File exceeds its size limit: " + path.string()); }
    std::ifstream stream(path, std::ios::binary);
    if (!stream) { throw std::runtime_error("Cannot open " + path.string()); }
    std::string text(static_cast<std::size_t>(size), '\0');
    stream.read(text.data(), static_cast<std::streamsize>(text.size()));
    if (!stream) { throw std::runtime_error("Cannot read " + path.string()); }
    return text;
}

enum class Profile { idle, busy, stall, gpu, swap };

Profile parseProfile(std::string_view name) {
    if (name == "idle") { return Profile::idle; }
    if (name == "busy") { return Profile::busy; }
    if (name == "stall") { return Profile::stall; }
    if (name == "gpu") { return Profile::gpu; }
    if (name == "swap") { return Profile::swap; }
    throw std::runtime_error("Unknown profile: " + std::string(name) + " (idle, busy, stall, gpu, swap)");
}

// Busy profile: one spinning thread per core. Each thread owns its counter
// and stops when `stop` is set. Joined by the destructor.
class BusyLoad {
public:
    explicit BusyLoad(bool enabled) {
        if (!enabled) { return; }
        const auto cores = std::max(1u, std::thread::hardware_concurrency());
        for (unsigned i = 0; i < cores; ++i) {
            m_threads.emplace_back([this] {
                volatile double value = 1.0;
                while (!m_stop.load(std::memory_order_relaxed)) {
                    for (int n = 0; n < 10000; ++n) { value = std::sqrt(value + 1.0); }
                }
            });
        }
    }
    ~BusyLoad() {
        m_stop.store(true, std::memory_order_relaxed);
        for (auto& thread : m_threads) { thread.join(); }
    }
    BusyLoad(const BusyLoad&) = delete;
    BusyLoad& operator=(const BusyLoad&) = delete;
    BusyLoad(BusyLoad&&) = delete;
    BusyLoad& operator=(BusyLoad&&) = delete;

private:
    std::atomic<bool> m_stop{false};
    std::vector<std::thread> m_threads;
};

// Headless paced render backend used when built without GPU support or with
// --null-gpu. Paces acquires on steady_clock at the target refresh period.
//
// Thread affinity: configure/acquire/renderAndSubmit/present/unconfigure on
// RenderLoop's render thread; poll() on RenderLoop's prepare/poll thread.
class PacedNullRenderBackend final : public RenderTargetBackend {
public:
    explicit PacedNullRenderBackend(double periodSeconds)
        : m_period(std::chrono::duration_cast<std::chrono::steady_clock::duration>(
              std::chrono::duration<double>(std::max(0.001, periodSeconds)))) {}

    bool configure(std::uint32_t, std::uint32_t, std::string*) override { return true; }

    AcquireStatus acquire(std::chrono::milliseconds) override {
        const auto now = std::chrono::steady_clock::now();
        if (!m_hasNext) {
            m_next = now + m_period;
            m_hasNext = true;
            return AcquireStatus::Optimal;
        }
        if (now < m_next) { std::this_thread::sleep_until(m_next); }
        m_next += m_period;
        const auto after = std::chrono::steady_clock::now();
        if (m_next + m_period < after) { m_next = after + m_period; }
        return AcquireStatus::Optimal;
    }

    bool renderAndSubmit(const RenderFrameContext&) override { return true; }
    void present() override {}
    void unconfigure() override {}
    void poll() override {}
    bool deviceLost() const override { return false; }
    std::string deviceLostReason() const override { return {}; }

private:
    std::chrono::steady_clock::duration m_period;
    std::chrono::steady_clock::time_point m_next{};
    bool m_hasNext = false;
};

struct BenchOptions {
    std::string profileName;
    Profile profile = Profile::idle;
    double seconds = 0.0;
    double fps = 60.0;
    bool nullAudio = false;
    bool nullGpu = false;
    std::string audioDevice;
};

struct Report {
    LiveStats stats;
    RenderStats renderStats;
    std::string adapterName;
    double targetFps = 60.0;
    std::uint64_t stalls = 0;
    std::uint64_t updates = 0;
    double seconds = 0.0;
};

Json toJson(const Report& report, std::string_view profile) {
    const auto& s = report.stats;
    const auto& r = report.renderStats;
    return {
        {"profile", profile},
        {"seconds", report.seconds},
        {"audio", {
            {"quanta", s.quanta},
            {"renderedQuanta", s.renderedQuanta},
            {"meanRenderMs", static_cast<double>(s.renderMeanNs) / 1e6},
            {"maxRenderMs", static_cast<double>(s.renderMaxNs) / 1e6},
            {"p999RenderMs", static_cast<double>(s.renderP999Ns) / 1e6},
            {"quantaOverBudget", s.quantaOverBudget},
            {"longestOverBudgetRun", s.longestOverBudgetRun},
            {"underruns", s.underruns},
            {"missingFrames", s.missingFrames},
            {"minRingFillFrames", s.minRingFillFrames},
            {"devicePeriodFrames", s.devicePeriodFrames},
            {"nonFiniteSamples", s.nonFiniteSamples},
            {"planSwaps", s.planSwaps},
        }},
        {"frames", {
            {"adapter", report.adapterName},
            {"targetFps", report.targetFps},
            {"framesRendered", r.framesRendered},
            {"missedRefreshes", r.missedRefreshes},
            {"visualClockCorrections", r.visualClockCorrections},
            {"meanIntervalMs", static_cast<double>(r.frameIntervalMeanNs) / 1e6},
            {"p999IntervalMs", static_cast<double>(r.frameIntervalP999Ns) / 1e6},
            {"maxIntervalMs", static_cast<double>(r.frameIntervalMaxNs) / 1e6},
            {"measuredRefreshPeriodMs", static_cast<double>(r.measuredRefreshPeriodNs) / 1e6},
            {"batchUnitsSubmitted", r.batchUnitsSubmitted},
            {"batchUnitsCompleted", r.batchUnitsCompleted},
            {"maxBatchesAheadOfFrame", r.maxBatchesAheadOfFrame},
            {"renderScale", r.renderScale},
            {"scaleStepDowns", r.scaleStepDowns},
            {"scaleStepUps", r.scaleStepUps},
            {"pollCycles", r.pollCycles},
            {"deviceLost", r.deviceLost},
        }},
        {"worker", {{"stalls", report.stalls}, {"planUpdates", report.updates}}},
    };
}

// Returns the budget misses, each naming the value and its limit.
std::vector<std::string> checkBudget(const Json& budget, const Report& report, Profile profile) {
    std::vector<std::string> misses;
    const auto& s = report.stats;
    const auto& r = report.renderStats;
    // The run must have measured what its profile names.
    if (s.renderedQuanta == 0) { misses.emplace_back("no quantum was rendered"); }
    if (r.framesRendered == 0) { misses.emplace_back("no frame was rendered"); }
    if (r.deviceLost) { misses.emplace_back("GPU device lost during bench"); }
    if (profile == Profile::stall && report.stalls == 0) { misses.emplace_back("no worker stall ran: use --seconds 2.5 or more"); }
    if (profile == Profile::swap && s.planSwaps < 2) { misses.emplace_back("no plan swap ran: use --seconds 1.5 or more"); }
    if (profile == Profile::gpu && r.batchUnitsCompleted == 0) { misses.emplace_back("no GPU batch unit completed"); }

    if (budget.contains("audio") && budget["audio"].is_object()) {
        const auto& audio = budget["audio"];
        if (audio.contains("underruns") && s.underruns > audio["underruns"].get<std::uint64_t>()) {
            misses.push_back("underruns " + std::to_string(s.underruns) + " > " + audio["underruns"].dump());
        }
        if (audio.contains("meanRenderMs")) {
            const double mean = static_cast<double>(s.renderMeanNs) / 1e6;
            if (mean > audio["meanRenderMs"].get<double>()) {
                misses.push_back("mean render time " + std::to_string(mean) + " ms > " + audio["meanRenderMs"].dump() + " ms");
            }
        }
        if (audio.contains("minRingFillPeriods")) {
            const double needed = audio["minRingFillPeriods"].get<double>() * static_cast<double>(s.devicePeriodFrames);
            if (s.minRingFillFrames < 0 || static_cast<double>(s.minRingFillFrames) < needed) {
                misses.push_back("minimum ring fill " + std::to_string(s.minRingFillFrames) + " frames < " + std::to_string(needed));
            }
        }
        if (audio.contains("nonFiniteSamples") && s.nonFiniteSamples > audio["nonFiniteSamples"].get<std::uint64_t>()) {
            misses.push_back("non-finite samples " + std::to_string(s.nonFiniteSamples));
        }
    }

    if (budget.contains("frames") && budget["frames"].is_object()) {
        const auto& frames = budget["frames"];
        if (frames.contains("maxMissedRefreshes") && r.missedRefreshes > frames["maxMissedRefreshes"].get<std::uint64_t>()) {
            misses.push_back("missed refreshes " + std::to_string(r.missedRefreshes) + " > " + frames["maxMissedRefreshes"].dump());
        }
        if (frames.contains("maxMeanIntervalMs")) {
            const double meanMs = static_cast<double>(r.frameIntervalMeanNs) / 1e6;
            if (meanMs > frames["maxMeanIntervalMs"].get<double>()) {
                misses.push_back("mean frame interval " + std::to_string(meanMs) + " ms > " + frames["maxMeanIntervalMs"].dump() + " ms");
            }
        }
        if (frames.contains("maxP999IntervalMs")) {
            const double p999Ms = static_cast<double>(r.frameIntervalP999Ns) / 1e6;
            if (p999Ms > frames["maxP999IntervalMs"].get<double>()) {
                misses.push_back("p99.9 frame interval " + std::to_string(p999Ms) + " ms > " + frames["maxP999IntervalMs"].dump() + " ms");
            }
        }
        if (frames.contains("maxBatchesAheadOfFrame") && r.maxBatchesAheadOfFrame > frames["maxBatchesAheadOfFrame"].get<std::uint64_t>()) {
            misses.push_back("max batches ahead of frame " + std::to_string(r.maxBatchesAheadOfFrame) + " > " +
                             frames["maxBatchesAheadOfFrame"].dump());
        }
    }
    return misses;
}

Report run(const std::string& planJson, const BenchOptions& opts) {
    auto plan = Json::parse(planJson);
    const unsigned sampleRate = plan.at("session").at("sampleRate").get<unsigned>();
    const auto width = std::max<std::uint32_t>(1u, plan.at("session").value("width", 320u));
    const auto height = std::max<std::uint32_t>(1u, plan.at("session").value("height", 180u));

    LiveConfig config;
    config.backend = opts.nullAudio ? audio::PlaybackDevice::Backend::Null : audio::PlaybackDevice::Backend::System;
    config.deviceName = opts.audioDevice;
    config.sampleRate = sampleRate;
    std::string error;
    auto session = LiveSession::open(config, &error);
    if (!session) { throw std::runtime_error("The live session did not open: " + error); }
    auto revision = plan.at("revision").get<std::uint64_t>();
    session->update(planJson);
    if (!session->waitForRevision(revision, 5s)) {
        const auto rejection = session->lastRejection();
        throw std::runtime_error(rejection ? rejection->node + "/" + rejection->reason + ": " + rejection->detail
                                           : std::string("The plan did not start"));
    }

    const double periodSeconds = 1.0 / opts.fps;
    std::string adapterName = "null";
    std::unique_ptr<RenderTargetBackend> renderBackend;
#ifdef NT_LIVE_GPU
    std::unique_ptr<LiveBenchGpuRig> gpuRig;
    if (!opts.nullGpu) {
        std::string gpuErr;
        gpuRig = LiveBenchGpuRig::open(&gpuErr);
        if (!gpuRig) {
            if (opts.profile == Profile::gpu) {
                throw std::runtime_error("The gpu profile could not open a WebGPU device: " + gpuErr);
            }
            // Fall back to paced null backend on non-gpu profiles if no adapter exists.
        } else {
            adapterName = gpuRig->adapterName().empty() ? std::string("wgpu") : gpuRig->adapterName();
            renderBackend = gpuRig->createBackend(width, height, periodSeconds, &gpuErr);
            if (!renderBackend) {
                throw std::runtime_error("Failed to create headless GPU render backend: " + gpuErr);
            }
        }
    }
#endif
    if (!renderBackend) {
        renderBackend = std::make_unique<PacedNullRenderBackend>(periodSeconds);
    }

    RenderLoopConfig renderCfg;
    renderCfg.modePeriodSeconds = periodSeconds;
    renderCfg.width = width;
    renderCfg.height = height;
    renderCfg.startPlaying = true;
    renderCfg.hasVolatilePass = true;
    renderCfg.submitGateCapacity = 8;
    renderCfg.pollInterval = std::chrono::microseconds{250};
    renderCfg.predictAudioSeconds = [sessionPtr = session.get()](double presentationSeconds) {
        return sessionPtr->predictAudioSeconds(presentationSeconds);
    };
    auto renderLoop = RenderLoop::open(std::move(renderBackend), renderCfg, &error);
    if (!renderLoop) { throw std::runtime_error("The live render loop did not open: " + error); }

    // GPU profile: continuous batch compute workload gated through SubmitGate
    // on the shared GPU device (design 9.2 rules 1-2, section 13).
    std::atomic<bool> stopBatch{false};
    auto gpuBatchesCompleted = std::make_shared<std::atomic<std::uint64_t>>(0);
    std::thread batchProducer;
    if (opts.profile == Profile::gpu) {
        batchProducer = std::thread([&, loopPtr = renderLoop.get()] {
            while (!stopBatch.load(std::memory_order_acquire)) {
#ifdef NT_LIVE_GPU
                if (gpuRig) {
                    if (!gpuRig->submitComputeBatch(*loopPtr, gpuBatchesCompleted)) { break; }
                    continue;
                }
#endif
                if (!loopPtr->submitBatch([loopPtr, gpuBatchesCompleted] {
                        loopPtr->batchDone();
                        gpuBatchesCompleted->fetch_add(1, std::memory_order_release);
                    })) {
                    break;
                }
                std::this_thread::sleep_for(2ms);
            }
        });
    }

    // The worker plays the runner worker: it writes the plan's first param
    // at 60 Hz, and the swap profile republishes the plan once a second.
    // The stall profile makes it sleep 500 ms every 5 s, from 2 s on.
    const BusyLoad busy(opts.profile == Profile::busy);
    Report report;
    report.adapterName = adapterName;
    report.targetFps = opts.fps;
    const bool hasParam = !plan.at("params").empty();
    const auto slot = hasParam ? plan["params"][0]["slot"].get<std::uint32_t>() : 0u;
    const double base = hasParam && plan["params"][0]["value"].is_number() ? plan["params"][0]["value"].get<double>() : 0.0;
    const auto start = std::chrono::steady_clock::now();
    const auto end = start + std::chrono::duration_cast<std::chrono::steady_clock::duration>(std::chrono::duration<double>(opts.seconds));
    auto nextStall = start + 2s;
    auto nextSwap = start + 1s;
    std::uint64_t tick = 0;
    for (auto now = start; now < end; now = std::chrono::steady_clock::now()) {
        if (opts.profile == Profile::stall && now >= nextStall) {
            std::this_thread::sleep_for(500ms);
            ++report.stalls;
            nextStall += 5s;
            continue;
        }
        if (opts.profile == Profile::swap && now >= nextSwap) {
            plan["revision"] = ++revision;
            session->update(plan.dump());
            ++report.updates;
            nextSwap += 1s;
        }
        if (hasParam) {
            const double lanes[1] = {base * (1.0 + 0.01 * static_cast<double>(tick % 2))};
            session->setParam(slot, lanes);
        }
        ++tick;
        std::this_thread::sleep_until(std::min(end, now + std::chrono::microseconds(16667)));
    }
    if (opts.profile == Profile::swap && report.updates > 0 && !session->waitForRevision(revision, 2s)) {
        stopBatch.store(true, std::memory_order_release);
        renderLoop->detachSurface();
        if (batchProducer.joinable()) { batchProducer.join(); }
#ifdef NT_LIVE_GPU
        if (gpuRig) { gpuRig->drain(); }
#endif
        throw std::runtime_error("The last swapped plan did not start");
    }

    stopBatch.store(true, std::memory_order_release);
    renderLoop->detachSurface();
    if (batchProducer.joinable()) { batchProducer.join(); }
#ifdef NT_LIVE_GPU
    if (gpuRig) { gpuRig->drain(); }
#endif
    report.seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    report.stats = session->stats();
    report.renderStats = renderLoop->stats();
    renderLoop.reset();
#ifdef NT_LIVE_GPU
    gpuRig.reset();
#endif
    return report;
}
} // namespace

int liveBenchMain(std::span<const std::string> arguments) {
    try {
        if (arguments.empty()) {
            std::cerr << "Usage: <runner> live bench plan.json --profile idle|busy|stall|gpu|swap --seconds S "
                         "[--fps N] [--null-audio] [--audio-device NAME] [--null-gpu] [--budget FILE] [--json FILE]\n";
            return 2;
        }
        BenchOptions opts;
        std::filesystem::path budgetPath;
        std::filesystem::path jsonPath;
        std::set<std::string_view> seen;
        for (std::size_t i = 1; i < arguments.size(); ++i) {
            const std::string_view flag(arguments[i]);
            if (!seen.insert(flag).second) { throw std::runtime_error("Repeated argument: " + std::string(flag)); }
            if (flag == "--null-audio") { opts.nullAudio = true; continue; }
            if (flag == "--null-gpu") { opts.nullGpu = true; continue; }
            if (flag != "--profile" && flag != "--seconds" && flag != "--fps" &&
                flag != "--audio-device" && flag != "--budget" && flag != "--json") {
                throw std::runtime_error("Unknown argument: " + std::string(flag));
            }
            if (++i >= arguments.size()) { throw std::runtime_error("Missing value: " + std::string(flag)); }
            if (flag == "--profile") { opts.profileName = arguments[i]; }
            if (flag == "--seconds") {
                std::size_t used = 0;
                opts.seconds = std::stod(arguments[i], &used);
                if (used != arguments[i].size() || !std::isfinite(opts.seconds) || opts.seconds <= 0 || opts.seconds > 3600) {
                    throw std::runtime_error("--seconds must be in (0, 3600]");
                }
            }
            if (flag == "--fps") {
                std::size_t used = 0;
                opts.fps = std::stod(arguments[i], &used);
                if (used != arguments[i].size() || !std::isfinite(opts.fps) || opts.fps <= 0 || opts.fps > 480) {
                    throw std::runtime_error("--fps must be in (0, 480]");
                }
            }
            if (flag == "--audio-device") { opts.audioDevice = arguments[i]; }
            if (flag == "--budget") { budgetPath = pathFromUtf8(arguments[i]); }
            if (flag == "--json") { jsonPath = pathFromUtf8(arguments[i]); }
        }
        if (opts.profileName.empty() || opts.seconds == 0) { throw std::runtime_error("--profile and --seconds are required"); }
        opts.profile = parseProfile(opts.profileName);
#ifndef NT_LIVE_GPU
        if (opts.profile == Profile::gpu && !opts.nullGpu) {
            std::cerr << "The gpu profile needs a GPU-enabled build (NT_REALTIME_OFFLINE_GPU=ON) or --null-gpu.\n";
            return 2;
        }
#endif
        Json budget;
        if (!budgetPath.empty()) { budget = Json::parse(readFile(budgetPath, std::uintmax_t{1024} * 1024)); }
        const auto report = run(readFile(pathFromUtf8(arguments[0]), 64ull * 1024 * 1024), opts);
        auto result = toJson(report, opts.profileName);
        std::vector<std::string> misses;
        if (!budgetPath.empty()) {
            misses = checkBudget(budget, report, opts.profile);
            result["budget"] = {{"file", budgetPath.string()}, {"misses", misses}};
        }
        if (!jsonPath.empty()) {
            std::ofstream out(jsonPath, std::ios::binary | std::ios::trunc);
            out << result.dump(2) << '\n';
            if (!out) { throw std::runtime_error("Cannot write " + jsonPath.string()); }
        }
        std::cout << result.dump(2) << '\n';
        for (const auto& miss : misses) { std::cerr << "budget miss: " << miss << '\n'; }
        return misses.empty() ? 0 : 1;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 2;
    }
}

} // namespace nt::realtime
