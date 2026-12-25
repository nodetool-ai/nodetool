#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/offline.h"
#include "nodetool/realtime/offline_gpu.h"
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#define STB_IMAGE_IMPLEMENTATION
#define STB_IMAGE_STATIC
#define STBI_ONLY_PNG
#include <stb_image.h>

namespace {
using namespace nt::realtime;

void require(bool condition, const std::string& message) {
    if (!condition) { throw std::runtime_error(message); }
}

std::string readFile(const std::filesystem::path& path) {
    std::ifstream stream(path, std::ios::binary);
    require(bool(stream), "Missing file: " + path.string());
    return {std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>()};
}

// Test thread only. Owns an exclusively created temporary directory until scope exit.
struct TempDir {
    std::filesystem::path path;
    TempDir() {
        path = std::filesystem::temp_directory_path() /
            ("nt-feedback-gpu-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        require(std::filesystem::create_directory(path), "Cannot create temp directory");
    }
    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;
    TempDir(TempDir&&) = delete;
    TempDir& operator=(TempDir&&) = delete;
    ~TempDir() { std::error_code ignored; std::filesystem::remove_all(path, ignored); }
};

void checkPngGolden(const std::string& png, std::array<int, 4> expected) {
    int width = 0, height = 0, channels = 0;
    std::unique_ptr<stbi_uc, decltype(&stbi_image_free)> pixels(stbi_load_from_memory(
        reinterpret_cast<const stbi_uc*>(png.data()), static_cast<int>(png.size()), &width, &height, &channels, 4), &stbi_image_free);
    require(pixels && width == 4 && height == 4, "Invalid exported feedback PNG");
    for (unsigned i = 0; i < 16; ++i) {
        for (unsigned c = 0; c < 4; ++c) {
            const int actual = static_cast<int>(pixels.get()[i * 4 + c]);
            if (std::abs(actual - expected[c]) > 1) {
                throw std::runtime_error("Feedback PNG mismatch at pixel " + std::to_string(i) + " channel " +
                    std::to_string(c) + ": got " + std::to_string(actual) + ", expected " + std::to_string(expected[c]));
            }
        }
    }
}

std::vector<std::byte> readBack(OfflineGpu& gpu, std::uint64_t expectedFrame) {
    std::vector<std::byte> pixels(gpu.readbackBytes());
    std::uint64_t frame = 0;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (std::chrono::steady_clock::now() < deadline) {
        require(gpu.poll(), "GPU poll failed during feedback readback");
        if (gpu.takeReadback(pixels, frame)) {
            require(frame == expectedFrame, "Feedback GPU readback order changed");
            return pixels;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    throw std::runtime_error("Feedback GPU readback timed out");
}

void checkRawGolden(const std::vector<std::byte>& pixels, std::array<int, 4> expected) {
    require(pixels.size() == std::size_t{4} * 4 * 4, "Unexpected raw readback dimensions");
    for (unsigned i = 0; i < 16; ++i) {
        for (unsigned c = 0; c < 4; ++c) {
            const int actual = std::to_integer<int>(pixels[i * 4 + c]);
            if (std::abs(actual - expected[c]) > 1) {
                throw std::runtime_error("Feedback GPU pixel mismatch: got " + std::to_string(actual) +
                    ", expected " + std::to_string(expected[c]));
            }
        }
    }
}

#ifdef __APPLE__
constexpr bool useSoftwareAdapter = false;
#else
constexpr bool useSoftwareAdapter = true;
#endif

void offlineFeedbackExportGolden() {
    TempDir dir;
    const auto json = readFile(std::filesystem::path(NT_FIXTURES) / "feedback-render.json");
    // 5 frames at 60 fps -> 5/60 s: frames 0..4 produce exact geometric series in rgba16float:
    // F0: 0.25 -> 64, F1: 0.375 -> 96, F2: 0.4375 -> 112, F3: 0.46875 -> 120, F4: 0.484375 -> 124.
    const OfflineOptions opt1{"5/60", "60", dir.path / "run1", NT_GPU_CATALOG, {}, useSoftwareAdapter};
    const OfflineOptions opt2{"5/60", "60", dir.path / "run2", NT_GPU_CATALOG, {}, useSoftwareAdapter};
    const auto r1 = runOffline(json, opt1);
    const auto r2 = runOffline(json, opt2);
    require(!r1.error && !r2.error && r1.frames == 5,
        r1.error ? ("feedback-render export failed: " + r1.error->detail) : "Wrong feedback frame count");

    constexpr std::array<int, 5> expectedRed{64, 96, 112, 120, 124};
    for (unsigned frame = 0; frame < 5; ++frame) {
        const auto name = "frame-00000" + std::to_string(frame) + ".png";
        const auto png1 = readFile(opt1.output / name);
        const auto png2 = readFile(opt2.output / name);
        require(png1 == png2, "Feedback PNG export is not deterministic across runs");
        checkPngGolden(png1, {expectedRed[frame], 0, 0, 255});
    }

    // Negative control: frame 4 must NOT match frame 0 (proves feedback accumulated across frames).
    bool rejected = false;
    try { checkPngGolden(readFile(opt1.output / "frame-000004.png"), {64, 0, 0, 255}); }
    catch (const std::runtime_error&) { rejected = true; }
    require(rejected, "Feedback golden negative control accepted static non-accumulated frame");

    // SVC-PERF-5 & SVC-LOCK-5: 12-frame pipelined export (>3-slot staging ring wraparound)
    // produces deterministic PNG/WAV/manifest output, and mid-GPU-export cancellation leaves
    // zero partial WAV, PNG, or manifest files behind.
    const OfflineOptions pipeA{"0.2", "60", dir.path / "pipe-a", NT_GPU_CATALOG, {}, useSoftwareAdapter};
    const OfflineOptions pipeB{"0.2", "60", dir.path / "pipe-b", NT_GPU_CATALOG, {}, useSoftwareAdapter};
    const auto resPipeA = runOffline(json, pipeA);
    const auto resPipeB = runOffline(json, pipeB);
    require(!resPipeA.error && !resPipeB.error && resPipeA.frames == 12,
            resPipeA.error ? ("12-frame pipelined feedback export failed: " + resPipeA.error->detail)
                           : "Wrong 12-frame pipelined frame count");
    for (unsigned frame = 0; frame < 12; ++frame) {
        const auto num = std::to_string(frame);
        const auto name = "frame-" + std::string(6 - num.size(), '0') + num + ".png";
        require(readFile(pipeA.output / name) == readFile(pipeB.output / name),
                "12-frame pipelined feedback PNG mismatch at frame " + num);
    }
    require(readFile(pipeA.output / "audio.wav") == readFile(pipeB.output / "audio.wav"),
            "12-frame pipelined WAV repeat mismatch");
    require(readFile(pipeA.output / "manifest.json") == readFile(pipeB.output / "manifest.json"),
            "12-frame pipelined manifest repeat mismatch");

    std::atomic<bool> gpuCancel{false};
    const auto cancelOut = dir.path / "gpu-cancel";
    const OfflineOptions cancelOpts{"10", "60", cancelOut, NT_GPU_CATALOG, {}, useSoftwareAdapter, &gpuCancel};
    std::thread canceller([&] {
        const auto dl = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (!std::filesystem::exists(cancelOut) && std::chrono::steady_clock::now() < dl) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        gpuCancel.store(true, std::memory_order_release);
    });
    const auto cancelRes = runOffline(json, cancelOpts);
    canceller.join();
    require(cancelRes.error && cancelRes.error->reason == "cancelled",
            "GPU feedback export cancellation did not report cancelled");
    if (std::filesystem::exists(cancelOut)) {
        for (const auto& entry : std::filesystem::directory_iterator(cancelOut)) {
            throw std::runtime_error("Cancelled GPU feedback export left artifact: " + entry.path().filename().string());
        }
    }
}

void gpuFeedbackPauseHoldAndBudget() {
    const auto catalogJson = readFile(NT_GPU_CATALOG);
    const auto catalog = Plan::parse(catalogJson);
    const auto plan = Plan::parse(readFile(std::filesystem::path(NT_FIXTURES) / "feedback-render.json"));

    Registry reg;
    registerFeedbackModules(reg);
    for (const auto& [name, mod] : catalog["modules"].items()) {
        if (mod.at("kind") != "fragment" && mod.at("kind") != "compute") { continue; }
        ModuleDefinition def;
        for (const auto& [inName, contract] : mod.at("io").at("inputs").items()) {
            def.inputs.emplace(inName, TextureInput{"linear", contract.value("alpha", "premultiplied"), {}, contract.value("optional", false)});
        }
        if (mod.contains("uniform") && mod["uniform"].is_object()) { def.uniforms = mod["uniform"].at("fields").size(); }
        def.outputAlpha = mod.at("io").at("output").value("alpha", "premultiplied");
        def.floatOutput = mod.at("kind") == "fragment" || (mod.contains("working") && mod["working"].is_object());
        reg.modules.emplace(name, std::move(def));
    }

    // Target (4*4*4 = 64) + white (4) + 4x(4*4*8 = 128) = 580 bytes exact minimum GPU budget.
    constexpr std::size_t exactBudget = std::size_t{64} + 4 + std::size_t{4} * 128;
    const auto under = OfflineGpu::prepare(plan, reg, catalogJson, {useSoftwareAdapter, exactBudget - 1});
    require(!under.gpu && under.error && under.error->reason == "budget", "GPU accepted feedback plan below exact texture budget");

    auto prepared = OfflineGpu::prepare(plan, reg, catalogJson, {useSoftwareAdapter, exactBudget});
    require(bool(prepared.gpu), prepared.error ? prepared.error->detail : "GPU feedback prepare failed");
    auto& gpu = *prepared.gpu;

    const std::array<ControlValue, 3> regs{{
        {{0.25, 0.0, 0.0, 1.0}, 4},
        {{0.5, 0.0, 0.0, 0.0}, 1},
        {{1.0, 1.0, 1.0, 0.0}, 3}
    }};

    // Run 3 playing frames (running = true): 64 -> 96 -> 112.
    constexpr std::array<int, 3> playingRed{64, 96, 112};
    for (unsigned frame = 0; frame < 3; ++frame) {
        require(gpu.render({regs, {}, true, false}, true).readbackQueued, "Playing GPU feedback frame rejected");
        checkRawGolden(readBack(gpu, frame), {playingRed[frame], 0, 0, 255});
    }

    // S5: Pause (running = false): paused redraws MUST reproduce frame 2's picture (112),
    // holding frame 1's feedback texture (0.375) without advancing to frame 2's captured 0.4375!
    for (unsigned p = 0; p < 3; ++p) {
        require(gpu.render({regs, {}, false, false}, true).readbackQueued, "Paused GPU feedback readback rejected");
        checkRawGolden(readBack(gpu, 3 + p), {112, 0, 0, 255});
    }

    // Resume playing (running = true): advances to frame 2's captured 0.4375 -> red = 120, then 124!
    require(gpu.render({regs, {}, true, false}, true).readbackQueued, "Resumed GPU feedback frame 0 rejected");
    checkRawGolden(readBack(gpu, 6), {120, 0, 0, 255});
    require(gpu.render({regs, {}, true, false}, true).readbackQueued, "Resumed GPU feedback frame 1 rejected");
    checkRawGolden(readBack(gpu, 7), {124, 0, 0, 255});
}
}

int main() {
    try {
        offlineFeedbackExportGolden();
        gpuFeedbackPauseHoldAndBudget();
        std::cout << "Offline GPU feedback tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
