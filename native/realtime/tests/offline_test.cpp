#include "nodetool/realtime/offline.h"
#include <array>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <memory>
#include <stdexcept>
#include <thread>
#ifndef _WIN32
#include <cerrno>
#include <csignal>
#include <cstdlib>
#include <fcntl.h>
#include <poll.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace {
using namespace nt::realtime;
void require(bool condition, const char* message) { if (!condition) { throw std::runtime_error(message); } }
// Test thread only. Owns an exclusively created temporary directory and its files.
struct Directory {
    std::filesystem::path path;
    Directory() {
        const auto prefix = std::filesystem::temp_directory_path() /
            ("nt-offline-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        for (unsigned attempt = 0; attempt < 100; ++attempt) {
            path = prefix.string() + "-" + std::to_string(attempt);
            if (std::filesystem::create_directory(path)) { return; }
        }
        throw std::runtime_error("Cannot create test directory");
    }
    ~Directory() { std::error_code ignored; std::filesystem::remove_all(path, ignored); }
};
std::string read(const std::filesystem::path& path) {
    std::ifstream stream(path, std::ios::binary);
    require(static_cast<bool>(stream), "Missing output file");
    return {std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>()};
}
std::uint32_t word(const std::string& bytes, std::size_t offset, unsigned size = 4) {
    std::uint32_t value = 0;
    for (unsigned i = 0; i < size; ++i) { value |= static_cast<std::uint32_t>(static_cast<unsigned char>(bytes.at(offset + i))) << (8 * i); }
    return value;
}
Plan base() {
    return {{"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 44100}, {"quantum", 128}, {"channels", "stereo"}, {"width", 16}, {"height", 16}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}};
}
void damperPcm(const std::string& bytes, unsigned rate) {
    constexpr std::array<double, 4> oscillator{0, 1, 0, -1};
    const auto samples = rate * 3 / 5;
    require(bytes.size() == 58 + samples * 8, "Damper audio length differs");
    for (std::uint64_t sample = 0; sample < samples; ++sample) {
        const double endpoint = static_cast<double>((sample / 128 + 1) * 128) / rate;
        const double expected = 0.75 * (1 - std::exp(-endpoint / 0.2)) * oscillator[sample % 4];
        for (unsigned channel = 0; channel < 2; ++channel) {
            const auto actual = std::bit_cast<float>(word(bytes, 58 + sample * 8 + channel * 4));
            require(std::isfinite(actual) && std::abs(actual - expected) < 2e-6,
                "Damper PCM differs from quantum-endpoint reference");
        }
    }
}
void damperCadence(const std::filesystem::path& directory) {
    auto plan = Plan::parse(read(std::filesystem::path(NT_FIXTURES) / "offline-damper.json"));
    plan["render"] = {{"passes", Plan::array()}};
    for (const unsigned rate : {44100u, 48000u}) {
        plan["session"]["sampleRate"] = rate;
        plan["params"][0]["value"] = rate / 4;
        std::string reference;
        for (const unsigned fps : {60u, 120u, 2u}) {
            OfflineOptions options{"0.6", std::to_string(fps), directory / ("damp-" + std::to_string(rate) + "-" + std::to_string(fps))};
            const auto result = runOffline(plan.dump(), options);
            require(!result.error && result.samples == rate * 3 / 5 && result.frames == (3 * fps + 4) / 5,
                "Damper audio export failed");
            const auto bytes = read(options.output / "audio.wav");
            damperPcm(bytes, rate);
            if (reference.empty()) {
                reference = bytes;
                auto corrupted = bytes; corrupted.replace(58 + 8, 4, 4, '\0');
                bool rejected = false;
                try { damperPcm(corrupted, rate); } catch (const std::runtime_error&) { rejected = true; }
                require(rejected, "Damper PCM comparator accepted a corrupted sample");
            }
            else { require(bytes == reference, "Damper PCM depends on video cadence"); }
        }
    }
}

void bufferedWavFidelityAndTapExclusion(const std::filesystem::path& directory) {
    // Mono export > 64 KiB buffer (20,740 samples = 82,960 bytes) with partial final quantum trim.
    auto mono = base();
    mono["session"]["sampleRate"] = 48000;
    mono["session"]["channels"] = "mono";
    mono["params"] = {
        {{"slot", 0}, {"node", "tone"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 12000}},
        {{"slot", 1}, {"node", "tone"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}}
    };
    mono["audio"]["buffers"] = {{{"id", 0}, {"channels", "mono"}}};
    mono["audio"]["nodes"] = {{{"node", "tone"}, {"kernel", "oscillator"}, {"stateVersion", 1},
        {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}};
    mono["audio"]["sinks"] = {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "abcd0001"}}};
    OfflineOptions monoOpts{"0.4321", "60", directory / "mono-buffered"};
    const auto monoRes = runOffline(mono.dump(), monoOpts);
    require(!monoRes.error && monoRes.samples == 20740, "Buffered mono WAV export failed");
    const auto monoBytes = read(monoOpts.output / "audio.wav");
    require(monoBytes.size() == 58 + 20740 * 4 && word(monoBytes, 4) == monoBytes.size() - 8,
            "Buffered mono WAV header size mismatch");
    constexpr std::array<double, 4> quarterSine{0.0, 1.0, 0.0, -1.0};
    for (std::size_t s = 0; s < 20740; ++s) {
        const auto actual = std::bit_cast<float>(word(monoBytes, 58 + s * 4));
        const double expected = 0.5 * quarterSine[s % 4];
        require(std::isfinite(actual) && std::abs(actual - expected) < 2e-6,
                "Buffered mono WAV sample fidelity mismatch across 64 KiB flush boundary");
    }

    // Stereo export (> 120 KiB) with 1 device sink + 1 analysis tap sink:
    // tap sink feeds AnalysisProcessor but must NOT export audio-1.wav.
    auto withTap = base();
    withTap["session"]["sampleRate"] = 48000;
    withTap["params"] = {
        {{"slot", 0}, {"node", "tone"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 12000}},
        {{"slot", 1}, {"node", "tone"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.25}}
    };
    withTap["audio"]["buffers"] = {{{"id", 0}, {"channels", "stereo"}}};
    withTap["audio"]["nodes"] = {{{"node", "tone"}, {"kernel", "oscillator"}, {"stateVersion", 1},
        {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}};
    withTap["audio"]["sinks"] = {
        {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "abcd0001"}},
        {{"node", "lvl-tap"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "abcd0002"}}
    };
    withTap["analysis"] = {
        {{"id", 0}, {"node", "lvl"}, {"tap", 1}, {"kind", "level"}, {"windowSize", 256}, {"hopSize", 128}, {"mode", "rms"}}
    };
    OfflineOptions tapOpts{"0.35", "60", directory / "stereo-with-tap"};
    const auto tapRes = runOffline(withTap.dump(), tapOpts);
    require(!tapRes.error && tapRes.samples == 16800, "Stereo buffered export with tap sink failed");
    require(std::filesystem::exists(tapOpts.output / "audio.wav"), "Device sink WAV missing");
    require(!std::filesystem::exists(tapOpts.output / "audio-1.wav"), "Tap sink unexpectedly exported as audio-1.wav");
    const auto tapManifest = Plan::parse(read(tapOpts.output / "manifest.json"));
    require(tapManifest["audioFiles"].size() == 1 && tapManifest["audioFiles"][0] == "audio.wav",
            "Manifest audioFiles should include only device sinks");
    require(tapManifest["analysisEntries"].get<std::uint64_t>() > 0, "Tap sink did not drive analysis");
    const auto stereoBytes = read(tapOpts.output / "audio.wav");
    require(stereoBytes.size() == 58 + 16800 * 8, "Buffered stereo WAV length mismatch");
    for (std::size_t s = 0; s < 16800; ++s) {
        const double expected = 0.25 * quarterSine[s % 4];
        const auto left = std::bit_cast<float>(word(stereoBytes, 58 + s * 8));
        const auto right = std::bit_cast<float>(word(stereoBytes, 58 + s * 8 + 4));
        require(std::abs(left - expected) < 2e-6 && std::abs(right - expected) < 2e-6,
                "Buffered stereo WAV sample fidelity mismatch across 64 KiB flush boundary");
    }
}

void offlineCancellationLeavesNoPartialWavs(const std::filesystem::path& directory) {
    auto heavy = base();
    heavy["session"]["sampleRate"] = 48000;
    heavy["params"] = {
        {{"slot", 0}, {"node", "tone"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440}},
        {{"slot", 1}, {"node", "tone"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.25}}
    };
    heavy["audio"]["buffers"] = {{{"id", 0}, {"channels", "stereo"}}};
    heavy["audio"]["nodes"] = {{{"node", "tone"}, {"kernel", "oscillator"}, {"stateVersion", 1},
        {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}};
    heavy["audio"]["sinks"] = {
        {{"node", "out0"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "abcd0001"}},
        {{"node", "out1"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "abcd0002"}}
    };
    const auto planJson = heavy.dump();

    // 1. Pre-cancelled atomic flag leaves no directory or files.
    std::atomic<bool> preCancel{true};
    OfflineOptions preOpts{"10", "60", directory / "pre-cancel", {}, {}, true, &preCancel};
    const auto preRes = runOffline(planJson, preOpts);
    require(preRes.error && preRes.error->reason == "cancelled" && preRes.cancelled,
            "Pre-cancelled export did not report cancelled");
    require(!std::filesystem::exists(preOpts.output), "Pre-cancelled export created output directory");

    // 2. Concurrent mid-export cancellation removes all .partial.wav and leaves 0 .wav files.
    // Thread-safe (atomic flag + immutable target path): shared via std::shared_ptr
    // between the test thread and canceller jthread so no raw stack pointer is
    // captured across threads (native rules 1, 9, 12).
    struct MidCancelState {
        std::filesystem::path outputDir;
        std::atomic<bool> cancel{false};
    };
    auto midState = std::make_shared<MidCancelState>();
    midState->outputDir = directory / "mid-cancel";
    OfflineOptions midOpts{"300", "60", midState->outputDir, {}, {}, true, &midState->cancel};
    std::jthread canceller([midState](const std::stop_token& stop) {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (!stop.stop_requested() && !std::filesystem::exists(midState->outputDir) &&
               std::chrono::steady_clock::now() < deadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        if (!stop.stop_requested()) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
            midState->cancel.store(true, std::memory_order_release);
        }
    });
    const auto start = std::chrono::steady_clock::now();
    const auto midRes = runOffline(planJson, midOpts);
    const auto elapsed = std::chrono::steady_clock::now() - start;
    canceller.request_stop();
    canceller.join();
    require(midRes.error && midRes.error->reason == "cancelled" && midRes.cancelled,
            "Mid-export cancel did not report cancelled");
    require(elapsed < std::chrono::seconds(5), "Mid-export cancel took too long to unwind");
    require(!std::filesystem::exists(midState->outputDir / "audio.wav") &&
            !std::filesystem::exists(midState->outputDir / "audio.partial.wav") &&
            !std::filesystem::exists(midState->outputDir / "audio-1.wav") &&
            !std::filesystem::exists(midState->outputDir / "audio-1.partial.wav") &&
            !std::filesystem::exists(midState->outputDir / "manifest.json") &&
            !std::filesystem::exists(midState->outputDir / "manifest.partial.json"),
            "Mid-export cancel left partial WAV or manifest files behind");

    // 3. ASTRA-R2-SVC-12: Cancellation checked immediately before manifest.json
    // publication rolls back even already-renamed WAVs and reports cancelled=true.
    {
        std::atomic<bool> preManifestCancel{false};
        const auto preManifestOut = directory / "pre-manifest-cancel";
        bool sawRenamedWavs = false;
        OfflineOptions opts{"0.1", "60", preManifestOut, {}, {}, true, &preManifestCancel};
        opts.beforeManifestPublishForTest = [&] {
            sawRenamedWavs = std::filesystem::exists(preManifestOut / "audio.wav") &&
                             std::filesystem::exists(preManifestOut / "audio-1.wav") &&
                             !std::filesystem::exists(preManifestOut / "manifest.json");
            preManifestCancel.store(true, std::memory_order_release);
        };
        const auto res = runOffline(planJson, opts);
        require(sawRenamedWavs, "Pre-manifest test hook did not observe renamed WAVs before manifest publish");
        require(res.error && res.error->reason == "cancelled" && res.cancelled,
                "Pre-manifest cancellation did not report cancelled");
        require(!std::filesystem::exists(preManifestOut / "audio.wav") &&
                !std::filesystem::exists(preManifestOut / "audio-1.wav") &&
                !std::filesystem::exists(preManifestOut / "manifest.json") &&
                !std::filesystem::exists(preManifestOut / "manifest.partial.json") &&
                !std::filesystem::exists(preManifestOut),
                "Pre-manifest cancellation failed to roll back renamed WAVs and output directory");
    }

    // 4. ASTRA-R2-SVC-12: Late cancellation arriving AFTER manifest.json commits
    // preserves committed success (cancelled=false, no error, intact output).
    {
        std::atomic<bool> postCommitCancel{false};
        const auto postCommitOut = directory / "post-commit-cancel";
        bool sawCommittedManifest = false;
        OfflineOptions opts{"0.1", "60", postCommitOut, {}, {}, true, &postCommitCancel};
        opts.afterManifestPublishForTest = [&] {
            sawCommittedManifest = std::filesystem::exists(postCommitOut / "manifest.json");
            postCommitCancel.store(true, std::memory_order_release);
        };
        const auto res = runOffline(planJson, opts);
        require(sawCommittedManifest, "Post-commit test hook did not observe committed manifest.json");
        require(!res.error && !res.cancelled && res.samples == 4800 && res.frames == 6,
                "Post-commit late cancellation unexpectedly failed or marked export cancelled");
        require(std::filesystem::exists(postCommitOut / "audio.wav") &&
                std::filesystem::exists(postCommitOut / "audio-1.wav") &&
                std::filesystem::exists(postCommitOut / "manifest.json"),
                "Post-commit late cancellation damaged committed export outputs");
    }

    // 5. ASTRA-R2-SVC-12: offlineMain() propagates explicit outCancelled outcome
    // so the CLI honors exit 0 on committed success even if a late signal arrives,
    // and returns 128 + sig only on actual pre-commit cancellation.
    {
        const auto cliPlanFile = directory / "cli-cancel-plan.json";
        {
            std::ofstream pf(cliPlanFile, std::ios::binary | std::ios::trunc);
            pf << planJson;
        }
        const auto cliOutSuccess = directory / "cli-success-out";
        std::atomic<bool> cancelFlag{false};
        bool outCancelled = true;
        const std::vector<std::string> okArgs{
            cliPlanFile.string(), "--duration", "0.05", "--fps", "60", "--out", cliOutSuccess.string()};
        const int okRc = offlineMain(okArgs, &cancelFlag, &outCancelled);
        require(okRc == 0 && !outCancelled, "offlineMain committed export should return 0 with outCancelled=false");
        require(std::filesystem::exists(cliOutSuccess / "manifest.json"),
                "offlineMain committed export missing manifest.json");
        // Simulate a late signal arriving right after commit: exit status stays 0.
        const int simulatedLateSig = 15;
        const int cliExitAfterLateSig = (outCancelled && simulatedLateSig > 0) ? (128 + simulatedLateSig) : okRc;
        require(cliExitAfterLateSig == 0, "Late signal after committed offlineMain must preserve exit 0");

        // Re-running against the existing directory fails with non-cancel error (outCancelled=false).
        outCancelled = true;
        const int existRc = offlineMain(okArgs, &cancelFlag, &outCancelled);
        require(existRc == 1 && !outCancelled,
                "Existing-directory error must not report outCancelled=true");

        // Pre-cancelled offlineMain sets outCancelled=true so CLI returns 128 + sig.
        cancelFlag.store(true, std::memory_order_release);
        outCancelled = false;
        const std::vector<std::string> cancelArgs{
            cliPlanFile.string(), "--duration", "10", "--fps", "60", "--out",
            (directory / "cli-precancel-out").string()};
        const int cancelRc = offlineMain(cancelArgs, &cancelFlag, &outCancelled);
        require(cancelRc == 1 && outCancelled,
                "Pre-cancelled offlineMain must return 1 with outCancelled=true");
        const int cliExitOnCancel = (outCancelled && simulatedLateSig > 0) ? (128 + simulatedLateSig) : cancelRc;
        require(cliExitOnCancel == 128 + simulatedLateSig,
                "Cancelled offlineMain must map to 128 + sig");
    }

#if !defined(_WIN32) && defined(NT_REALTIME_BIN)
    // 6. ASTRA-R2-SVC-22 & SVC-12: Real POSIX SIGTERM and SIGINT sent to
    // nodetool-realtime mid-export (using scoped signal watcher with zero
    // mutable globals) exit 128 + sig and leave 0 partial WAV/manifest files.
    const auto planFile = directory / "sigterm-plan.json";
    {
        std::ofstream pf(planFile, std::ios::binary | std::ios::trunc);
        pf << planJson;
    }
    const std::string bin = NT_REALTIME_BIN;
    const std::string planArg = planFile.string();
    for (const int sig : {SIGTERM, SIGINT}) {
        const auto sigOut = directory / ("signal-out-" + std::to_string(sig));
        const std::string outArg = sigOut.string();
        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed for signal test");
        if (pid == 0) {
            std::array<char*, 10> argv{
                const_cast<char*>(bin.c_str()),
                const_cast<char*>("live"),
                const_cast<char*>(planArg.c_str()),
                const_cast<char*>("--duration"),
                const_cast<char*>("300"),
                const_cast<char*>("--fps"),
                const_cast<char*>("60"),
                const_cast<char*>("--out"),
                const_cast<char*>(outArg.c_str()),
                nullptr
            };
            ::execv(bin.c_str(), argv.data());
            ::_exit(127);
        }
        const auto waitDirDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (!std::filesystem::exists(sigOut) && std::chrono::steady_clock::now() < waitDirDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        const auto termStart = std::chrono::steady_clock::now();
        require(::kill(pid, sig) == 0, "kill(sig) failed");
        int status = 0;
        bool reaped = false;
        const auto waitExitDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (std::chrono::steady_clock::now() < waitExitDeadline) {
            const pid_t r = ::waitpid(pid, &status, WNOHANG);
            if (r == pid) { reaped = true; break; }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        if (!reaped) {
            (void)::kill(pid, SIGKILL);
            (void)::waitpid(pid, &status, 0);
            throw std::runtime_error("nodetool-realtime hung after signal");
        }
        const auto termElapsed = std::chrono::steady_clock::now() - termStart;
        require(termElapsed < std::chrono::seconds(2), "Signal shutdown took too long");
        require(WIFEXITED(status) && WEXITSTATUS(status) == 128 + sig,
                "Expected graceful 128+signal exit code");
        if (std::filesystem::exists(sigOut)) {
            for (const auto& entry : std::filesystem::directory_iterator(sigOut)) {
                throw std::runtime_error("Signal left artifact behind: " + entry.path().filename().string());
            }
        }
    }

    // 7. ASTRA-R3-CORE-20 & ASTRA-R4-CORE-15: Production nodetool-realtime must
    // ignore NT_REALTIME_TEST_TEARDOWN_* env vars completely, while the
    // test-enabled nodetool-realtime-test binary supports the bounded pipe
    // teardown gate so real POSIX SIGTERM/SIGINT can be delivered directly into
    // the post-commit teardown window (after manifest.json commits, after
    // m_watcher joins and FDs close, immediately before ~ScopedSignalMask).
    // Test thread only; owns one POSIX file descriptor (native rules 6, 9).
    struct ScopedTestFd {
        int fd = -1;
        ScopedTestFd() = default;
        explicit ScopedTestFd(int f) noexcept : fd(f) {}
        ~ScopedTestFd() { reset(); }
        ScopedTestFd(const ScopedTestFd&) = delete;
        ScopedTestFd& operator=(const ScopedTestFd&) = delete;
        void reset(int next = -1) noexcept {
            if (fd >= 0) { (void)::close(fd); }
            fd = next;
        }
    };

    // 7a. Production binary ignores teardown gate env vars even with an open pipe.
    {
        const auto prodGateOut = directory / "prod-ignores-teardown-gate";
        const std::string outArg = prodGateOut.string();
        std::array<int, 2> readyRaw{-1, -1};
        std::array<int, 2> gateRaw{-1, -1};
        require(::pipe(readyRaw.data()) == 0, "pipe(ready) failed for production hook isolation test");
        ScopedTestFd readyRead(readyRaw[0]);
        ScopedTestFd readyWrite(readyRaw[1]);
        require(::pipe(gateRaw.data()) == 0, "pipe(gate) failed for production hook isolation test");
        ScopedTestFd gateRead(gateRaw[0]);
        ScopedTestFd gateWrite(gateRaw[1]);

        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed for production hook isolation test");
        if (pid == 0) {
            readyRead.reset();
            gateWrite.reset();
            const std::string readyStr = std::to_string(readyWrite.fd);
            const std::string gateStr = std::to_string(gateRead.fd);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_READY_FD", readyStr.c_str(), 1);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_GATE_FD", gateStr.c_str(), 1);
            std::array<char*, 10> argv{
                const_cast<char*>(bin.c_str()),
                const_cast<char*>("live"),
                const_cast<char*>(planArg.c_str()),
                const_cast<char*>("--duration"),
                const_cast<char*>("0.05"),
                const_cast<char*>("--fps"),
                const_cast<char*>("60"),
                const_cast<char*>("--out"),
                const_cast<char*>(outArg.c_str()),
                nullptr
            };
            ::execv(bin.c_str(), argv.data());
            ::_exit(127);
        }
        readyWrite.reset();
        gateRead.reset();

        int status = 0;
        bool reaped = false;
        const auto waitStart = std::chrono::steady_clock::now();
        const auto exitDeadline = waitStart + std::chrono::seconds(3);
        while (std::chrono::steady_clock::now() < exitDeadline) {
            const pid_t r = ::waitpid(pid, &status, WNOHANG);
            if (r == pid) { reaped = true; break; }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        if (!reaped) {
            gateWrite.reset();
            (void)::kill(pid, SIGKILL);
            (void)::waitpid(pid, &status, 0);
            throw std::runtime_error("Production nodetool-realtime waited on test teardown gate");
        }
        char byte = 0;
        const ssize_t nr = ::read(readyRead.fd, &byte, 1);
        require(nr == 0, "Production nodetool-realtime wrote to test teardown ready FD");
        require(WIFEXITED(status) && WEXITSTATUS(status) == 0,
                "Production nodetool-realtime did not exit 0 with test env vars set");
        require(std::filesystem::exists(prodGateOut / "manifest.json"),
                "Production nodetool-realtime did not commit manifest.json");
    }

#ifdef NT_REALTIME_TEST_BIN
    const std::string testBin = NT_REALTIME_TEST_BIN;
    // 7b. Deterministic post-commit teardown signal test against nodetool-realtime-test.
    for (const int sig : {SIGTERM, SIGINT}) {
        const auto postOut = directory / ("post-commit-cli-sig-" + std::to_string(sig));
        const std::string outArg = postOut.string();
        std::array<int, 2> readyRaw{-1, -1};
        std::array<int, 2> gateRaw{-1, -1};
        require(::pipe(readyRaw.data()) == 0, "pipe(ready) failed for post-commit signal test");
        ScopedTestFd readyRead(readyRaw[0]);
        ScopedTestFd readyWrite(readyRaw[1]);
        require(::pipe(gateRaw.data()) == 0, "pipe(gate) failed for post-commit signal test");
        ScopedTestFd gateRead(gateRaw[0]);
        ScopedTestFd gateWrite(gateRaw[1]);

        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed for post-commit CLI signal test");
        if (pid == 0) {
            readyRead.reset();
            gateWrite.reset();
            const std::string readyStr = std::to_string(readyWrite.fd);
            const std::string gateStr = std::to_string(gateRead.fd);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_READY_FD", readyStr.c_str(), 1);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_GATE_FD", gateStr.c_str(), 1);
            std::array<char*, 10> argv{
                const_cast<char*>(testBin.c_str()),
                const_cast<char*>("live"),
                const_cast<char*>(planArg.c_str()),
                const_cast<char*>("--duration"),
                const_cast<char*>("0.05"),
                const_cast<char*>("--fps"),
                const_cast<char*>("60"),
                const_cast<char*>("--out"),
                const_cast<char*>(outArg.c_str()),
                nullptr
            };
            ::execv(testBin.c_str(), argv.data());
            ::_exit(127);
        }
        readyWrite.reset();
        gateRead.reset();

        bool sawReady = false;
        const auto readyDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (!sawReady && std::chrono::steady_clock::now() < readyDeadline) {
            struct pollfd pfd{};
            pfd.fd = readyRead.fd;
            pfd.events = POLLIN;
            const int pr = ::poll(&pfd, 1, 50);
            const unsigned revents = static_cast<unsigned>(pfd.revents);
            if (pr > 0 && (revents & (static_cast<unsigned>(POLLIN) | static_cast<unsigned>(POLLHUP))) != 0U) {
                char byte = 0;
                const ssize_t nr = ::read(readyRead.fd, &byte, 1);
                if (nr == 1 && byte == 'R') { sawReady = true; }
                break;
            }
        }
        if (!sawReady) {
            gateWrite.reset();
            (void)::kill(pid, SIGKILL);
            int st = 0;
            (void)::waitpid(pid, &st, 0);
            throw std::runtime_error("nodetool-realtime-test did not reach post-commit teardown gate");
        }

        // Manifest is already committed and watcher already joined/closed; now
        // deliver a real signal directly into the teardown window before exit.
        require(std::filesystem::exists(postOut / "manifest.json"),
                "Post-commit teardown gate reached before manifest.json existed");
        require(::kill(pid, sig) == 0, "kill(post-commit sig) failed");
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        gateWrite.reset();

        int status = 0;
        bool reaped = false;
        const auto exitDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (std::chrono::steady_clock::now() < exitDeadline) {
            const pid_t r = ::waitpid(pid, &status, WNOHANG);
            if (r == pid) { reaped = true; break; }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        if (!reaped) {
            (void)::kill(pid, SIGKILL);
            (void)::waitpid(pid, &status, 0);
            throw std::runtime_error("nodetool-realtime-test hung after post-commit teardown signal");
        }
        require(WIFEXITED(status) && WEXITSTATUS(status) == 0,
                "Post-commit signal during CLI teardown terminated or failed process instead of exiting 0");
        require(std::filesystem::exists(postOut / "audio.wav") &&
                std::filesystem::exists(postOut / "audio-1.wav") &&
                std::filesystem::exists(postOut / "manifest.json"),
                "Post-commit signal damaged committed CLI export files");
    }

    // 8a. ASTRA-R4-CORE-15: Teardown gate in nodetool-realtime-test enforces its
    // internal deadline and exits cleanly even if the writer stays open.
    {
        const auto deadlineOut = directory / "teardown-gate-deadline";
        const std::string outArg = deadlineOut.string();
        std::array<int, 2> readyRaw{-1, -1};
        std::array<int, 2> gateRaw{-1, -1};
        require(::pipe(readyRaw.data()) == 0, "pipe(ready) failed for teardown deadline test");
        ScopedTestFd readyRead(readyRaw[0]);
        ScopedTestFd readyWrite(readyRaw[1]);
        require(::pipe(gateRaw.data()) == 0, "pipe(gate) failed for teardown deadline test");
        ScopedTestFd gateRead(gateRaw[0]);
        ScopedTestFd gateWrite(gateRaw[1]);

        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed for teardown deadline test");
        if (pid == 0) {
            readyRead.reset();
            gateWrite.reset();
            const std::string readyStr = std::to_string(readyWrite.fd);
            const std::string gateStr = std::to_string(gateRead.fd);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_READY_FD", readyStr.c_str(), 1);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_GATE_FD", gateStr.c_str(), 1);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_GATE_TIMEOUT_MS", "200", 1);
            std::array<char*, 10> argv{
                const_cast<char*>(testBin.c_str()),
                const_cast<char*>("live"),
                const_cast<char*>(planArg.c_str()),
                const_cast<char*>("--duration"),
                const_cast<char*>("0.05"),
                const_cast<char*>("--fps"),
                const_cast<char*>("60"),
                const_cast<char*>("--out"),
                const_cast<char*>(outArg.c_str()),
                nullptr
            };
            ::execv(testBin.c_str(), argv.data());
            ::_exit(127);
        }
        readyWrite.reset();
        gateRead.reset();

        bool sawReady = false;
        const auto readyDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (!sawReady && std::chrono::steady_clock::now() < readyDeadline) {
            struct pollfd pfd{};
            pfd.fd = readyRead.fd;
            pfd.events = POLLIN;
            const int pr = ::poll(&pfd, 1, 50);
            const unsigned revents = static_cast<unsigned>(pfd.revents);
            if (pr > 0 && (revents & (static_cast<unsigned>(POLLIN) | static_cast<unsigned>(POLLHUP))) != 0U) {
                char byte = 0;
                const ssize_t nr = ::read(readyRead.fd, &byte, 1);
                if (nr == 1 && byte == 'R') { sawReady = true; }
                break;
            }
        }
        if (!sawReady) {
            gateWrite.reset();
            (void)::kill(pid, SIGKILL);
            int st = 0;
            (void)::waitpid(pid, &st, 0);
            throw std::runtime_error("nodetool-realtime-test did not reach teardown gate for deadline test");
        }

        // Leave gateWrite open deliberately; child must exit cleanly once its deadline fires.
        const auto gateWaitStart = std::chrono::steady_clock::now();
        int status = 0;
        bool reaped = false;
        const auto exitDeadline = gateWaitStart + std::chrono::seconds(3);
        while (std::chrono::steady_clock::now() < exitDeadline) {
            const pid_t r = ::waitpid(pid, &status, WNOHANG);
            if (r == pid) { reaped = true; break; }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        const auto gateWaitElapsed = std::chrono::steady_clock::now() - gateWaitStart;
        if (!reaped) {
            gateWrite.reset();
            (void)::kill(pid, SIGKILL);
            (void)::waitpid(pid, &status, 0);
            throw std::runtime_error("nodetool-realtime-test hung past internal teardown gate deadline");
        }
        require(gateWaitElapsed >= std::chrono::milliseconds(150) && gateWaitElapsed < std::chrono::seconds(3),
                "Teardown gate deadline elapsed outside expected bounds");
        require(WIFEXITED(status) && WEXITSTATUS(status) == 0,
                "nodetool-realtime-test did not exit 0 after teardown gate deadline");
    }

    // 8b. ASTRA-R4-CORE-15: Teardown gate rejects non-pipe FDs (such as a regular file).
    {
        const auto nonPipeOut = directory / "teardown-gate-nonpipe";
        const std::string outArg = nonPipeOut.string();
        const auto dummyFile = directory / "nonpipe.txt";
        {
            std::ofstream df(dummyFile, std::ios::binary | std::ios::trunc);
            df << "not-a-pipe\n";
        }
        ScopedTestFd regularFd(::open(dummyFile.c_str(), O_RDONLY));
        require(regularFd.fd > STDERR_FILENO, "Failed to open regular file for non-pipe gate test");

        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed for non-pipe teardown gate test");
        if (pid == 0) {
            const std::string gateStr = std::to_string(regularFd.fd);
            (void)::setenv("NT_REALTIME_TEST_TEARDOWN_GATE_FD", gateStr.c_str(), 1);
            std::array<char*, 10> argv{
                const_cast<char*>(testBin.c_str()),
                const_cast<char*>("live"),
                const_cast<char*>(planArg.c_str()),
                const_cast<char*>("--duration"),
                const_cast<char*>("0.05"),
                const_cast<char*>("--fps"),
                const_cast<char*>("60"),
                const_cast<char*>("--out"),
                const_cast<char*>(outArg.c_str()),
                nullptr
            };
            ::execv(testBin.c_str(), argv.data());
            ::_exit(127);
        }
        regularFd.reset();

        int status = 0;
        bool reaped = false;
        const auto exitDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
        while (std::chrono::steady_clock::now() < exitDeadline) {
            const pid_t r = ::waitpid(pid, &status, WNOHANG);
            if (r == pid) { reaped = true; break; }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        if (!reaped) {
            (void)::kill(pid, SIGKILL);
            (void)::waitpid(pid, &status, 0);
            throw std::runtime_error("nodetool-realtime-test blocked on non-pipe teardown gate FD");
        }
        require(WIFEXITED(status) && WEXITSTATUS(status) == 0,
                "nodetool-realtime-test failed on non-pipe teardown gate FD");
    }
#endif
#endif
}
}
int main() {
    try {
        Directory temporary;
        damperCadence(temporary.path);
        bufferedWavFidelityAndTapExclusion(temporary.path);
        offlineCancellationLeavesNoPartialWavs(temporary.path);
        auto plan = base();
        OfflineOptions options{"0.01", "30000/1001", temporary.path / "silent"};
        auto result = runOffline(plan.dump(), options);
        require(!result.error && result.samples == 441 && result.frames == 1, "Control-only export");
        const auto silent = read(options.output / "audio.wav");
        require(silent.size() == 58 + 441 * 8 && word(silent, 4) == silent.size() - 8, "WAV length and RIFF size");
        require(silent.substr(0, 4) == "RIFF" && silent.substr(8, 8) == "WAVEfmt " &&
            word(silent, 16) == 18 && word(silent, 20, 2) == 3 && word(silent, 22, 2) == 2 &&
            word(silent, 24) == 44100 && word(silent, 28) == 352800 && word(silent, 32, 2) == 8 &&
            word(silent, 34, 2) == 32 && word(silent, 36, 2) == 0, "Float WAV format");
        require(silent.substr(38, 4) == "fact" && word(silent, 42) == 4 && word(silent, 46) == 441 &&
            silent.substr(50, 4) == "data" && word(silent, 54) == 441 * 8, "WAV fact and data chunks");
        require(silent.find_first_not_of('\0', 58) == std::string::npos, "Silent PCM");
        const auto manifest = Plan::parse(read(options.output / "manifest.json"));
        require(manifest["samples"] == 441 && manifest["quanta"] == 4 && manifest["imageFrames"] == 0, "Manifest counts");
        require(runOffline(plan.dump(), options).error.has_value(), "Existing directory rejected");
        require(read(options.output / "audio.wav") == silent, "Existing output preserved");
        options.output = temporary.path / "invalid"; options.duration = "nan";
        require(runOffline(plan.dump(), options).error.has_value() && !std::filesystem::exists(options.output), "Invalid clock leaves no files");
        options.duration = "0.01";
        plan["control"]["registers"] = 2;
        for (const auto domain : {"audio", "render"}) {
            plan["control"]["ops"].push_back({{"node", std::string(domain) + "-constant"}, {"op", "constant"},
                {"domain", domain}, {"out", 0}, {"in", Plan::array()}, {"values", {1}}});
            plan["control"]["stateful"].push_back({{"node", std::string(domain) + "-integrate"}, {"op", "integrator"},
                {"domain", domain}, {"out", 1}, {"in", {0}}, {"values", Plan::array()}, {"stateVersion", 1}});
        }
        options.output = temporary.path / "slow-control"; options.duration = "1"; options.fps = "1";
        require(!runOffline(plan.dump(), options).error, "Low frame rate advances each control quantum without skipping");
        options.duration = "0.01"; options.fps = "30000/1001";
        plan["params"].push_back({{"slot", 7}, {"node", "tone"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 11025}});
        plan["params"].push_back({{"slot", 4000000000u}, {"node", "tone"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.25}});
        plan["audio"]["buffers"] = {{{"id", 0}, {"channels", "stereo"}}};
        plan["audio"]["nodes"] = {{{"node", "tone"}, {"kernel", "oscillator"}, {"stateVersion", 1},
            {"in", Plan::array()}, {"out", {0}}, {"params", {7, 4000000000u}}}};
        plan["audio"]["sinks"] = {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}},
            {{"node", "second"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}};
        options.output = temporary.path / "signal";
        result = runOffline(plan.dump(), options);
        require(!result.error, "Oscillator signal export");
        const auto signal = read(options.output / "audio.wav");
        require(signal.size() == silent.size() && read(options.output / "audio-1.wav") == signal, "Multiple sinks");
        for (std::size_t offset = 58; offset < signal.size(); offset += 4) {
            const auto sample = (offset - 58) / 8;
            const auto expected = 0.25 * std::sin(static_cast<double>(sample) * 3.141592653589793 / 2);
            require(std::abs(std::bit_cast<float>(word(signal, offset)) - expected) < 2e-6, "Interleaved signal samples");
        }
        options.output = temporary.path / "repeat";
        require(!runOffline(plan.dump(), options).error && read(options.output / "audio.wav") == signal,
            "Repeat byte identity");
        require(read(options.output / "manifest.json") == read(temporary.path / "signal" / "manifest.json"), "Repeat manifest identity");
        plan["params"][1]["audioControl"] = 1;
        options.output = temporary.path / "bound";
        require(!runOffline(plan.dump(), options).error, "Stateful control binding export");
        const auto bound = read(options.output / "audio.wav");
        for (std::size_t sample = 0; sample < 441; ++sample) {
            const auto endpoint = static_cast<double>((sample / 128 + 1) * 128) / 44100;
            const auto expected = endpoint * std::sin(static_cast<double>(sample) * 3.141592653589793 / 2);
            require(std::abs(std::bit_cast<float>(word(bound, 58 + sample * 8)) - expected) < 2e-6,
                "Audio-domain integrator sampled at quantum endpoint");
        }
        options.output = temporary.path / "bound-repeat"; options.fps = "240";
        require(!runOffline(plan.dump(), options).error && read(options.output / "audio.wav") == bound,
            "Bound audio independent of video cadence");
        auto frameBinding = plan;
        frameBinding["params"][1]["audioControl"] = 0;
        frameBinding["control"]["ops"][0]["op"] = "time.frame";
        frameBinding["control"]["ops"][0]["values"] = Plan::array();
        options.output = temporary.path / "quantum-frame"; options.fps = "1";
        require(!runOffline(frameBinding.dump(), options).error, "Audio frame binding export");
        const auto quantumFrames = read(options.output / "audio.wav");
        for (std::size_t sample = 0; sample < 441; ++sample) {
            const auto expected = static_cast<double>(sample / 128 + 1) *
                std::sin(static_cast<double>(sample) * 3.141592653589793 / 2);
            require(std::abs(std::bit_cast<float>(word(quantumFrames, 58 + sample * 8)) - expected) < 2e-6,
                "Audio frame counts quantum endpoints including drain");
        }
        options.output = temporary.path / "quantum-frame-fast"; options.fps = "240";
        require(!runOffline(frameBinding.dump(), options).error && read(options.output / "audio.wav") == quantumFrames,
            "Audio frame binding independent of video cadence");
        auto rampBinding = plan;
        rampBinding["params"][1]["smooth"] = "ramp";
        options.output = temporary.path / "ramp-binding";
        require(!runOffline(rampBinding.dump(), options).error, "Bound ramp export");
        const auto ramp = read(options.output / "audio.wav");
        for (std::size_t sample = 0; sample < 441; ++sample) {
            const auto quantum = sample / 128;
            const auto previous = quantum == 0 ? 0.25 : static_cast<double>(quantum * 128) / 44100;
            const auto endpoint = static_cast<double>((quantum + 1) * 128) / 44100;
            const auto amplitude = previous + (endpoint - previous) * static_cast<double>(sample % 128) / 127;
            const auto expected = amplitude * std::sin(static_cast<double>(sample) * 3.141592653589793 / 2);
            require(std::abs(std::bit_cast<float>(word(ramp, 58 + sample * 8)) - expected) < 2e-6,
                "Binding preserves initial value and quantum ramp");
        }
        auto invalidBinding = plan;
        invalidBinding["params"][1]["audioControl"] = 0;
        invalidBinding["control"]["ops"][0]["values"] = {1, 2};
        options.output = temporary.path / "vector-binding";
        auto rejected = runOffline(invalidBinding.dump(), options);
        require(rejected.error && rejected.error->reason == "control_width" &&
            !std::filesystem::exists(options.output), "Vector binding rejected before output");
        invalidBinding["control"]["ops"][0]["values"] = {1e300};
        options.output = temporary.path / "overflow-binding";
        require(runOffline(invalidBinding.dump(), options).error.has_value() &&
            !std::filesystem::exists(options.output / "manifest.json"), "Overflow binding aborts without success manifest");
        plan["slots"] = {{{"id", "external"}, {"kind", "buffer"}, {"source", "asset"}, {"channels", "stereo"}}};
        options.output = temporary.path / "slots";
        require(!runOffline(plan.dump(), options).error, "Unused slot needs no file");
        plan = base();
        plan["slots"] = {{{"id", "pcm"}, {"kind", "buffer"}, {"source", "batch.output"}, {"channels", "stereo"}}};
        plan["params"] = {{{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1}}};
        plan["audio"]["buffers"] = {{{"id", 0}, {"channels", "stereo"}}};
        plan["audio"]["nodes"] = {{{"node", "player"}, {"kernel", "sample-player"}, {"stateVersion", 1},
            {"in", Plan::array()}, {"out", {0}}, {"params", {0}}, {"bufferSlot", "pcm"}}};
        plan["audio"]["sinks"] = {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}};
        options.output = temporary.path / "missing-slot";
        require(runOffline(plan.dump(), options).error.has_value() && !std::filesystem::exists(options.output), "Missing used slot rejected before output");
        const auto raw = temporary.path / "pcm.f32";
        const auto writeSample = [](std::ostream& stream, float sample) {
            const auto bits = std::bit_cast<std::uint32_t>(sample);
            for (unsigned byte = 0; byte < 4; ++byte) { stream.put(static_cast<char>((bits >> (byte * 8)) & 255)); }
        };
        {
            std::ofstream stream(raw, std::ios::binary);
            for (unsigned channel = 0; channel < 2; ++channel) {
                for (unsigned sample = 0; sample < 200; ++sample) { writeSample(stream, channel == 0 ? 0.25f : -0.5f); }
            }
        }
        options.slots = {{"pcm", raw}}; options.output = temporary.path / "pcm-output";
        require(!runOffline(plan.dump(), options).error, "PCM slot export failed");
        const auto pcmOutput = read(options.output / "audio.wav");
        for (std::size_t sample = 0; sample < 441; ++sample) {
            require(std::bit_cast<float>(word(pcmOutput, 58 + sample * 8)) == (sample < 200 ? 0.25f : 0) &&
                std::bit_cast<float>(word(pcmOutput, 62 + sample * 8)) == (sample < 200 ? -0.5f : 0), "Planar slot playback and EOF silence");
        }
        options.output = temporary.path / "bad-pcm";
        {
            std::ofstream stream(raw, std::ios::binary | std::ios::trunc);
            writeSample(stream, std::numeric_limits<float>::quiet_NaN()); writeSample(stream, 0);
        }
        require(runOffline(plan.dump(), options).error.has_value() && !std::filesystem::exists(options.output), "Non-finite PCM rejected before output");
        { std::ofstream stream(raw, std::ios::binary | std::ios::trunc); stream.put('x'); }
        require(runOffline(plan.dump(), options).error.has_value() && !std::filesystem::exists(options.output), "Partial PCM rejected before output");
        std::cout << "offline driver checks passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
