#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/dsp.h"
#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/offline.h"
#include "nodetool/realtime/plan.h"
#include "nodetool/realtime/render.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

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
            ("nt-feedback-test-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        require(std::filesystem::create_directory(path), "Cannot create temp directory");
    }
    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;
    TempDir(TempDir&&) = delete;
    TempDir& operator=(TempDir&&) = delete;
    ~TempDir() { std::error_code ignored; std::filesystem::remove_all(path, ignored); }
};

bool bitsEqual(std::span<const float> a, std::span<const float> b) noexcept {
    if (a.size() != b.size()) { return false; }
    for (std::size_t i = 0; i < a.size(); ++i) {
        if (std::bit_cast<std::uint32_t>(a[i]) != std::bit_cast<std::uint32_t>(b[i])) { return false; }
    }
    return true;
}

Registry feedbackRegistry() {
    Registry reg;
    registerControlOperations(reg);
    registerAudioKernels(reg);
    registerFeedbackModules(reg);
    reg.modules.emplace("solid", ModuleDefinition{{}, 1, false});
    reg.modules.emplace("copy", ModuleDefinition{{{"src", {"linear", "premultiplied", std::nullopt}}}, 1, false});
    reg.modules.emplace("mix", ModuleDefinition{
        {{"a", {"linear", "premultiplied", std::nullopt}}, {"b", {"linear", "premultiplied", std::nullopt}}}, 1, false});
    return reg;
}

Plan textureContract(const char* format = "rgba16float", const char* colorSpace = "linear") {
    return {{"format", format}, {"size", {{"kind", "session"}}}, {"colorSpace", colorSpace}, {"alpha", "premultiplied"}};
}

Plan baseRenderPlan(unsigned width = 4, unsigned height = 4) {
    return {{"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", width}, {"height", height}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {{"registers", 1}, {"ops", {
            {{"node", "k0"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}}
        }}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}};
}

// Builds: fb(FrameDelay <- accum) + solid(retained) -> accum(mix(solid, fb)) -> present(accum)
Plan renderFeedbackPlan(unsigned revision = 1, unsigned width = 4, unsigned height = 4, const char* fbFormat = "rgba16float") {
    auto plan = baseRenderPlan(width, height);
    plan["revision"] = revision;
    plan["render"]["passes"] = {
        {{"node", "fb"}, {"module", FRAME_DELAY_MODULE}, {"inputs", {{"source", "accum"}}},
         {"uniforms", Plan::array()}, {"retention", "volatile"}, {"output", textureContract(fbFormat)}},
        {{"node", "solid"}, {"module", "solid"}, {"inputs", Plan::object()},
         {"uniforms", {0}}, {"retention", "retained"}, {"output", textureContract(fbFormat)}},
        {{"node", "accum"}, {"module", "mix"}, {"inputs", {{"a", "solid"}, {"b", "fb"}}},
         {"uniforms", {0}}, {"retention", "volatile"}, {"output", textureContract(fbFormat)}}
    };
    plan["render"]["present"] = {{"source", "accum"}, {"colorSpace", "linear"}};
    return plan;
}

// Builds: player(1 quantum impulse of 1.0, then 0) + bd(BlockDelay <- mix) -> mix(1.0*player + 0.5*bd) -> sink
Plan audioFeedbackPlan(unsigned delayFrames = 128, unsigned revision = 1, unsigned channels = 2) {
    const std::string layout = channels == 1 ? "mono" : "stereo";
    return {{"schemaVersion", 1}, {"revision", revision},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", layout}, {"width", 4}, {"height", 4}, {"seed", 7}}},
        {"params", {
            {{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
            {{"slot", 1}, {"node", "mix"}, {"field", "level1"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
            {{"slot", 2}, {"node", "mix"}, {"field", "level2"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}}
        }},
        {"slots", {{{"id", "impulse"}, {"kind", "buffer"}, {"source", "fixture"}, {"channels", layout}}}},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {
                {{"id", 0}, {"channels", layout}},
                {{"id", 1}, {"channels", layout}},
                {{"id", 2}, {"channels", layout}}
            }},
            {"nodes", {
                {{"node", "player"}, {"kernel", "sample-player"}, {"bufferSlot", "impulse"}, {"stateVersion", 1},
                 {"in", Plan::array()}, {"out", {0}}, {"params", {0}}},
                {{"node", "bd"}, {"kernel", BLOCK_DELAY_KERNEL}, {"delayFrames", delayFrames}, {"stateVersion", 1},
                 {"in", {{{"node", "mix"}, {"output", 0}}}}, {"out", {1}}, {"params", Plan::array()}},
                {{"node", "mix"}, {"kernel", "mix"}, {"stateVersion", 1},
                 {"in", {{{"node", "player"}, {"output", 0}}, {{"node", "bd"}, {"output", 0}}}}, {"out", {2}}, {"params", {1, 2}}}
            }},
            {"sinks", {{{"node", "out"}, {"buffer", 2}, {"kind", "device"}, {"subgraphHash", "feed0123456789ab"}}}}
        }}};
}

std::vector<AudioBufferSlot> impulsePcm(unsigned channels = 2) {
    // 1 quantum of 1.0 (L) / -1.0 (R), followed by silence.
    const std::size_t totalFrames = 1024;
    std::vector<float> samples(totalFrames * channels, 0.0f);
    for (unsigned i = 0; i < 128; ++i) {
        samples[i] = 1.0f;
        if (channels == 2) { samples[totalFrames + i] = -1.0f; }
    }
    return {{"impulse", 48000, channels, std::move(samples)}};
}

void loaderCycleValidation() {
    const auto reg = feedbackRegistry();

    // 1. Render cycle WITH FrameDelay is accepted.
    const auto validRender = renderFeedbackPlan();
    const auto okRender = loadPlan(validRender.dump(), reg);
    require(okRender.plan != nullptr, "Valid FrameDelay render cycle rejected");

    // 2. Render cycle WITHOUT FrameDelay is rejected (negative control).
    auto noDelayRender = baseRenderPlan();
    noDelayRender["render"]["passes"] = {
        {{"node", "a"}, {"module", "copy"}, {"inputs", {{"src", "b"}}}, {"uniforms", {0}}, {"retention", "volatile"}, {"output", textureContract()}},
        {{"node", "b"}, {"module", "copy"}, {"inputs", {{"src", "a"}}}, {"uniforms", {0}}, {"retention", "volatile"}, {"output", textureContract()}}
    };
    noDelayRender["render"]["present"] = {{"source", "b"}, {"colorSpace", "linear"}};
    const auto badRender = loadPlan(noDelayRender.dump(), reg);
    require(!badRender.plan && badRender.error && badRender.error->reason == "cycle", "Render cycle without FrameDelay was accepted");

    // 3. Retained FrameDelay pass is rejected.
    auto retainedFb = validRender;
    retainedFb["render"]["passes"][0]["retention"] = "retained";
    const auto badRetention = loadPlan(retainedFb.dump(), reg);
    require(!badRetention.plan && badRetention.error && badRetention.error->reason == "retention", "Retained FrameDelay was accepted");

    // 4. Audio cycle WITH BlockDelay (>= 1 quantum) is accepted.
    const auto validAudio = audioFeedbackPlan(128);
    const auto okAudio = loadPlan(validAudio.dump(), reg);
    require(okAudio.plan != nullptr, "Valid BlockDelay audio cycle rejected");

    // 5. Audio cycle WITHOUT BlockDelay is rejected (negative control).
    auto noDelayAudio = validAudio;
    noDelayAudio["audio"]["nodes"][1]["kernel"] = "gain";
    noDelayAudio["audio"]["nodes"][1].erase("delayFrames");
    noDelayAudio["audio"]["nodes"][1]["params"] = {0};
    const auto badAudioCycle = loadPlan(noDelayAudio.dump(), reg);
    require(!badAudioCycle.plan && badAudioCycle.error && badAudioCycle.error->reason == "cycle", "Audio cycle without BlockDelay was accepted");

    // 6. BlockDelay with delayFrames < 1 quantum (127) is rejected by loader and executor.
    const auto shortDelay = audioFeedbackPlan(127);
    const auto badShortLoader = loadPlan(shortDelay.dump(), reg);
    require(!badShortLoader.plan && badShortLoader.error && badShortLoader.error->reason == "delay", "BlockDelay < 1 quantum accepted by loader");
    const auto badShortExec = AudioExecutor::prepare(shortDelay, impulsePcm());
    require(!badShortExec.executor && badShortExec.error && badShortExec.error->reason == "delay", "BlockDelay < 1 quantum accepted by AudioExecutor");

    // 7. A6/S10: BlockDelay missing delayFrames is rejected by BOTH loadPlan() and AudioExecutor.
    auto missingDelay = validAudio;
    missingDelay["audio"]["nodes"][1].erase("delayFrames");
    const auto badMissingLoader = loadPlan(missingDelay.dump(), reg);
    require(!badMissingLoader.plan && badMissingLoader.error && badMissingLoader.error->reason == "delay",
        "A6/S10: loadPlan accepted BlockDelay without delayFrames");
    const auto badMissing = AudioExecutor::prepare(missingDelay, impulsePcm());
    require(!badMissing.executor && badMissing.error && badMissing.error->reason == "delay",
        "BlockDelay without delayFrames accepted by AudioExecutor");

    // 8. A9/S11: Circular input-relative size across FrameDelay is rejected by BOTH loadPlan() and RenderSchedule.
    auto sizeCycle = validRender;
    sizeCycle["render"]["passes"][0]["output"]["size"] = {{"kind", "input"}, {"input", "source"}, {"scale", 1.0}};
    sizeCycle["render"]["passes"][2]["output"]["size"] = {{"kind", "input"}, {"input", "b"}, {"scale", 1.0}};
    const auto badSizeLoader = loadPlan(sizeCycle.dump(), reg);
    require(!badSizeLoader.plan && badSizeLoader.error && badSizeLoader.error->reason == "size",
        "A9/S11: loadPlan accepted circular input-relative dimensions");
    const auto badSize = RenderSchedule::prepare(sizeCycle, reg);
    require(!badSize.schedule && badSize.error && badSize.error->reason == "size",
        "Circular input-relative size cycle accepted by RenderSchedule");
}

void blockDelayReferenceBytesAndSwapFollow() {
    // 1. Exact IEEE-754 float32 reference bytes for 1-quantum feedback loop:
    // Q0: 1.0, Q1: 0.5, Q2: 0.25, Q3: 0.125, Q4: 0.0625 (L positive, R negative).
    const auto plan1 = audioFeedbackPlan(128, 1, 2);
    auto prepared = AudioExecutor::prepare(plan1, impulsePcm(2));
    require(prepared.executor != nullptr, "BlockDelay 1-quantum prepare failed");
    auto& engine = *prepared.executor;

    constexpr std::array<float, 5> expected{1.0f, 0.5f, 0.25f, 0.125f, 0.0625f};
    std::vector<float> referenceBytes;
    referenceBytes.reserve(std::size_t{5} * 256);

#ifndef NT_SANITIZED
    require(nt::testing::countsAnAllocation(), "Allocation counter positive control failed");
#endif
    for (std::size_t q = 0; q < expected.size(); ++q) {
#ifndef NT_SANITIZED
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        const auto res = engine.process();
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        require(nt::testing::allocations == 0, "BlockDelay allocated on audio thread");
#endif
        require(res.accepted && res.nonFiniteSamples == 0, "BlockDelay quantum rejected");
        const auto out = engine.sink(0);
        require(out.size() == 256, "Unexpected stereo sink size");
        for (unsigned i = 0; i < 128; ++i) {
            require(out[i] == expected[q], "Left channel feedback sample mismatch at q=" + std::to_string(q));
            require(out[128 + i] == -expected[q], "Right channel feedback sample mismatch at q=" + std::to_string(q));
        }
        if (q == 0) {
            // Negative control: corrupted reference byte fails comparison.
            std::array<float, 256> corrupted{};
            std::copy_n(out.begin(), corrupted.size(), corrupted.begin());
            corrupted[0] = 0.0f;
            require(!bitsEqual(corrupted, out), "Audio reference byte negative control failed");
        }
        referenceBytes.insert(referenceBytes.end(), out.begin(), out.end());
    }

    // 2. Non-multiple-of-quantum BlockDelay (192 frames = 1.5 quanta, >= 1 quantum):
    // Impulse on frames 0..127 -> delayed output starts at frame 192 (Q1 offset 64).
    const auto plan192 = audioFeedbackPlan(192, 1, 1);
    auto prep192 = AudioExecutor::prepare(plan192, impulsePcm(1));
    require(prep192.executor != nullptr, "BlockDelay 192-frame prepare failed");
    auto& e192 = *prep192.executor;
    require(e192.process().accepted, "192 Q0 failed"); // frames 0..127: 1.0
    for (unsigned i = 0; i < 128; ++i) { require(e192.sink(0)[i] == 1.0f, "192 Q0 mismatch"); }
    require(e192.process().accepted, "192 Q1 failed"); // frames 128..191: 0.0, frames 192..255: 0.5
    for (unsigned i = 0; i < 64; ++i) { require(e192.sink(0)[i] == 0.0f, "192 Q1 first half mismatch"); }
    for (unsigned i = 64; i < 128; ++i) { require(e192.sink(0)[i] == 0.5f, "192 Q1 second half mismatch"); }
    require(e192.process().accepted, "192 Q2 failed"); // frames 256..319: 0.5, frames 320..383: 0.0
    for (unsigned i = 0; i < 64; ++i) { require(e192.sink(0)[i] == 0.5f, "192 Q2 first half mismatch"); }
    for (unsigned i = 64; i < 128; ++i) { require(e192.sink(0)[i] == 0.0f, "192 Q2 second half mismatch"); }

    // 3. A2/S3: Mid-quantum NT_DSP_RESET at offsets 1, 64, 127 (128-frame delay) and offset 64 (192-frame delay)
    // must discard pre-reset samples from capture so they are NEVER replayed in the next quantum.
    for (const unsigned offset : {1u, 64u, 127u}) {
        auto resetPlan = audioFeedbackPlan(128, 1, 1);
        // Constant 1.0 input across all quanta so pre-reset vs post-reset is unambiguous.
        std::vector<float> ones(1024, 1.0f);
        auto prepReset = AudioExecutor::prepare(resetPlan, {{"impulse", 48000, 1, ones}});
        require(prepReset.executor != nullptr, "Mid-quantum reset prepare failed");
        auto& er = *prepReset.executor;
        // Q0: output 1.0, captured into ring.
        require(er.process().accepted, "Reset test Q0 failed");
        // Q1: reset at `offset` (streamFrame 128 + offset). Mix input is 1.0 + 0.5*bd.
        // Frames [0, offset): bd emits 1.0 -> mix outputs 1.5 (PRE-RESET, MUST BE DISCARDED!).
        // Frames [offset, 128): bd emits 0.0 -> mix outputs 1.0 (POST-RESET, MUST BE CAPTURED!).
        const std::array<AudioEvent, 1> evt{{{128u + offset, 1, NT_DSP_RESET, 0.0}}};
        require(er.process({}, evt).accepted, "Reset test Q1 failed");
        for (unsigned i = 0; i < offset; ++i) {
            require(er.sink(0)[i] == 1.5f, "Q1 pre-reset sample wrong at offset=" + std::to_string(offset));
        }
        for (unsigned i = offset; i < 128; ++i) {
            require(er.sink(0)[i] == 1.0f, "Q1 post-reset sample wrong at offset=" + std::to_string(offset));
        }
        // Q2: frames [0, offset) must see bd=0.0 (pre-reset discarded -> mix=1.0),
        // frames [offset, 128) must see bd=1.0 (post-reset captured -> mix=1.5).
        require(er.process().accepted, "Reset test Q2 failed");
        for (unsigned i = 0; i < offset; ++i) {
            require(er.sink(0)[i] == 1.0f,
                "A2/S3: Q2 replayed pre-reset sample at frame " + std::to_string(i) + " (offset=" + std::to_string(offset) + ")");
        }
        for (unsigned i = offset; i < 128; ++i) {
            require(er.sink(0)[i] == 1.5f,
                "A2/S3: Q2 lost post-reset sample at frame " + std::to_string(i) + " (offset=" + std::to_string(offset) + ")");
        }
    }
    // Same mid-quantum reset check for 192-frame delay (offset 64):
    // Post-reset samples start at frame 128+64=192 -> emerge at 192+192=384 (Q3 frame 0),
    // so Q2 (frames 256..383) must see bd=0.0 across ALL 128 frames!
    {
        auto resetPlan192 = audioFeedbackPlan(192, 1, 1);
        std::vector<float> ones(1024, 1.0f);
        auto prepR192 = AudioExecutor::prepare(resetPlan192, {{"impulse", 48000, 1, ones}});
        require(prepR192.executor != nullptr, "192 reset prepare failed");
        auto& er = *prepR192.executor;
        require(er.process().accepted, "192 reset Q0 failed");
        const std::array<AudioEvent, 1> evt{{{128u + 64u, 1, NT_DSP_RESET, 0.0}}};
        require(er.process({}, evt).accepted, "192 reset Q1 failed");
        require(er.process().accepted, "192 reset Q2 failed");
        for (unsigned i = 0; i < 128; ++i) {
            require(er.sink(0)[i] == 1.0f, "A2/S3: 192-frame delay replayed pre-reset sample in Q2");
        }
        require(er.process().accepted, "192 reset Q3 failed");
        for (unsigned i = 0; i < 64; ++i) {
            require(er.sink(0)[i] == 1.5f, "A2/S3: 192-frame delay lost post-reset sample in Q3[0..63]");
        }
    }
    // A5/S2 & AC4/SC4: O(1) logical reset under max-length (480,000 stereo frames = 3.84 MB)
    // burst of 256 resets in 1 quantum (behavioral test without flaky wall-clock gate) +
    // deterministic C-ABI sentinel check proving NT_DSP_RESET does not touch ring memory.
    {
        auto maxPlan = audioFeedbackPlan(480000, 1, 2);
        auto prepMax = AudioExecutor::prepare(maxPlan, impulsePcm(2));
        require(prepMax.executor != nullptr, "Max-length BlockDelay prepare failed");
        std::vector<AudioEvent> burst;
        burst.reserve(256);
        for (unsigned i = 0; i < 256; ++i) {
            burst.push_back({i / 2u, 1, NT_DSP_RESET, 0.0});
        }
        const auto res = prepMax.executor->process({}, burst);
        require(res.accepted && res.consumedEvents == 256, "Max-length BlockDelay reset burst rejected");
        const auto s = prepMax.executor->sink(0);
        for (unsigned i = 0; i < 128; ++i) {
            require(s[i] == 1.0f && s[128 + i] == -1.0f,
                "A5/S2: max-length BlockDelay reset burst leaked non-zero feedback");
        }

        // Deterministic O(1) verification directly on the C ABI: plant a known sentinel float
        // in the untouched tail of the ring buffer and verify 256 NT_DSP_RESET events leave
        // every sentinel untouched while emitting exact zeros.
        const nt_dsp_kernel* desc = nt_dsp_builtin("block-delay");
        require(desc != nullptr, "Missing BlockDelay C ABI kernel");
        constexpr std::uint32_t delay = 4096;
        constexpr std::uint32_t quantum = 128;
        const nt_dsp_config cfg{48000, quantum, 1, 1, delay};
        const std::size_t stateBytes = desc->state_size(&cfg);
        constexpr std::size_t ringBytes = std::size_t{delay} * sizeof(float);
        require(stateBytes > ringBytes, "BlockDelay state_size smaller than ring storage");
        struct alignas(NT_DSP_STATE_ALIGNMENT) AlignedChunk { std::byte data[NT_DSP_STATE_ALIGNMENT]; };
        std::vector<AlignedChunk> raw((stateBytes + sizeof(AlignedChunk) - 1) / sizeof(AlignedChunk));
        desc->init(raw.data(), &cfg);
        auto* bytePtr = reinterpret_cast<std::byte*>(raw.data());
        auto* ringPtr = reinterpret_cast<float*>(bytePtr + (stateBytes - ringBytes));
        constexpr std::uint32_t sentinelOffset = 256;
        constexpr float sentinel = 1234.5f;
        for (std::uint32_t i = sentinelOffset; i < delay; ++i) {
            ringPtr[i] = sentinel;
        }
        std::array<float, quantum> outBuf{};
        std::array<float*, 1> outPtrs{outBuf.data()};
        std::vector<nt_dsp_event> cBurst;
        cBurst.reserve(256);
        for (std::uint32_t i = 0; i < 256; ++i) {
            cBurst.push_back({i / 2u, NT_DSP_RESET, 0.0});
        }
        nt_dsp_args args{};
        args.frames = quantum;
        args.in = nullptr;
        args.out = outPtrs.data();
        args.events = cBurst.data();
        args.event_count = static_cast<std::uint32_t>(cBurst.size());
        desc->process(raw.data(), &args);
        for (float sample : outBuf) {
            require(sample == 0.0f, "AC4/SC4: logical reset emitted non-zero sample");
        }
        for (std::uint32_t i = sentinelOffset; i < delay; ++i) {
            require(ringPtr[i] == sentinel, "AC4/SC4: NT_DSP_RESET touched untouched ring memory (O(delay) write)");
        }
    }

    // 4. AudioStateStore swap state follow across plan swaps (section 11.3):
    // Run 2 quanta on planA, swap to planB (with renumbered buffers!) and verify
    // quanta 2..4 are bit-identical to the unswapped reference run.
    AudioStateStore store;
    auto prepA = AudioExecutor::prepare(plan1, impulsePcm(2), {256ull * 1024 * 1024, 4096, &store});
    require(prepA.executor != nullptr && prepA.executor->linkedStates() == 0, "Swap planA prepare failed");
    store.commit();
    std::vector<float> swappedBytes;
    swappedBytes.reserve(std::size_t{5} * 256);
    for (unsigned q = 0; q < 2; ++q) {
        require(prepA.executor->process().accepted, "planA quantum failed");
        const auto s = prepA.executor->sink(0);
        swappedBytes.insert(swappedBytes.end(), s.begin(), s.end());
    }

    // Build planB with identical state keys but permuted buffer IDs (0->2, 1->0, 2->1).
    auto planB = audioFeedbackPlan(128, 2, 2);
    planB["audio"]["nodes"][0]["out"] = {2};
    planB["audio"]["nodes"][1]["out"] = {0};
    planB["audio"]["nodes"][2]["out"] = {1};
    planB["audio"]["sinks"][0]["buffer"] = 1;
    auto prepB = AudioExecutor::prepare(planB, impulsePcm(2), {256ull * 1024 * 1024, 4096, &store});
    require(prepB.executor != nullptr && prepB.executor->linkedStates() == 3,
        "Swap planB must link player, block-delay, and mix state");
    store.commit();
    prepB.executor->continueAt(256);
    prepA.executor.reset();
    require(store.collect() == 0, "Linked BlockDelay state must survive old plan retirement");
    for (unsigned q = 2; q < 5; ++q) {
        require(prepB.executor->process().accepted, "planB quantum failed");
        const auto s = prepB.executor->sink(0);
        swappedBytes.insert(swappedBytes.end(), s.begin(), s.end());
    }
    require(bitsEqual(swappedBytes, referenceBytes),
        "BlockDelay swap output differs from unswapped bit-exact reference");

    // 5. Changing delayFrames (structural param) breaks the state key and starts cleared.
    auto planC = audioFeedbackPlan(256, 3, 2);
    auto prepC = AudioExecutor::prepare(planC, impulsePcm(2), {256ull * 1024 * 1024, 4096, &store});
    require(prepC.executor != nullptr && prepC.executor->linkedStates() == 2,
        "Changing BlockDelay delayFrames must break state key for bd only");
    store.commit();
    prepC.executor->continueAt(640);
    prepB.executor.reset();
    require(store.collect() == 1, "Old BlockDelay state block should be reclaimed");
    // Player is past its 128-frame impulse (at frame 640 -> silence) and bd starts cleared -> output is silence.
    require(prepC.executor->process().accepted, "planC quantum failed");
    for (float sample : prepC.executor->sink(0)) {
        require(sample == 0.0f, "Fresh BlockDelay state after structural change was not cleared");
    }

    // 6. Rejected candidate leaves AudioStateStore untouched.
    const auto storeSizeBefore = store.size();
    auto badCandidate = audioFeedbackPlan(64, 4, 2);
    auto prepBad = AudioExecutor::prepare(badCandidate, impulsePcm(2), {256ull * 1024 * 1024, 4096, &store});
    require(!prepBad.executor, "Invalid candidate accepted");
    store.discard();
    require(store.size() == storeSizeBefore, "Rejected candidate mutated AudioStateStore");

    // 7. Offline fixture export (`feedback-audio.json`) is deterministic across runs.
    TempDir dir;
    const auto fixtureJson = readFile(std::filesystem::path(NT_FIXTURES) / "feedback-audio.json");
    const OfflineOptions opt1{"0.05", "60", dir.path / "run1"};
    const OfflineOptions opt2{"0.05", "60", dir.path / "run2"};
    const auto r1 = runOffline(fixtureJson, opt1);
    const auto r2 = runOffline(fixtureJson, opt2);
    require(!r1.error && !r2.error && r1.samples == 2400, "feedback-audio.json offline export failed");
    const auto wav1 = readFile(opt1.output / "audio.wav");
    const auto wav2 = readFile(opt2.output / "audio.wav");
    require(wav1 == wav2 && wav1.size() > 58, "feedback-audio.json WAV repeat bytes differ");
}

void frameDelayScheduleBudgetPauseAndSwapFollow() {
    const auto reg = feedbackRegistry();
    const auto plan = renderFeedbackPlan(1, 4, 4, "rgba16float");
    // Exact budget math (4x4 rgba16float = 4 * 4 * 8 = 128 bytes per texture):
    // - fb pair: 2 textures = 256 bytes
    // - solid (retained): 1 texture = 128 bytes
    // - accum (volatile): 1 texture = 128 bytes
    // Total = 512 bytes.
    constexpr std::size_t exactBudget = std::size_t{4} * 128;

    // 1. Budget accounting: exact budget succeeds, 1 byte less rejects and leaves store untouched.
    RenderStateStore store;
    const auto underBudget = RenderSchedule::prepare(plan, reg, {exactBudget - 1, 0, &store});
    require(!underBudget.schedule && underBudget.error && underBudget.error->reason == "budget",
        "Feedback pair exceeding budget by 1 byte was accepted");
    require(store.size() == 0, "Rejected feedback schedule mutated RenderStateStore");

    auto prep1 = RenderSchedule::prepare(plan, reg, {exactBudget, 0, &store});
    require(prep1.schedule != nullptr, "Exact feedback budget was rejected");
    store.commit();
    auto& s1 = *prep1.schedule;
    require(s1.textureBytes() == exactBudget && s1.textures().size() == 4,
        "Feedback pair + pool texture accounting incorrect");
    require(s1.linkedFeedbackPairs() == 0 && s1.linkedRetainedOutputs() == 0 &&
            store.feedbackCount() == 1 && store.retainedCount() == 1,
        "Initial store entry counts incorrect");
    const auto fbCands = s1.outputCandidates(0);
    require(fbCands.size() == 2 && fbCands[0] != fbCands[1], "FrameDelay must expose 2 distinct texture candidates");
    const std::uint64_t fbId0 = s1.textureIds()[fbCands[0]];
    const std::uint64_t fbId1 = s1.textureIds()[fbCands[1]];
    require(fbId0 != 0 && fbId1 != 0 && fbId0 != fbId1, "FrameDelay pair must carry 2 distinct persistent resource IDs");

    // 2. Simulate execution while playing (`running = true`):
    // solid outputs uniform (1.0), mix outputs a + 0.5*b (here we simulate accum = solid + 0.5 * fb),
    // fb copies accum into writeTex, and swaps front on completeFrame(true).
    std::array<ControlValue, 1> regs{{{{1.0, 0, 0, 0}, 1}}};
    std::vector<double> texValues(s1.textures().size(), 0.0);
    constexpr std::array<double, 4> expectedAccum{1.0, 1.5, 1.75, 1.875};

    for (unsigned frame = 0; frame < 3; ++frame) {
#ifndef NT_SANITIZED
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        const auto f = s1.beginFrame({regs, {}, true, false});
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        require(nt::testing::allocations == 0, "Feedback schedule allocated during beginFrame");
#endif
        require(f.accepted && f.present, "Playing feedback frame was not presented");
        // Frame 0 runs solid + accum + fb(capture) = 3; frames 1+ skip retained solid -> 2 commands.
        require(f.commands.size() == (frame == 0 ? 3u : 2u), "Unexpected feedback command count");
        // Verify last command is the feedback capture into writeTex, distinct from fb's readTex.
        const auto& captureCmd = f.commands.back();
        require(captureCmd.pass == 0, "Feedback capture command must run after its producer");
        for (const auto& cmd : f.commands) {
            if (cmd.pass == 1) { // solid
                require(cmd.uniforms.size() >= 1, "Solid pass missing uniform");
                texValues[cmd.output] = cmd.uniforms[0].lanes[0];
            } else if (cmd.pass == 2) { // accum = solid + 0.5 * fb
                require(cmd.inputs.size() >= 2, "Accum pass missing inputs");
                require(cmd.inputs[1] != captureCmd.output, "Feedback read/write hazard on same texture");
                texValues[cmd.output] = texValues[cmd.inputs[0]] + 0.5 * texValues[cmd.inputs[1]];
            } else if (cmd.pass == 0) { // fb capture
                require(cmd.inputs.size() >= 1, "Feedback capture pass missing input");
                texValues[cmd.output] = texValues[cmd.inputs[0]];
            }
        }
        require(std::abs(texValues[f.source] - expectedAccum[frame]) < 1e-12, "Simulated feedback value mismatch");
#ifndef NT_SANITIZED
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        s1.completeFrame(true);
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        require(nt::testing::allocations == 0, "Feedback schedule allocated during completeFrame");
#endif
    }

    // 3. S5: Pause hold (`running = false`):
    // - Unchanged paused frame performs zero work (`present == false`).
    const auto idle = s1.beginFrame({regs, {}, false, false});
    require(idle.accepted && !idle.present && idle.commands.empty(), "Paused feedback frame did GPU work");
    // - Paused redraw at the same time must reproduce Frame 2's picture (reading the SAME
    //   texture Frame 2 read: fbCands[0], producing 1.75), NOT Frame 3's next feedback iteration!
    const auto pausedSame = s1.beginFrame({regs, {}, false, true});
    require(pausedSame.accepted && pausedSame.present, "Paused expose redraw was not presented");
    for (const auto& cmd : pausedSame.commands) {
        require(cmd.pass != 0, "Feedback pass must NOT capture/advance while paused");
        if (cmd.pass == 2) {
            require(cmd.inputs.size() >= 2, "Paused redraw accum pass missing inputs");
            require(cmd.inputs[1] == fbCands[0],
                "S5: paused redraw advanced to newly captured texture instead of reproducing last presented picture");
            texValues[cmd.output] = texValues[cmd.inputs[0]] + 0.5 * texValues[cmd.inputs[1]];
        }
    }
    require(std::abs(texValues[pausedSame.source] - expectedAccum[2]) < 1e-12,
        "S5: paused redraw changed the displayed picture");
    s1.completeFrame(true);
    // - Paused uniform edit re-runs accum reading the SAME held read texture without capturing or swapping.
    regs[0].lanes[0] = 2.0;
    for (unsigned repeat = 0; repeat < 2; ++repeat) {
        const auto paused = s1.beginFrame({regs, {}, false, true});
        require(paused.accepted && paused.present, "Paused edit frame was not presented");
        for (const auto& cmd : paused.commands) {
            require(cmd.pass != 0, "Feedback pass must NOT capture/advance while paused");
            if (cmd.pass == 2) {
                require(cmd.inputs.size() >= 2, "Paused edit accum pass missing inputs");
                require(cmd.inputs[1] == fbCands[0], "Paused edit swapped feedback texture");
            }
        }
        s1.completeFrame(true);
    }
    regs[0].lanes[0] = 1.0;

    // 4. A3/S4 & AC2/SC2 & SC5:
    // - Pre-submit failure (`failedBeforeSubmit`) must preserve committed front & pausedReadIndex
    //   after BOTH odd (3 -> front=1) and even (4 -> front=0) committed frames.
    // - Post-submit failure (`failedAfterSubmit` / conservative `completeFrame(false)`) may have
    //   overwritten the capture target (aliasing pausedReadIndex), so subsequent paused redraw and
    //   running beginFrame MUST be rejected until `acknowledgeFeedbackReset()` after re-clear!
    {
        const auto failedOdd = s1.beginFrame({regs, {}, true, false});
        require(failedOdd.accepted && failedOdd.commands.size() >= 2, "Pre-fail frame after odd commit rejected");
        require(failedOdd.commands.back().pass == 0 && failedOdd.commands.back().output == fbCands[0],
            "Pre-fail frame after odd commit targeted wrong write texture");
        s1.completeFrame(RenderFrameOutcome::failedBeforeSubmit);
        // Paused redraw after pre-submit failure still safely reads fbCands[0] (never overwritten).
        const auto pausedAfterPreFail = s1.beginFrame({regs, {}, false, true});
        require(pausedAfterPreFail.accepted && pausedAfterPreFail.commands.size() >= 1,
            "Paused redraw after pre-submit failure was rejected");
        const auto& pausedAccum = pausedAfterPreFail.commands.back();
        require(pausedAccum.pass == 2 && pausedAccum.inputs.size() >= 2 && pausedAccum.inputs[1] == fbCands[0],
            "Paused redraw after pre-submit failure read wrong texture");
        s1.completeFrame(RenderFrameOutcome::succeeded);
        // Retry must STILL read fbCands[1] and write fbCands[0] (NOT roll back to front=0)!
        const auto retryOdd = s1.beginFrame({regs, {}, true, false});
        require(retryOdd.accepted && retryOdd.commands.size() >= 2, "Retry after odd commit failed");
        const auto& retryOddAccum = retryOdd.commands[retryOdd.commands.size() - 2];
        require(retryOddAccum.pass == 2 && retryOddAccum.inputs.size() >= 2 &&
                retryOddAccum.inputs[1] == fbCands[1] && retryOdd.commands.back().pass == 0 &&
                retryOdd.commands.back().output == fbCands[0],
            "A3/S4: failedBeforeSubmit after odd committed frame rolled back front index");
        s1.completeFrame(RenderFrameOutcome::succeeded); // Now 4 committed frames (even -> front=0).

        const auto failedEven = s1.beginFrame({regs, {}, true, false});
        require(failedEven.accepted && failedEven.commands.size() >= 2, "Pre-fail frame after even commit rejected");
        s1.completeFrame(RenderFrameOutcome::failedBeforeSubmit);
        const auto retryEven = s1.beginFrame({regs, {}, true, false});
        require(retryEven.accepted && retryEven.commands.size() >= 2, "Retry after even commit failed");
        const auto& retryEvenAccum = retryEven.commands[retryEven.commands.size() - 2];
        require(retryEvenAccum.pass == 2 && retryEvenAccum.inputs.size() >= 2 &&
                retryEvenAccum.inputs[1] == fbCands[0] && retryEven.commands.back().pass == 0 &&
                retryEven.commands.back().output == fbCands[1],
            "A3/S4: failedBeforeSubmit after even committed frame corrupted front index");
        s1.completeFrame(RenderFrameOutcome::succeeded); // Now 5 committed frames (odd -> front=1).

        // AC2/SC2: Separate schedule tests post-submit capture failure + paused redraw refusal + reset recovery.
        RenderStateStore postFailStore;
        auto prepPost = RenderSchedule::prepare(renderFeedbackPlan(10, 4, 4, "rgba16float"), reg, {exactBudget, 0, &postFailStore});
        require(prepPost.schedule != nullptr, "Post-fail schedule prepare failed");
        postFailStore.commit();
        auto& sPost = *prepPost.schedule;
        const auto postCands = sPost.outputCandidates(0);
        // Frame 0 succeeds: read=postCands[0], write=postCands[1], advances -> front=1, lastRead=0.
        require(sPost.beginFrame({regs, {}, true, false}).accepted, "Post-fail frame 0 failed");
        sPost.completeFrame(RenderFrameOutcome::succeeded);
        // Frame 1 submits capture write into postCands[0] (aliasing lastRead!), then fails presentation.
        const auto postFailFrame = sPost.beginFrame({regs, {}, true, false});
        require(postFailFrame.accepted && postFailFrame.commands.size() >= 2 &&
                postFailFrame.commands.back().output == postCands[0],
            "Post-fail frame 1 did not target aliased lastRead capture texture");
        sPost.completeFrame(RenderFrameOutcome::failedAfterSubmit);
        // Paused redraw MUST be rejected rather than reading the overwritten postCands[0]!
        const auto pausedAfterPostFail = sPost.beginFrame({regs, {}, false, true});
        require(!pausedAfterPostFail.accepted,
            "AC2/SC2: paused redraw after post-submit failure read overwritten capture texture");
        // Running frame is also refused until backend clears/recreates pair and acknowledges reset.
        require(!sPost.beginFrame({regs, {}, true, false}).accepted,
            "AC2/SC2: running frame accepted before feedback reset acknowledgement");
        sPost.acknowledgeFeedbackReset();
        const auto resumed = sPost.beginFrame({regs, {}, true, false});
        require(resumed.accepted && resumed.commands.size() >= 2 &&
                resumed.commands[resumed.commands.size() - 2].pass == 2 &&
                resumed.commands[resumed.commands.size() - 2].inputs.size() >= 2 &&
                resumed.commands[resumed.commands.size() - 2].inputs[1] == postCands[0],
            "AC2/SC2: schedule did not resume cleanly from cleared texture 0 after acknowledgeFeedbackReset");
        sPost.completeFrame(RenderFrameOutcome::succeeded);
        // SC2_3: Calling acknowledgeFeedbackReset() on a healthy pair at front=1 must be a no-op!
        sPost.acknowledgeFeedbackReset(); // now front=1 (after 1 committed frame above)
        const auto healthyAfterNoopAck = sPost.beginFrame({regs, {}, true, false});
        require(healthyAfterNoopAck.accepted && healthyAfterNoopAck.commands.size() >= 2 &&
                healthyAfterNoopAck.commands[healthyAfterNoopAck.commands.size() - 2].pass == 2 &&
                healthyAfterNoopAck.commands[healthyAfterNoopAck.commands.size() - 2].inputs.size() >= 2 &&
                healthyAfterNoopAck.commands[healthyAfterNoopAck.commands.size() - 2].inputs[1] == postCands[1],
            "SC2_3: acknowledgeFeedbackReset() reset a healthy pair's front index from 1 to 0");
        sPost.completeFrame(RenderFrameOutcome::succeeded);

        // SC2_3: 2-pair schedule where only pair 1 needs reset while pair 2 is healthy at front=1.
        RenderStateStore twoPairStore;
        bool createdPair = false;
        const RenderPassKey keyA{"fbA", FRAME_DELAY_MODULE, {4, 4, RenderFormat::rgba16float},
            RenderColorSpace::linear, RenderAlphaMode::premultiplied};
        const RenderPassKey keyB{"fbB", FRAME_DELAY_MODULE, {4, 4, RenderFormat::rgba16float},
            RenderColorSpace::linear, RenderAlphaMode::premultiplied};
        auto stA = twoPairStore.acquireFeedback(keyA, createdPair);
        auto stB = twoPairStore.acquireFeedback(keyB, createdPair);
        stA->advance(); // front=1
        stB->advance(); // front=1
        stA->invalidate(); // only pair A needs reset; pair B stays healthy at front=1
        auto twoPairPlan = baseRenderPlan(4, 4);
        twoPairPlan["revision"] = 11;
        twoPairPlan["render"]["passes"] = {
            {{"node", "fbA"}, {"module", FRAME_DELAY_MODULE}, {"inputs", {{"source", "mix"}}},
             {"uniforms", Plan::array()}, {"retention", "volatile"}, {"output", textureContract("rgba16float")}},
            {{"node", "fbB"}, {"module", FRAME_DELAY_MODULE}, {"inputs", {{"source", "mix"}}},
             {"uniforms", Plan::array()}, {"retention", "volatile"}, {"output", textureContract("rgba16float")}},
            {{"node", "mix"}, {"module", "mix"}, {"inputs", {{"a", "fbA"}, {"b", "fbB"}}},
             {"uniforms", {0}}, {"retention", "volatile"}, {"output", textureContract("rgba16float")}}
        };
        twoPairPlan["render"]["present"] = {{"source", "mix"}, {"colorSpace", "linear"}};
        auto prepTwo = RenderSchedule::prepare(twoPairPlan, reg, {std::size_t{64} * 1024, 0, &twoPairStore});
        require(prepTwo.schedule != nullptr && prepTwo.schedule->linkedFeedbackPairs() == 2,
            "SC2_3: 2-pair feedback schedule prepare failed");
        twoPairStore.commit();
        auto& sTwo = *prepTwo.schedule;
        require(!sTwo.beginFrame({regs, {}, true, false}).accepted,
            "SC2_3: 2-pair schedule accepted frame while pair A needed reset");
        sTwo.acknowledgeFeedbackReset();
        require(!stA->needsReset() && stA->frontIndex() == 0 && !stB->needsReset() && stB->frontIndex() == 1,
            "SC2_3: acknowledgeFeedbackReset() did not preserve healthy pair B front index while clearing pair A");
        const auto twoCandsA = sTwo.outputCandidates(0);
        const auto twoCandsB = sTwo.outputCandidates(1);
        const auto twoFrame = sTwo.beginFrame({regs, {}, true, false});
        require(twoFrame.accepted && twoFrame.commands.size() == 3 &&
                twoFrame.commands[0].pass == 2 && twoFrame.commands[0].inputs.size() >= 2 &&
                twoFrame.commands[0].inputs[0] == twoCandsA[0] && twoFrame.commands[0].inputs[1] == twoCandsB[1],
            "SC2_3: 2-pair schedule read wrong textures after selective reset acknowledgement");
        sTwo.completeFrame(RenderFrameOutcome::succeeded);
    }

    // 5. Plan swap state follow (section 11.3):
    // Prepare rev 2 with identical FrameDelay key -> links exact same RenderFeedbackState and frontIndex!
    // After 5 playing frames (front flipped 5 times -> frontIndex == 1, so next read is fbId1!).
    auto prep2 = RenderSchedule::prepare(renderFeedbackPlan(2, 4, 4, "rgba16float"), reg, {exactBudget, 0, &store});
    require(prep2.schedule != nullptr, "Swap rev 2 prepare failed");
    store.commit();
    auto& s2 = *prep2.schedule;
    require(s2.linkedFeedbackPairs() == 1 && s2.linkedRetainedOutputs() == 1, "Swap rev 2 did not link feedback pair");
    prep1.schedule.reset();
    require(store.collect() == 0, "Linked feedback state must survive old schedule retirement");
    const auto fb2Cands = s2.outputCandidates(0);
    require(s2.textureIds()[fb2Cands[0]] == fbId0 && s2.textureIds()[fb2Cands[1]] == fbId1,
        "Swapped feedback pair changed persistent resource IDs");
    // A10: assert command count before indexing.
    const auto fAfterSwap = s2.beginFrame({regs, {}, true, false});
    require(fAfterSwap.accepted && fAfterSwap.present && fAfterSwap.commands.size() == 2,
        "Post-swap feedback frame failed or had wrong command count");
    const auto& accumCmd = fAfterSwap.commands[0];
    const auto& capCmd = fAfterSwap.commands[1];
    require(accumCmd.pass == 2 && accumCmd.inputs.size() >= 2 && capCmd.pass == 0, "Post-swap command ordering wrong");
    require(s2.textureIds()[accumCmd.inputs[1]] == fbId1, "Post-swap FrameDelay did not continue from prior front texture");
    require(s2.textureIds()[capCmd.output] == fbId0, "Post-swap FrameDelay did not write back texture");
    s2.completeFrame(true);

    // 6. AC1/SC1 (S6): Separate candidate preparation from committed activation!
    auto noFbPlan = baseRenderPlan(4, 4);
    noFbPlan["revision"] = 5;
    noFbPlan["render"]["passes"] = {
        {{"node", "solid"}, {"module", "solid"}, {"inputs", Plan::object()},
         {"uniforms", {0}}, {"retention", "retained"}, {"output", textureContract("rgba16float")}}
    };
    noFbPlan["render"]["present"] = {{"source", "solid"}, {"colorSpace", "linear"}};

    // 6a. Discarded candidate path: A -> B(format change) discarded -> A MUST preserve A's pair & IDs,
    //     and collect() must reclaim B's discarded candidate IDs!
    {
        auto discardedB = RenderSchedule::prepare(renderFeedbackPlan(3, 4, 4, "rgba8unorm"), reg, {exactBudget, 0, &store});
        require(discardedB.schedule != nullptr && discardedB.schedule->linkedFeedbackPairs() == 0,
            "Discarded format-change candidate failed to prepare");
        const auto discCands = discardedB.schedule->outputCandidates(0);
        const std::uint64_t discId0 = discardedB.schedule->textureIds()[discCands[0]];
        const std::uint64_t discId1 = discardedB.schedule->textureIds()[discCands[1]];
        store.discard();
        discardedB.schedule.reset();
        std::vector<std::uint64_t> discReclaimed;
        const auto hasReclaimed = [&](std::uint64_t id) {
            for (const auto x : discReclaimed) { if (x == id) { return true; } }
            return false;
        };
        // Reclaims discardedB's 2 feedback texture IDs plus its unused rgba8unorm retained pass ID (3 total).
        require(store.collect(&discReclaimed) == 2 && discReclaimed.size() == 3 &&
                hasReclaimed(discId0) && hasReclaimed(discId1),
            "AC1/SC1: discarded candidate feedback IDs were not reclaimed by collect()");

        // Also test A(fb) -> B(no fb) discarded -> A(fb) without explicit discard() (superseded by C):
        auto discardedNoFb = RenderSchedule::prepare(noFbPlan, reg, {exactBudget, 0, &store});
        require(discardedNoFb.schedule != nullptr, "Discarded no-feedback candidate failed");
        discardedNoFb.schedule.reset();

        auto afterDiscard = RenderSchedule::prepare(renderFeedbackPlan(4, 4, 4, "rgba16float"), reg, {exactBudget, 0, &store});
        require(afterDiscard.schedule != nullptr && afterDiscard.schedule->linkedFeedbackPairs() == 1,
            "AC1/SC1: A -> B discarded -> A lost A's live feedback pair");
        const auto afterCands = afterDiscard.schedule->outputCandidates(0);
        require(afterDiscard.schedule->textureIds()[afterCands[0]] == fbId0 &&
                afterDiscard.schedule->textureIds()[afterCands[1]] == fbId1,
            "AC1/SC1: A -> B discarded -> A changed live feedback resource IDs");
        store.discard();
    }

    // 6b. Activated candidate path: A (rgba16float) -> B (rgba8unorm, committed) -> C (rgba16float)
    //     while A is pending retirement MUST NOT resurrect A's stale feedback state!
    auto prep3 = RenderSchedule::prepare(renderFeedbackPlan(3, 4, 4, "rgba8unorm"), reg, {exactBudget, 0, &store});
    require(prep3.schedule != nullptr && prep3.schedule->linkedFeedbackPairs() == 0,
        "Format change must create fresh feedback pair");
    store.commit();
    // Keep prep2 (A) alive (pending retirement!) and switch back to rgba16float in prep4 (C).
    auto prep4 = RenderSchedule::prepare(renderFeedbackPlan(4, 4, 4, "rgba16float"), reg, {exactBudget, 0, &store});
    require(prep4.schedule != nullptr && prep4.schedule->linkedFeedbackPairs() == 0,
        "S6: A->B(activated)->A while A is pending retirement resurrected stale feedback history");
    store.commit();
    const auto fb4Cands = prep4.schedule->outputCandidates(0);
    require(prep4.schedule->textureIds()[fb4Cands[0]] != fbId0 && prep4.schedule->textureIds()[fb4Cands[1]] != fbId1,
        "S6: fresh feedback pair after A->B->A reused stale resource IDs");
    // Also test A (with fb) -> B (without fb, committed) -> C (with fb) while A is pending retirement.
    auto prep5 = RenderSchedule::prepare(noFbPlan, reg, {exactBudget, 0, &store});
    require(prep5.schedule != nullptr, "Plan without FrameDelay failed");
    store.commit();
    auto prep6 = RenderSchedule::prepare(renderFeedbackPlan(6, 4, 4, "rgba16float"), reg, {exactBudget, 0, &store});
    require(prep6.schedule != nullptr && prep6.schedule->linkedFeedbackPairs() == 0,
        "S6: A(fb)->B(no fb, activated)->C(fb) while A is pending retirement resurrected stale feedback history");
    store.commit();

    // 6c. SC2_1: collect() while an incompatible candidate B is staged MUST NOT discard B's staging!
    //     commit A -> prepare incompatible B -> collect() -> commit B -> prepare C matching A must NOT relink A.
    {
        RenderStateStore collectStageStore;
        auto stageA = RenderSchedule::prepare(renderFeedbackPlan(20, 4, 4, "rgba16float"), reg, {exactBudget, 0, &collectStageStore});
        require(stageA.schedule != nullptr, "SC2_1: stageA prepare failed");
        collectStageStore.commit();
        auto stageB = RenderSchedule::prepare(renderFeedbackPlan(21, 4, 4, "rgba8unorm"), reg, {exactBudget, 0, &collectStageStore});
        require(stageB.schedule != nullptr && stageB.schedule->linkedFeedbackPairs() == 0, "SC2_1: stageB prepare failed");
        // Intervening collect() while stageB awaits activation!
        collectStageStore.collect();
        collectStageStore.commit();
        // Keep stageA alive (pending retirement!) and prepare C matching A's contract: must NOT relink A!
        auto stageC = RenderSchedule::prepare(renderFeedbackPlan(22, 4, 4, "rgba16float"), reg, {exactBudget, 0, &collectStageStore});
        require(stageC.schedule != nullptr && stageC.schedule->linkedFeedbackPairs() == 0,
            "SC2_1: collect() discarded pending candidate staging before commit(), resurrecting A");
        collectStageStore.commit();
    }

    prep2.schedule.reset();
    prep3.schedule.reset();
    prep4.schedule.reset();
    prep5.schedule.reset();
    prep6.schedule.reset();
    std::vector<std::uint64_t> reclaimed;
    require(store.collect(&reclaimed) > 0 && store.size() == 0,
        "Final store collect should reclaim all feedback and retained entries");

    // 7. AC3/SC3: Multi-entry retirement & linear compaction reclamation check.
    {
        RenderStateStore bulkStore;
        std::vector<std::shared_ptr<RenderFeedbackState>> pinned;
        pinned.reserve(250);
        for (unsigned i = 0; i < 500; ++i) {
            const RenderPassKey key{"fb", FRAME_DELAY_MODULE, {4 + i, 4, RenderFormat::rgba16float},
                RenderColorSpace::linear, RenderAlphaMode::premultiplied};
            bool created = false;
            auto st = bulkStore.acquireFeedback(key, created);
            require(created, "AC3/SC3: distinct size key did not allocate fresh feedback pair");
            if (i % 2 == 0) {
                pinned.push_back(std::move(st));
            }
        }
        // Last entry (i=499) is active in m_feedback (unpinned); 499 earlier entries are in m_retiredFeedback
        // (250 pinned, 249 unpinned). First collect reclaims 250 pairs = 500 resource IDs.
        std::vector<std::uint64_t> firstPass;
        const std::size_t removed1 = bulkStore.collect(&firstPass);
        require(removed1 == 250 && firstPass.size() == 500 && bulkStore.feedbackCount() == 250,
            "AC3/SC3: partial multi-entry collect reclaimed wrong count");
        pinned.clear();
        std::vector<std::uint64_t> secondPass;
        const std::size_t removed2 = bulkStore.collect(&secondPass);
        require(removed2 == 250 && secondPass.size() == 500 && bulkStore.size() == 0,
            "AC3/SC3: final multi-entry collect did not reclaim all remaining retired feedback pairs");
    }
    // Downstream retained pass reading FrameDelay must be rejected because FrameDelay is volatile (§9.4).
    {
        auto retainedPlan = renderFeedbackPlan(7, 4, 4, "rgba16float");
        retainedPlan["render"]["passes"][2]["retention"] = "retained";
        const auto loadedRet = loadPlan(retainedPlan.dump(), reg);
        require(loadedRet.plan != nullptr, "Loader unexpectedly rejected plan with retained downstream pass");
        RenderStateStore retStore;
        const auto prepRet = RenderSchedule::prepare(*loadedRet.plan, reg, {exactBudget, 0, &retStore});
        require(prepRet.schedule == nullptr && prepRet.error.has_value() && prepRet.error->reason == "retention",
            "RenderSchedule must reject a retained pass downstream of volatile FrameDelay");
    }
}

void largeFeedbackGraph() {
    const auto reg = feedbackRegistry();
    auto plan = baseRenderPlan();
    plan["render"]["passes"].push_back({
        {"node", "fb"}, {"module", FRAME_DELAY_MODULE}, {"inputs", {{"source", "p9999"}}},
        {"uniforms", Plan::array()}, {"retention", "volatile"}, {"output", textureContract("rgba8unorm")}
    });
    for (unsigned i = 0; i < 10000; ++i) {
        plan["render"]["passes"].push_back({
            {"node", "p" + std::to_string(i)}, {"module", "copy"},
            {"inputs", {{"src", i == 0 ? "fb" : "p" + std::to_string(i - 1)}}},
            {"uniforms", {0}}, {"retention", "volatile"}, {"output", textureContract("rgba8unorm")}
        });
    }
    plan["render"]["present"] = {{"source", "p9999"}, {"colorSpace", "linear"}};
    const auto loaded = loadPlan(plan.dump(), reg);
    require(loaded.plan != nullptr, "10,000-pass feedback cycle rejected by loader");
    const auto prepared = RenderSchedule::prepare(*loaded.plan, reg);
    require(prepared.schedule != nullptr, "10,000-pass feedback cycle rejected by RenderSchedule");
    // 2 textures for fb pair + 2 volatile pool textures for the 10,000-pass chain = 4 textures total!
    require(prepared.schedule->textures().size() == 4, "10,000-pass feedback graph did not bound volatile pool");
}
}

void liveSessionAcceptsMixedFeedbackPlan() {
    // S12: LiveSession registers feedback modules so mixed plans containing FrameDelay load cleanly.
    LiveConfig cfg;
    cfg.backend = nt::audio::PlaybackDevice::Backend::Null;
    cfg.sampleRate = 48000;
    std::string openError;
    auto session = LiveSession::open(cfg, &openError);
    require(session != nullptr, "LiveSession::open(Null) failed: " + openError);
    auto plan = Plan::parse(readFile(std::filesystem::path(NT_FIXTURES) / "feedback-audio.json"));
    plan["render"]["passes"] = {
        {{"node", "fb"}, {"module", FRAME_DELAY_MODULE}, {"inputs", {{"source", "fb"}}},
         {"uniforms", Plan::array()}, {"retention", "volatile"}, {"output", textureContract("rgba16float")}}
    };
    plan["render"]["present"] = {{"source", "fb"}, {"colorSpace", "linear"}};
    session->update(plan.dump());
    const bool ready = session->waitForRevision(1, std::chrono::milliseconds(5000));
    const auto err = session->lastRejection();
    require(ready && !err.has_value(),
        "S12: LiveSession rejected mixed plan with FrameDelay: " + (err ? (err->reason + ": " + err->detail) : "timeout"));
}

int main() {
    try {
        loaderCycleValidation();
        blockDelayReferenceBytesAndSwapFollow();
        frameDelayScheduleBudgetPauseAndSwapFollow();
        largeFeedbackGraph();
        liveSessionAcceptsMixedFeedbackPlan();
        std::cout << "Feedback (FrameDelay and BlockDelay) tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
