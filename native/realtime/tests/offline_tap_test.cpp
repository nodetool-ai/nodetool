#include "nodetool/realtime/offline.h"
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#define STB_IMAGE_IMPLEMENTATION
#define STB_IMAGE_STATIC
#define STBI_ONLY_PNG
#include <stb_image.h>

namespace {
using namespace nt::realtime;

void require(bool condition, const char* message) {
    if (!condition) { throw std::runtime_error(message); }
}

std::string readFile(const std::filesystem::path& path) {
    std::ifstream stream(path, std::ios::binary);
    require(bool(stream), "Missing fixture or exported file");
    return {std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>()};
}

struct TempDir {
    std::filesystem::path path;
    TempDir() {
        path = std::filesystem::temp_directory_path() /
            ("nt-offline-tap-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        require(std::filesystem::create_directory(path), "Cannot create temp directory");
    }
    ~TempDir() { std::error_code ignored; std::filesystem::remove_all(path, ignored); }
    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;
    TempDir(TempDir&&) = delete;
    TempDir& operator=(TempDir&&) = delete;
};

std::array<int, 4> readPixel0(const std::string& png) {
    int w = 0, h = 0, ch = 0;
    std::unique_ptr<stbi_uc, decltype(&stbi_image_free)> pixels(
        stbi_load_from_memory(reinterpret_cast<const stbi_uc*>(png.data()),
                              static_cast<int>(png.size()), &w, &h, &ch, 4),
        &stbi_image_free);
    require(pixels && w == 4 && h == 4, "Invalid exported PNG");
    std::array<int, 4> first{pixels.get()[0], pixels.get()[1], pixels.get()[2], pixels.get()[3]};
    for (int i = 1; i < 16; ++i) {
        for (int c = 0; c < 4; ++c) {
            require(std::abs(static_cast<int>(pixels.get()[i * 4 + c]) - first[c]) <= 1,
                    "Expected uniform frame pixels");
        }
    }
    return first;
}

void assertPixelNear(const std::array<int, 4>& actual, const std::array<int, 4>& expected, int tol, const char* msg) {
    for (int c = 0; c < 4; ++c) {
        if (std::abs(actual[c] - expected[c]) > tol) { throw std::runtime_error(msg); }
    }
}

std::string frameName(std::uint64_t frame) {
    const auto number = std::to_string(frame);
    return "frame-" + std::string(6 - number.size(), '0') + number + ".png";
}

// Reads interleaved stereo IEEE-754 float32 samples from the exported WAV file
// (written by offline.cpp: 58-byte RIFF/WAVEfmt/fact/data header).
std::vector<float> readWavStereoFloat32(const std::string& wav) {
    require(wav.size() >= 58 && wav.substr(0, 4) == "RIFF" && wav.substr(50, 4) == "data",
            "Unexpected WAV header layout");
    const auto dataBytes = wav.size() - 58;
    require(dataBytes % 8 == 0, "Unexpected stereo float32 WAV payload size");
    const std::size_t floats = dataBytes / 4;
    std::vector<float> out(floats);
    for (std::size_t i = 0; i < floats; ++i) {
        const auto off = 58 + i * 4;
        const std::uint32_t bits =
            static_cast<std::uint8_t>(wav[off]) |
            (static_cast<std::uint32_t>(static_cast<std::uint8_t>(wav[off + 1])) << 8u) |
            (static_cast<std::uint32_t>(static_cast<std::uint8_t>(wav[off + 2])) << 16u) |
            (static_cast<std::uint32_t>(static_cast<std::uint8_t>(wav[off + 3])) << 24u);
        out[i] = std::bit_cast<float>(bits);
    }
    return out;
}

double wavWindowRms(const std::vector<float>& interleavedStereo, std::size_t startFrame, std::size_t frames) {
    require((startFrame + frames) * 2 <= interleavedStereo.size(), "WAV window out of bounds");
    double sumSq = 0.0;
    for (std::size_t f = 0; f < frames; ++f) {
        const double l = interleavedStereo[(startFrame + f) * 2];
        const double r = interleavedStereo[(startFrame + f) * 2 + 1];
        sumSq += l * l + r * r;
    }
    return std::sqrt(sumSq / static_cast<double>(frames * 2));
}

} // namespace

int main() {
    try {
        TempDir dir;
        const auto fixturePath = std::filesystem::path(NT_FIXTURES) / "offline-tap.json";
        auto plan = Plan::parse(readFile(fixturePath));

        // 0.25 s at 60 fps = 15 frames.
        // t < 0.1 s (frames 0..5): silence -> post-filter level = 0 -> glow red = round(0.25 * 255) = 64.
        // t >= 0.1 s (frames 8..14): 500 Hz sine through 1500 Hz lowpass -> RMS ~ 0.70 -> glow red = round(0.25 * (1 + 0.70) * 255) ~ 108.
        const bool useSoftware =
#if defined(__APPLE__)
            false;
#else
            true;
#endif
        const auto runA = dir.path / "run-a";
        const auto runB = dir.path / "run-b";
        OfflineOptions optsA{"0.25", "60", runA, NT_GPU_CATALOG, {}, useSoftware};
        const auto resA = runOffline(plan.dump(), optsA);
        require(!resA.error && resA.frames == 15,
                resA.error ? (resA.error->node + "/" + resA.error->reason + ": " + resA.error->detail).c_str()
                           : "Offline tap export failed");

        OfflineOptions optsB{"0.25", "60", runB, NT_GPU_CATALOG, {}, useSoftware};
        const auto resB = runOffline(plan.dump(), optsB);
        require(!resB.error && resB.frames == 15, "Repeated offline tap export failed");

        // Verify manifest counters: zero late and zero stale reads offline.
        const auto manifest = Plan::parse(readFile(runA / "manifest.json"));
        require(manifest.at("analysisEntries").get<std::uint64_t>() > 0, "Expected analysis entries in manifest");
        require(manifest.at("analysisLateReads").get<std::uint64_t>() == 0, "Expected zero late reads offline");
        require(manifest.at("analysisStaleReads").get<std::uint64_t>() == 0, "Expected zero stale reads offline");
        require(readFile(runA / "manifest.json") == readFile(runB / "manifest.json"), "Manifest repeat mismatch");
        require(readFile(runA / "audio.wav") == readFile(runB / "audio.wav"), "Audio WAV repeat mismatch");

        // S17: Assert 1-refresh timing bound directly around the 100 ms tone transition
        // against the exported WAV's exact 128-sample analysis window at each frame:
        // - Frame 5 (83.3 ms, sample 4000, last quantum [3840, 3968)): silent -> red = 64.
        // - Frame 6 (100.0 ms, sample 4800, last quantum [4608, 4736)): still silent -> red = 64.
        // - Frame 7 (116.7 ms, sample 5600, 1 refresh period after 100 ms, last quantum [5376, 5504)):
        //   MUST already reflect the active tone's WAV RMS (a 2..5 frame delay fails here!).
        // - Frame 12 (200.0 ms, sample 9600, last quantum [9472, 9600)): steady active tone.
        const auto wavSamples = readWavStereoFloat32(readFile(runA / "audio.wav"));
        const auto expectedRedForQuantum = [&](std::size_t endFrame) {
            const double rms = wavWindowRms(wavSamples, endFrame - 128, 128);
            // solid red = 0.25, mixer.add adds 0.25 * level -> 0.25 * (1 + rms) in encoded-sdr.
            return static_cast<int>(std::lround(std::clamp(0.25 * (1.0 + rms), 0.0, 1.0) * 255.0));
        };

        const auto frame5Pixel = readPixel0(readFile(runA / frameName(5)));
        const auto frame6Pixel = readPixel0(readFile(runA / frameName(6)));
        const auto frame7Png = readFile(runA / frameName(7));
        const auto frame7Pixel = readPixel0(frame7Png);
        require(frame7Png == readFile(runB / frameName(7)), "Transition frame 7 repeat mismatch");

        const int exp5 = expectedRedForQuantum(3968);
        const int exp6 = expectedRedForQuantum(4736);
        const int exp7 = expectedRedForQuantum(5504);
        require(exp5 == 64 && exp6 == 64 && exp7 >= 100, "Unexpected WAV RMS around 100 ms transition");
        assertPixelNear(frame5Pixel, {exp5, 0, 0, 255}, 2, "Frame 5 (83.3 ms) did not match WAV silent golden");
        assertPixelNear(frame6Pixel, {exp6, 0, 0, 255}, 2, "Frame 6 (100.0 ms) did not match WAV pre-tone golden");
        assertPixelNear(frame7Pixel, {exp7, 0, 0, 255}, 3, "S17: Frame 7 (1 refresh after 100 ms tone start) missed 1-refresh timing bound");
        require(frame7Pixel[0] - frame6Pixel[0] >= 35, "S17: Level->Glow did not brighten within 1 refresh of tone onset");

        // Negative control on 1-refresh bound: frame 7 must FAIL the silent/pre-tone golden.
        bool rejectedDelayedFrame7 = false;
        try {
            assertPixelNear(frame7Pixel, {64, 0, 0, 255}, 2, "expected failure");
        } catch (const std::runtime_error&) {
            rejectedDelayedFrame7 = true;
        }
        require(rejectedDelayedFrame7, "S17 negative control failed: frame 7 matched silent golden");

        // Check silent golden (frame 2: t = 0.033s) and active tone golden (frame 12: t = 0.20s).
        const auto silentPng = readFile(runA / frameName(2));
        const auto loudPng = readFile(runA / frameName(12));
        require(silentPng == readFile(runB / frameName(2)), "Silent frame repeat mismatch");
        require(loudPng == readFile(runB / frameName(12)), "Loud frame repeat mismatch");

        const auto silentPixel = readPixel0(silentPng);
        const auto loudPixel = readPixel0(loudPng);
        const int exp12 = expectedRedForQuantum(9600);
        assertPixelNear(silentPixel, {64, 0, 0, 255}, 2, "Silent frame did not match baseline red=64 golden");
        assertPixelNear(loudPixel, {exp12, 0, 0, 255}, 3, "Loud frame did not match post-filter Level->Glow WAV golden");
        require(loudPixel[0] - silentPixel[0] >= 35, "Level->Glow did not brighten frame during tone");

        // Negative control 1: loud frame must FAIL the silent golden.
        bool rejectedWrongGolden = false;
        try {
            assertPixelNear(loudPixel, {64, 0, 0, 255}, 2, "expected failure");
        } catch (const std::runtime_error&) {
            rejectedWrongGolden = true;
        }
        require(rejectedWrongGolden, "Negative control failed: loud frame matched silent golden");

        // Negative control 2 (post-filter verification): drop lowpass cutoff to 80 Hz
        // so the 500 Hz tone is heavily attenuated -> Level drops -> frame 12 must NOT reach loud golden!
        auto attenuated = plan;
        attenuated["params"][2]["value"] = 80;
        const auto runAtten = dir.path / "run-attenuated";
        OfflineOptions optsAtten{"0.25", "60", runAtten, NT_GPU_CATALOG, {}, useSoftware};
        const auto resAtten = runOffline(attenuated.dump(), optsAtten);
        require(!resAtten.error && resAtten.frames == 15, "Attenuated offline tap export failed");
        const auto attenPixel = readPixel0(readFile(runAtten / frameName(12)));
        require(attenPixel[0] < 72, "Post-filter negative control failed: 80 Hz lowpass should suppress Glow");

        std::cout << "Offline tap (post-filter Level -> Glow) golden checks passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
