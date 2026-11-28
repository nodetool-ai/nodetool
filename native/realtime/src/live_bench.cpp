#include "nodetool/realtime/live_bench.h"

#include "nodetool/realtime/live_session.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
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

struct Report {
    LiveStats stats;
    std::uint64_t stalls = 0;
    std::uint64_t updates = 0;
    double seconds = 0;
};

Json toJson(const Report& report, std::string_view profile) {
    const auto& s = report.stats;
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
        // The live session has no render thread yet (WP14), so no frames run.
        {"frames", nullptr},
        {"worker", {{"stalls", report.stalls}, {"planUpdates", report.updates}}},
    };
}

// Returns the budget misses, each naming the value and its limit.
std::vector<std::string> checkBudget(const Json& budget, const Report& report, Profile profile) {
    std::vector<std::string> misses;
    const auto& s = report.stats;
    const auto& audio = budget.at("audio");
    // The run must have measured what its profile names.
    if (s.renderedQuanta == 0) { misses.emplace_back("no quantum was rendered"); }
    if (profile == Profile::stall && report.stalls == 0) { misses.emplace_back("no worker stall ran: use --seconds 2.5 or more"); }
    if (profile == Profile::swap && s.planSwaps < 2) { misses.emplace_back("no plan swap ran: use --seconds 1.5 or more"); }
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
    return misses;
}

Report run(const std::string& planJson, Profile profile, double seconds, bool nullAudio) {
    auto plan = Json::parse(planJson);
    LiveConfig config;
    config.backend = nullAudio ? audio::PlaybackDevice::Backend::Null : audio::PlaybackDevice::Backend::System;
    config.sampleRate = plan.at("session").at("sampleRate").get<unsigned>();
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

    // The worker plays the runner worker: it writes the plan's first param
    // at 60 Hz, and the swap profile republishes the plan once a second.
    // The stall profile makes it sleep 500 ms every 5 s, from 2 s on.
    const BusyLoad busy(profile == Profile::busy);
    Report report;
    const bool hasParam = !plan.at("params").empty();
    const auto slot = hasParam ? plan["params"][0]["slot"].get<std::uint32_t>() : 0u;
    const double base = hasParam && plan["params"][0]["value"].is_number() ? plan["params"][0]["value"].get<double>() : 0.0;
    const auto start = std::chrono::steady_clock::now();
    const auto end = start + std::chrono::duration_cast<std::chrono::steady_clock::duration>(std::chrono::duration<double>(seconds));
    auto nextStall = start + 2s;
    auto nextSwap = start + 1s;
    std::uint64_t tick = 0;
    for (auto now = start; now < end; now = std::chrono::steady_clock::now()) {
        if (profile == Profile::stall && now >= nextStall) {
            std::this_thread::sleep_for(500ms);
            ++report.stalls;
            nextStall += 5s;
            continue;
        }
        if (profile == Profile::swap && now >= nextSwap) {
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
    if (profile == Profile::swap && report.updates > 0 && !session->waitForRevision(revision, 2s)) {
        throw std::runtime_error("The last swapped plan did not start");
    }
    report.seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    report.stats = session->stats();
    return report;
}
} // namespace

int liveBenchMain(std::span<const std::string> arguments) {
    try {
        if (arguments.empty()) {
            std::cerr << "Usage: <runner> live bench plan.json --profile idle|busy|stall|gpu|swap --seconds S [--null-audio] [--budget FILE] [--json FILE]\n";
            return 2;
        }
        std::string profileName;
        double seconds = 0;
        bool nullAudio = false;
        std::filesystem::path budgetPath;
        std::filesystem::path jsonPath;
        std::set<std::string_view> seen;
        for (std::size_t i = 1; i < arguments.size(); ++i) {
            const std::string_view flag(arguments[i]);
            if (!seen.insert(flag).second) { throw std::runtime_error("Repeated argument: " + std::string(flag)); }
            if (flag == "--null-audio") { nullAudio = true; continue; }
            if (flag != "--profile" && flag != "--seconds" && flag != "--budget" && flag != "--json") {
                throw std::runtime_error("Unknown argument: " + std::string(flag));
            }
            if (++i >= arguments.size()) { throw std::runtime_error("Missing value: " + std::string(flag)); }
            if (flag == "--profile") { profileName = arguments[i]; }
            if (flag == "--seconds") {
                std::size_t used = 0;
                seconds = std::stod(arguments[i], &used);
                if (used != arguments[i].size() || !std::isfinite(seconds) || seconds <= 0 || seconds > 3600) {
                    throw std::runtime_error("--seconds must be in (0, 3600]");
                }
            }
            if (flag == "--budget") { budgetPath = pathFromUtf8(arguments[i]); }
            if (flag == "--json") { jsonPath = pathFromUtf8(arguments[i]); }
        }
        if (profileName.empty() || seconds == 0) { throw std::runtime_error("--profile and --seconds are required"); }
        const auto profile = parseProfile(profileName);
        if (profile == Profile::gpu) {
            std::cerr << "The gpu profile needs a batch GPU workload on the session's render device, which the live session does not have yet (WP14).\n";
            return 2;
        }
        Json budget;
        if (!budgetPath.empty()) { budget = Json::parse(readFile(budgetPath, std::uintmax_t{1024} * 1024)); }
        const auto report = run(readFile(pathFromUtf8(arguments[0]), 64ull * 1024 * 1024), profile, seconds, nullAudio);
        auto result = toJson(report, profileName);
        std::vector<std::string> misses;
        if (!budgetPath.empty()) {
            misses = checkBudget(budget, report, profile);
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
