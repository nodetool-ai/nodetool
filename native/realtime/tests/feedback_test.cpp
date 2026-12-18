#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/feedback.h"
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

    // 7. BlockDelay missing delayFrames is rejected by AudioExecutor.
    auto missingDelay = validAudio;
    missingDelay["audio"]["nodes"][1].erase("delayFrames");
    const auto badMissing = AudioExecutor::prepare(missingDelay, impulsePcm());
    require(!badMissing.executor && badMissing.error && badMissing.error->reason == "delay", "BlockDelay without delayFrames accepted");

    // 8. Circular input-relative size across FrameDelay is rejected by RenderSchedule.
    auto sizeCycle = validRender;
    sizeCycle["render"]["passes"][0]["output"]["size"] = {{"kind", "input"}, {"input", "source"}, {"scale", 1.0}};
    sizeCycle["render"]["passes"][2]["output"]["size"] = {{"kind", "input"}, {"input", "b"}, {"scale", 1.0}};
    const auto badSize = RenderSchedule::prepare(sizeCycle, reg);
    require(!badSize.schedule && badSize.error && badSize.error->reason == "size", "Circular input-relative size cycle accepted");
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

    // 3. NT_DSP_RESET clears BlockDelay ring buffer cleanly.
    const std::array<AudioEvent, 1> resetEvt{{{384, 1, NT_DSP_RESET, 0.0}}}; // node 1 is "bd"
    require(e192.process({}, resetEvt).accepted, "192 reset quantum failed");
    for (unsigned i = 0; i < 128; ++i) { require(e192.sink(0)[i] == 0.0f, "BlockDelay reset did not clear delayed samples"); }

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
                texValues[cmd.output] = cmd.uniforms[0].lanes[0];
            } else if (cmd.pass == 2) { // accum = solid + 0.5 * fb
                require(cmd.inputs[1] != captureCmd.output, "Feedback read/write hazard on same texture");
                texValues[cmd.output] = texValues[cmd.inputs[0]] + 0.5 * texValues[cmd.inputs[1]];
            } else if (cmd.pass == 0) { // fb capture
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

    // 3. Pause hold (`running = false`):
    // - Unchanged paused frame performs zero work (`present == false`).
    const auto idle = s1.beginFrame({regs, {}, false, false});
    require(idle.accepted && !idle.present && idle.commands.empty(), "Paused feedback frame did GPU work");
    // - Paused edit/re-render runs accum reading HELD readTex, emits NO feedback capture, and does NOT swap!
    regs[0].lanes[0] = 2.0;
    unsigned pausedReadTex = NO_RENDER_TEXTURE;
    for (unsigned repeat = 0; repeat < 2; ++repeat) {
        const auto paused = s1.beginFrame({regs, {}, false, true});
        require(paused.accepted && paused.present, "Paused edit frame was not presented");
        for (const auto& cmd : paused.commands) {
            require(cmd.pass != 0, "Feedback pass must NOT capture/advance while paused");
            if (cmd.pass == 2) {
                if (repeat == 0) { pausedReadTex = cmd.inputs[1]; }
                else { require(cmd.inputs[1] == pausedReadTex, "Paused feedback swapped front texture"); }
            }
        }
        s1.completeFrame(true);
    }
    // Restore uniform to 1.0 before swap test.
    regs[0].lanes[0] = 1.0;

    // 4. Plan swap state follow (section 11.3):
    // Prepare rev 2 with identical FrameDelay key -> links exact same RenderFeedbackState and frontIndex!
    // After 3 playing frames (front flipped 3 times -> frontIndex == 1, so next read is fbId1!).
    auto prep2 = RenderSchedule::prepare(renderFeedbackPlan(2, 4, 4, "rgba16float"), reg, {exactBudget, 0, &store});
    require(prep2.schedule != nullptr, "Swap rev 2 prepare failed");
    auto& s2 = *prep2.schedule;
    require(s2.linkedFeedbackPairs() == 1 && s2.linkedRetainedOutputs() == 1, "Swap rev 2 did not link feedback pair");
    prep1.schedule.reset();
    require(store.collect() == 0, "Linked feedback state must survive old schedule retirement");
    const auto fb2Cands = s2.outputCandidates(0);
    require(s2.textureIds()[fb2Cands[0]] == fbId0 && s2.textureIds()[fb2Cands[1]] == fbId1,
        "Swapped feedback pair changed persistent resource IDs");
    // First frame of rev 2 must read fbId1 (continuing front=1 from rev 1!) and write fbId0!
    const auto fAfterSwap = s2.beginFrame({regs, {}, true, false});
    require(fAfterSwap.accepted && fAfterSwap.present, "Post-swap feedback frame failed");
    const auto& accumCmd = fAfterSwap.commands[fAfterSwap.commands.size() - 2];
    const auto& capCmd = fAfterSwap.commands.back();
    require(accumCmd.pass == 2 && capCmd.pass == 0, "Post-swap command ordering wrong");
    require(s2.textureIds()[accumCmd.inputs[1]] == fbId1, "Post-swap FrameDelay did not continue from prior front texture");
    require(s2.textureIds()[capCmd.output] == fbId0, "Post-swap FrameDelay did not write back texture");
    s2.completeFrame(true);

    // 5. Structural key change (rgba16float -> rgba8unorm) breaks feedback follow and reclaims both old IDs.
    auto prep3 = RenderSchedule::prepare(renderFeedbackPlan(3, 4, 4, "rgba8unorm"), reg, {exactBudget, 0, &store});
    require(prep3.schedule != nullptr && prep3.schedule->linkedFeedbackPairs() == 0,
        "Format change must create fresh feedback pair");
    prep2.schedule.reset();
    std::vector<std::uint64_t> reclaimed;
    // Both fb (2 IDs) and solid (1 ID) changed format -> 2 store entries (3 resource IDs) reclaimed.
    require(store.collect(&reclaimed) == 2 && reclaimed.size() == 3,
        "Reclaiming replaced feedback pair + retained pass should free 3 resource IDs");
    prep3.schedule.reset();
    reclaimed.clear();
    require(store.collect(&reclaimed) == 2 && reclaimed.size() == 3 && store.size() == 0,
        "Final store collect should reclaim all remaining resource IDs");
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

int main() {
    try {
        loaderCycleValidation();
        blockDelayReferenceBytesAndSwapFollow();
        frameDelayScheduleBudgetPauseAndSwapFollow();
        largeFeedbackGraph();
        std::cout << "Feedback (FrameDelay and BlockDelay) tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
