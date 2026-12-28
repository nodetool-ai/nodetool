#include "nodetool/realtime/live_session.h"

#include "nodetool/realtime/analysis.h"
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/continuity.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/custom_shader.h"
#ifdef NT_LIVE_GPU
#include "nodetool/realtime/custom_shader_gpu.h"
#endif
#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/live.h"
#include "nodetool/realtime/params.h"

#include "audio/PcmRing.h"
#include "playback/AudioClockFeed.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <deque>
#ifdef NT_LIVE_GPU
#include <filesystem>
#include <fstream>
#endif
#include <limits>
#include <mutex>
#include <span>
#include <stop_token>
#include <thread>
#include <vector>

#if defined(_WIN32)
#include <windows.h>
#include <avrt.h>
#elif defined(__APPLE__)
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <pthread.h>
#else
#include <pthread.h>
#include <sched.h>
#endif

namespace nt::realtime {
namespace {
using namespace std::chrono_literals;
constexpr std::size_t kQuantum = 128;
constexpr std::int64_t kQuantumFrames = 128; // ring arithmetic is signed

// An audio plan built on the prepare thread. Its structure does not change
// after construction. The audio render thread that takes it owns its executor
// state and the snapshot scratch until it retires the plan. Only the prepare
// thread destroys it.
class AudioPlan final : public live::Retirable {
public:
    struct Binding { unsigned parameter; unsigned control; };
    struct ConstantBinding { std::uint32_t slot = 0; unsigned controlRegister = 0; std::uint32_t width = 1; };
    struct Initial { std::uint32_t slot; std::array<double, 4> lanes; std::uint32_t width; };
    struct Result {
        bool controlAccepted = true;
        std::uint64_t nonFinite = 0;
        std::uint64_t lateEvents = 0;
        std::uint64_t rejectedEvents = 0;
        std::uint64_t streamSlotUnderruns = 0;
        std::uint64_t tapQuantaWritten = 0;
        std::uint64_t tapQuantaDropped = 0;
        float peak = 0.0f;
        float rms = 0.0f;
    };
    struct TapSink {
        unsigned sinkIndex = 0;
        std::shared_ptr<TapRing> ring;
    };
    struct AnalysisTelemetryChannel {
        std::uint32_t signalId = 0;
        std::string sourceNodeId;
        std::string sourceHandle;
    };

    std::uint64_t revision = 0;
    std::uint64_t analysisToken = 0;
    unsigned sampleRate = 0;
    unsigned channels = 2;
    unsigned width = 1;
    unsigned height = 1;
    std::unique_ptr<AudioExecutor> audio;
    std::unique_ptr<ControlExecutor> control;
    std::vector<float> snapshot;
    std::vector<Binding> bindings;
    std::vector<ConstantBinding> constantBindings;
    std::vector<std::size_t> domainSlotIndices;
    std::vector<std::uint64_t> boundSlotVersions;
    std::vector<unsigned> deviceSinks;
    std::vector<TapSink> tapSinks;
    // Shared audio-to-render stateful control signals published directly on the
    // audio thread at the end of each quantum (section 5.4, zero alloc, zero lock).
    std::vector<ControlSignalBinding> controlSignals;
    // Borrowed bank for anchoring unwritten channels' warm-up epoch on takePlan().
    std::shared_ptr<SignalHistoryBank> signals;
    std::size_t linkedAnalysis = 0;
    // Per device sink: the continuity hashes of its node id and subgraphHash.
    std::vector<std::uint64_t> sinkNodes;
    std::vector<std::uint64_t> sinkSubgraphs;
    // Planar scratch for one device sink, where its offset ramp is applied.
    std::vector<float> sinkScratch;
    // The table slot of each snapshot entry, and whether a control register
    // drives the entry instead of the param table.
    std::vector<std::uint32_t> snapshotSlots;
    std::vector<bool> bound;
    // The audio and synced params this plan reads (section 10.3).
    std::vector<ParamRead> reads;
    // Prepare thread: the plan's param values, written to the table before
    // the plan is published.
    std::vector<Initial> initial;
    // Shared with LiveSession::Impl::activeTelemetry so wireValues() readers on
    // non-realtime threads never dereference a retired AudioPlan (native rule 1).
    // Written via relaxed atomics on the audio thread; never copied/destroyed there.
    std::shared_ptr<WireTelemetryTable> telemetry;
    std::vector<AnalysisTelemetryChannel> analysisTelemetry;

    // Audio render thread. Renders one quantum into interleaved stereo. The
    // reader already holds this quantum's param snapshot.
    Result process(std::uint64_t streamFrame, std::span<float, kQuantum * 2> out, const AudioParamReader& params,
                   EventQueue& events, SinkContinuity& continuity) noexcept {
        Result result;
        for (std::size_t i = 0; i < snapshot.size(); ++i) {
            if (bound[i]) { continue; }
            // The table holds doubles. A value the executor cannot take would
            // make it reject every quantum, so the device would loop the last
            // block: keep the value of the quantum before and count it.
            const double value = params.value(snapshotSlots[i]).lanes[0];
            if (std::isfinite(value) && std::abs(value) <= std::numeric_limits<float>::max()) {
                snapshot[i] = static_cast<float>(value);
            } else {
                ++result.nonFinite;
            }
        }
        // Section 5.4 / 11.1 (AC8/SC6, AC2_7): propagate live ParamTable edits for
        // audioConstant parameters into the audio-domain ControlExecutor before
        // stepping stateful ops. Preserves prior constant on width mismatch or non-finite.
        for (const auto& cb : constantBindings) {
            const auto& pv = params.value(cb.slot);
            if (pv.revision == 0 || pv.width != cb.width) { continue; }
            bool allFinite = true;
            for (std::uint32_t lane = 0; lane < pv.width; ++lane) {
                if (!std::isfinite(pv.lanes[lane])) {
                    allFinite = false;
                    break;
                }
            }
            if (allFinite) {
                (void)control->setConstant(cb.controlRegister, std::span<const double>(pv.lanes.data(), pv.width));
            } else {
                ++result.nonFinite;
            }
        }
        const double rate = sampleRate;
        const double seconds = static_cast<double>(streamFrame + kQuantum) / rate;
        const TickContext context{seconds, seconds * 2, kQuantum / rate, 2, streamFrame / kQuantum + 1, width, height};
        result.controlAccepted = control->tick(context).accepted;
        const auto registers = control->registers();
        if (telemetry) {
            telemetry->publishControls(registers);
        }
        // Section 5.4: publish shared audio-domain stateful controls to SignalHistory
        // (single writer: audio thread; zero alloc, zero lock).
        for (const auto& ctrlSig : controlSignals) {
            if (!ctrlSig.history) { continue; }
            const auto& regVal = registers[ctrlSig.controlRegister];
            std::array<double, 4> lanes{};
            for (std::uint32_t lane = 0; lane < ctrlSig.width; ++lane) {
                const double v = regVal.lanes[lane];
                lanes[lane] = std::isfinite(v) ? v : 0.0;
            }
            ctrlSig.history->write(streamFrame + kQuantum, std::span<const double>(lanes.data(), ctrlSig.width));
        }
        for (const auto& binding : bindings) {
            const double value = registers[binding.control].lanes[0];
            if (std::isfinite(value) && std::abs(value) <= std::numeric_limits<float>::max()) {
                snapshot[binding.parameter] = static_cast<float>(value);
            } else {
                ++result.nonFinite; // keeps the value of the quantum before
            }
        }
        const auto due = events.pending();
        auto processed = audio->process({snapshot, true}, due);
        if (!processed.accepted && !due.empty()) {
            // Section 10.3: an event the plan cannot take (an unknown node or
            // type) must not stop the sound. Drop the batch and run without it.
            result.rejectedEvents += due.size();
            events.consume(due.size());
            processed = audio->process({snapshot, true});
        } else {
            events.consume(processed.consumedEvents);
            result.lateEvents += processed.lateEvents;
        }
        result.nonFinite += processed.nonFiniteSamples;
        result.streamSlotUnderruns += processed.streamSlotUnderruns;
        if (telemetry) {
            const std::size_t audioChannels = telemetry->audioCount();
            for (std::size_t i = 0; i < audioChannels; ++i) {
                const auto [nodePeak, nodeRms] = audio->nodeOutputLevel(telemetry->audioNodeIndex(i));
                telemetry->publishAudio(i, nodePeak, nodeRms);
            }
            telemetry->markWritten();
        }
        std::fill(out.begin(), out.end(), 0.0f);
        const std::span<float> left(sinkScratch.data(), kQuantum);
        const std::span<float> right(sinkScratch.data() + kQuantum, kQuantum);
        const std::array<std::span<float>, 2> planar{left, right};
        for (std::size_t i = 0; i < deviceSinks.size(); ++i) {
            const auto pcm = audio->sink(deviceSinks[i]);
            const std::size_t second = channels == 1 ? 0 : kQuantum;
            std::copy_n(pcm.begin(), kQuantum, left.begin());
            std::copy_n(pcm.begin() + static_cast<std::ptrdiff_t>(second), kQuantum, right.begin());
            // Section 11.3: the offset ramp runs only after a swap that changed
            // this sink's subgraphHash. buildAudioPlan bounds the sink count.
            continuity.apply(sinkNodes[i], sinkSubgraphs[i], planar);
            for (std::size_t frame = 0; frame < kQuantum; ++frame) {
                out[frame * 2] += left[frame];
                out[frame * 2 + 1] += right[frame];
            }
        }
        double sumSq = 0.0;
        float peak = 0.0f;
        for (float s : out) {
            const float a = std::abs(s);
            if (a > peak) { peak = a; }
            sumSq += static_cast<double>(s) * static_cast<double>(s);
        }
        result.peak = peak;
        result.rms = static_cast<float>(std::sqrt(sumSq / static_cast<double>(out.size())));
        continuity.endQuantum();
        // Section 10.4: write each tap sink to its own lock-free SPSC ring
        // (zero alloc, zero lock; full ring drops quantum for that consumer only).
        for (const auto& tap : tapSinks) {
            const auto pcm = audio->sink(tap.sinkIndex);
            if (tap.ring->tryPush(streamFrame, pcm, kQuantum, channels)) {
                ++result.tapQuantaWritten;
            } else {
                ++result.tapQuantaDropped;
            }
        }
        return result;
    }
};

// Register built-in shader catalog and alpha conversion modules for live plan
// validation so mixed custom + catalog render graphs validate cleanly (AC1).
bool registerLiveCatalogModules(Registry& registry) {
    bool hasCatalog = !registry.modules.empty();
#ifdef NT_LIVE_GPU
    if (!hasCatalog) {
        std::error_code ec;
        const std::filesystem::path source(NT_GPU_CATALOG);
        if (std::filesystem::exists(source, ec) && !ec) {
            const auto size = std::filesystem::file_size(source, ec);
            if (!ec && size <= 64ull * 1024 * 1024) {
                std::ifstream stream(source, std::ios::binary);
                std::string text(static_cast<std::size_t>(size), '\0');
                stream.read(text.data(), static_cast<std::streamsize>(text.size()));
                if (stream && stream.peek() == std::char_traits<char>::eof()) {
                    hasCatalog = registerShaderCatalogJson(text, registry);
                }
            }
        }
    }
#endif
    if (!registry.modules.contains("alpha.straightToPremul@1")) {
        ModuleDefinition toPremul{{{"source", {"linear", "straight", std::nullopt, false}}}, 0, false};
        toPremul.outputAlpha = "premultiplied";
        registry.modules.emplace("alpha.straightToPremul@1", std::move(toPremul));
    }
    if (!registry.modules.contains("alpha.premulToStraight@1")) {
        ModuleDefinition toStraight{{{"source", {"linear", "premultiplied", std::nullopt, false}}}, 0, false};
        toStraight.outputAlpha = "straight";
        registry.modules.emplace("alpha.premulToStraight@1", std::move(toStraight));
    }
    return hasCatalog;
}

// Prepare thread. Loads, validates and lowers a plan for the audio domain.
// `states`, `controlStates`, and `analysisStates` are the session's state stores,
// which link nodes whose state key is equal to a block of an earlier plan (section 11.3).
std::unique_ptr<AudioPlan> buildAudioPlan(std::string_view json, const Registry& registry, bool hasShaderCatalog,
                                          const LiveConfig& config, AudioStateStore& states,
                                          ControlStateStore& controlStates,
                                          AnalysisStateStore& analysisStates,
                                          const std::function<std::size_t(const std::string&)>& slotIndexFor,
#ifdef NT_LIVE_GPU
                                          std::unique_ptr<CustomShaderCompiler>& customShaderCompiler,
#endif
                                          std::unique_ptr<AnalysisBundle>& analysisOut,
                                          Diagnostic& error) {
    try {
        if (json.size() > 64ull * 1024 * 1024) {
            error = {"$plan", "size", "Plan exceeds 64 MiB"};
            return {};
        }
        std::string audioJsonStorage;
        std::string_view toLoad = json;
        if (!hasShaderCatalog && json.find("\"customShaders\"") == std::string_view::npos &&
            json.find("\"module\"") != std::string_view::npos) {
            // Audio-only registry: project render passes out so mixed plans load
            // on the audio domain while the render domain validates render passes
            // against the GPU shader catalog.
            auto parsed = Plan::parse(json);
            if (parsed.is_object() && parsed.contains("render") && parsed["render"].is_object() &&
                parsed["render"].contains("passes") && !parsed["render"]["passes"].empty()) {
                parsed["render"] = {{"passes", Plan::array()}};
                audioJsonStorage = parsed.dump();
                toLoad = audioJsonStorage;
            }
        }
        auto loaded = loadPlan(toLoad, registry);
        if (!loaded.plan) {
            error = loaded.error.value_or(Diagnostic{"$plan", "structure", "Rejected without a diagnostic"});
            return {};
        }
        const auto& plan = *loaded.plan;
        // RT-F44 / section 9.6: compile and validate custom WGSL fragment shaders
        // on the prepare thread before activating any mixed/live revision so a
        // broken shader reports its mapped line error on the node and keeps the
        // previous active plan running.
        if (plan["render"].contains("customShaders") && !plan["render"]["customShaders"].empty()) {
#ifdef NT_LIVE_GPU
            if (!customShaderCompiler || !customShaderCompiler->healthy()) {
                customShaderCompiler.reset();
                std::string openErr;
                customShaderCompiler = CustomShaderCompiler::open({true, true}, &openErr);
                if (!customShaderCompiler) {
                    error = {"$gpu", "custom_shader", openErr.empty() ? "Cannot initialize custom shader compiler" : openErr};
                    return {};
                }
            }
            const auto compiled = customShaderCompiler->validatePlan(plan, registry);
            if (!compiled.ok) {
                if (compiled.error.has_value()) {
                    error = {compiled.error->node, "custom_shader", compiled.error->message};
                } else {
                    error = {"$gpu", "custom_shader", "Custom shader compilation failed"};
                }
                return {};
            }
#else
            const std::string node = plan["render"]["customShaders"][0].value("node", std::string("$render"));
            error = {node, "unsupported", "Live custom shaders require NT_REALTIME_OFFLINE_GPU=ON"};
            return {};
#endif
        }
        const auto& session = plan["session"];
        if (session["sampleRate"].get<unsigned>() != config.sampleRate || session["quantum"].get<unsigned>() != kQuantum) {
            error = {"$session", "session", "The plan's sample rate or quantum does not match the live session"};
            return {};
        }
        // AC2/SC1: validate render-domain controls before mutating state stores
        // or publishing so invalid render controls never activate in LiveSession.
        bool hasRenderControls = !plan["render"]["passes"].empty();
        if (!hasRenderControls) {
            for (const auto* list : {"ops", "stateful"}) {
                for (const auto& op : plan["control"][list]) {
                    if (op["domain"] == "render") {
                        hasRenderControls = true;
                        break;
                    }
                }
                if (hasRenderControls) { break; }
            }
        }
        if (hasRenderControls) {
            auto renderControl = ControlExecutor::prepare(plan, ControlDomain::render);
            if (!renderControl.executor) {
                error = renderControl.error.value_or(Diagnostic{"$control", "control_width", "Rejected render control graph"});
                return {};
            }
        }
        auto result = std::make_unique<AudioPlan>();
        result->revision = plan["revision"].get<std::uint64_t>();
        result->sampleRate = config.sampleRate;
        result->channels = session["channels"] == "mono" ? 1u : 2u;
        result->width = session["width"].get<unsigned>();
        result->height = session["height"].get<unsigned>();
        AudioPrepareOptions options;
        options.states = &states;
        options.allowPendingSlots = true;
        auto audio = AudioExecutor::prepare(plan, {}, options);
        if (!audio.executor) {
            error = audio.error.value_or(Diagnostic{"$plan", "structure", "Rejected without a diagnostic"});
            return {};
        }
        ControlPrepareOptions controlOptions;
        controlOptions.states = &controlStates;
        auto control = ControlExecutor::prepare(plan, ControlDomain::audio, controlOptions);
        if (!control.executor) {
            error = control.error.value_or(Diagnostic{"$plan", "structure", "Rejected without a diagnostic"});
            return {};
        }
        result->audio = std::move(audio.executor);
        result->control = std::move(control.executor);
        std::vector<const Plan*> bySlot;
        std::unordered_set<std::uint32_t> readSlots;
        for (const auto& parameter : plan["params"]) {
            const auto slot = parameter["slot"].get<unsigned>();
            if (slot >= config.maxParams) {
                error = {parameter["node"].get<std::string>(), "param_slot", "The param slot exceeds the live session's param table"};
                return {};
            }
            if (bySlot.size() <= slot) { bySlot.resize(slot + 1, nullptr); }
            bySlot[slot] = &parameter;
            AudioPlan::Initial initial{slot, {}, 1};
            const auto& value = parameter["value"];
            if (value.is_array()) {
                initial.width = static_cast<std::uint32_t>(value.size());
                for (std::size_t lane = 0; lane < value.size(); ++lane) { initial.lanes[lane] = value[lane].get<double>(); }
            } else {
                initial.lanes[0] = value.is_boolean() ? (value.get<bool>() ? 1.0 : 0.0) : value.get<double>();
            }
            result->initial.push_back(initial);
        }
        for (const auto slot : result->audio->parameterSlots()) {
            const auto& parameter = *bySlot.at(slot);
            const bool isBound = parameter.contains("audioControl");
            result->snapshotSlots.push_back(slot);
            result->bound.push_back(isBound);
            if (!isBound && readSlots.insert(slot).second) {
                result->reads.push_back({slot, parameter["sync"] == "synced" ? SyncPolicy::synced : SyncPolicy::audio});
            }
            if (isBound) {
                const auto index = parameter["audioControl"].get<unsigned>();
                if (result->control->registers()[index].width != 1) {
                    error = {parameter["node"].get<std::string>(), "control_width", "Audio parameters require scalar control registers"};
                    return {};
                }
                result->bindings.push_back({static_cast<unsigned>(result->snapshot.size()), index});
            }
            const auto& value = parameter["value"];
            result->snapshot.push_back(value.is_boolean() ? (value.get<bool>() ? 1.0f : 0.0f) : value.get<float>());
        }
        // AC8/SC6: wire audioConstant parameters so LiveSession::setParam updates
        // audio-domain control graphs (including shared stateful controls).
        for (const auto& parameter : plan["params"]) {
            if (!parameter.contains("audioConstant")) { continue; }
            const auto slot = parameter["slot"].get<std::uint32_t>();
            const auto reg = parameter["audioConstant"].get<unsigned>();
            const auto& value = parameter["value"];
            const std::uint32_t width = value.is_array() ? static_cast<std::uint32_t>(value.size()) : 1u;
            if (reg >= result->control->registers().size() || result->control->registers()[reg].width != width) {
                error = {parameter["node"].get<std::string>(), "control_width", "Audio constant parameter width does not match control register"};
                return {};
            }
            result->constantBindings.push_back({slot, reg, width});
            if (readSlots.insert(slot).second) {
                result->reads.push_back({slot, parameter["sync"] == "synced" ? SyncPolicy::synced : SyncPolicy::audio});
            }
        }
        for (const auto& slotId : result->audio->bufferSlots()) {
            const auto idx = slotIndexFor(slotId);
            if (idx >= config.maxSlots) {
                error = {"$plan", "slot_limit", "The plan exceeds the live session audio slot limit"};
                return {};
            }
            result->domainSlotIndices.push_back(idx);
            result->boundSlotVersions.push_back(0);
        }
        const auto& sinks = plan["audio"]["sinks"];
        for (unsigned i = 0; i < sinks.size(); ++i) {
            if (sinks[i]["kind"] != "device") { continue; }
            if (result->deviceSinks.size() == SinkContinuity::kCapacity) {
                error = {sinks[i]["node"].get<std::string>(), "sink_limit", "The plan has more device sinks than the live session supports"};
                return {};
            }
            result->deviceSinks.push_back(i);
            result->sinkNodes.push_back(continuityHash(sinks[i]["node"].get<std::string>()));
            result->sinkSubgraphs.push_back(continuityHash(sinks[i]["subgraphHash"].get<std::string>()));
        }
        if (plan.contains("analysis") && !plan["analysis"].empty()) {
            AnalysisPrepareOptions analysisOpts;
            analysisOpts.states = &analysisStates;
            analysisOpts.deferArmUntilActivation = true;
            auto preparedAnalysis = AnalysisProcessor::prepare(plan, analysisOpts);
            if (!preparedAnalysis.processor) {
                error = preparedAnalysis.error.value_or(Diagnostic{"$analysis", "analysis", "Failed to prepare analysis"});
                return {};
            }
            // Verify control signal widths match the audio-domain control registers.
            const auto audioRegs = result->control->registers();
            for (const auto& ctrlSig : preparedAnalysis.controlSignals) {
                if (ctrlSig.controlRegister >= audioRegs.size() ||
                    audioRegs[ctrlSig.controlRegister].width != ctrlSig.width) {
                    error = {"$analysis", "signal_width", "Control signal width does not match audio register width"};
                    return {};
                }
            }
            result->controlSignals = std::move(preparedAnalysis.controlSignals);
            result->signals = preparedAnalysis.signals;
            result->linkedAnalysis = preparedAnalysis.linkedChannels;
            auto bundle = std::make_unique<AnalysisBundle>();
            bundle->revision = result->revision;
            bundle->processor = std::move(preparedAnalysis.processor);
            bundle->signals = std::move(preparedAnalysis.signals);
            for (const auto tapIndex : preparedAnalysis.tapSinkIndices) {
                auto ring = std::make_shared<TapRing>();
                result->tapSinks.push_back({tapIndex, ring});
                bundle->taps.push_back({tapIndex, std::move(ring)});
            }
            for (const auto& entry : plan["analysis"]) {
                if (!entry.is_object() || !entry.contains("id") || !entry.contains("node")) { continue; }
                const std::string kind = entry.value("kind", std::string());
                std::string handle = "output";
                if (kind == "level") { handle = "level"; }
                else if (kind == "spectrum") { handle = "energy"; }
                else if (kind == "onset") { handle = "onset"; }
                result->analysisTelemetry.push_back({
                    entry["id"].get<std::uint32_t>(),
                    entry["node"].get<std::string>(),
                    std::move(handle),
                });
            }
            analysisOut = std::move(bundle);
        } else {
            analysisOut.reset();
        }
        result->telemetry = WireTelemetryTable::buildFromPlan(plan, ControlDomain::audio, /*includeAudio=*/true);
        result->sinkScratch.resize(kQuantum * 2);
        return result;
    } catch (const std::exception& failure) {
        error = {"$plan", "structure", failure.what()};
        return {};
    }
}

// Audio render thread only. Requests the platform's realtime class for the
// calling thread (section 10.2) and reverts it in the destructor where the
// platform needs that. A refusal leaves the thread at its normal priority.
class RealtimeClass {
public:
    RealtimeClass(bool request, unsigned sampleRate) {
        if (!request) { return; }
#if defined(_WIN32)
        (void)sampleRate;
        DWORD index = 0;
        m_task = AvSetMmThreadCharacteristicsW(L"Pro Audio", &index);
        m_granted = m_task != nullptr;
#elif defined(__APPLE__)
        m_granted = promoteMacRealtime(sampleRate, static_cast<unsigned>(kQuantum));
#else
        (void)sampleRate;
        m_granted = promotePosixRealtime();
#endif
    }
    ~RealtimeClass() {
#if defined(_WIN32)
        if (m_task) { AvRevertMmThreadCharacteristics(m_task); }
#endif
    }
    RealtimeClass(const RealtimeClass&) = delete;
    RealtimeClass& operator=(const RealtimeClass&) = delete;
    bool granted() const { return m_granted; }

    // Elevates the calling null-audio callback thread once so CPU-heavy loads
    // do not starve the simulated device timer into multi-period catch-up bursts.
    // Performs no heap allocations or locks and needs no handle teardown.
    static bool promoteCallbackThread(unsigned sampleRate, unsigned periodFrames) noexcept {
#if defined(_WIN32)
        (void)sampleRate;
        (void)periodFrames;
        return SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) != 0;
#elif defined(__APPLE__)
        return promoteMacRealtime(sampleRate, periodFrames);
#else
        (void)sampleRate;
        (void)periodFrames;
        return promotePosixRealtime();
#endif
    }

private:
#if defined(__APPLE__)
    static bool promoteMacRealtime(unsigned sampleRate, unsigned periodFrames) noexcept {
        mach_timebase_info_data_t timebase{};
        if (mach_timebase_info(&timebase) != KERN_SUCCESS || timebase.numer == 0 || sampleRate == 0 || periodFrames == 0) {
            return false;
        }
        const double ticksPerNs = static_cast<double>(timebase.denom) / timebase.numer;
        const double periodNs = 1e9 * static_cast<double>(periodFrames) / static_cast<double>(sampleRate);
        thread_time_constraint_policy_data_t policy{};
        policy.period = static_cast<uint32_t>(periodNs * ticksPerNs);
        policy.computation = static_cast<uint32_t>(periodNs * 0.5 * ticksPerNs);
        policy.constraint = static_cast<uint32_t>(periodNs * ticksPerNs);
        policy.preemptible = 1;
        return thread_policy_set(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY,
                                 reinterpret_cast<thread_policy_t>(&policy),
                                 THREAD_TIME_CONSTRAINT_POLICY_COUNT) == KERN_SUCCESS;
    }
#elif !defined(_WIN32)
    static bool promotePosixRealtime() noexcept {
        const int low = sched_get_priority_min(SCHED_FIFO);
        const int high = sched_get_priority_max(SCHED_FIFO);
        sched_param parameter{};
        parameter.sched_priority = std::min(high, low + 10);
        return pthread_setschedparam(pthread_self(), SCHED_FIFO, &parameter) == 0;
    }
#endif
    bool m_granted = false;
#if defined(_WIN32)
    HANDLE m_task = nullptr;
#endif
};

#if defined(_WIN32)
// Audio render thread only. Closes the waitable timer handle.
struct CloseTimer {
    void operator()(void* timer) const { CloseHandle(timer); }
};
#endif

// Audio render thread only. Waits about 100 us while the ring holds its lead,
// without a lock. Set up before the steady-state loop starts.
class ProducerWait {
public:
    bool ready() const {
#if defined(_WIN32)
        return m_timer != nullptr;
#else
        return true;
#endif
    }
    void pause() {
#if defined(_WIN32)
        LARGE_INTEGER due;
        due.QuadPart = -1000; // relative 100 us, in 100 ns units
        if (SetWaitableTimerEx(m_timer.get(), &due, 0, nullptr, nullptr, nullptr, 0)) {
            WaitForSingleObject(m_timer.get(), INFINITE);
        }
#else
        std::this_thread::sleep_for(100us);
#endif
    }

private:
#if defined(_WIN32)
    std::unique_ptr<void, CloseTimer> m_timer{
        CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS)};
#endif
};

// Value published by the audio render thread.
struct AudioStats {
    std::uint64_t quanta = 0;
    std::uint64_t streamFrame = 0;
    std::uint64_t planRevision = 0;
    std::uint64_t planSwaps = 0;
    std::uint64_t nonFiniteSamples = 0;
    std::uint64_t controlRejections = 0;
    std::uint64_t deferredTakes = 0;
    std::uint64_t paramReadFailures = 0;
    std::uint64_t syncedParamsApplied = 0;
    std::uint64_t lateEvents = 0;
    std::uint64_t rejectedEvents = 0;
    std::uint64_t sinkRamps = 0;
    std::uint64_t tapQuantaWritten = 0;
    std::uint64_t tapQuantaDropped = 0;
    std::uint64_t renderedQuanta = 0;
    std::uint64_t renderNsTotal = 0;
    std::uint64_t renderMaxNs = 0;
    std::uint64_t quantaOverBudget = 0;
    std::uint64_t longestOverBudgetRun = 0;
    bool realtimeRequested = false;
    bool realtimeGranted = false;
    bool playing = true;
    float lastAudioPeak = 0.0f;
    float lastAudioRms = 0.0f;
    std::uint64_t streamSlotUnderruns = 0;
};
// Value published by the device callback.
struct CallbackStats {
    std::uint64_t callbackFrames = 0;
    std::uint64_t underruns = 0;
    std::uint64_t missingFrames = 0;
    std::uint64_t flushedFrames = 0;
    std::uint64_t clockGeneration = 0;
    std::int64_t leadFrames = 0;
    std::int64_t minRingFillFrames = -1;
    std::uint64_t devicePeriodFrames = 0;
    // The steady_clock time at which the first frame of the last callback
    // is audible, and that frame's stream position.
    double clockAnchorSeconds = 0.0;
    double clockStreamSeconds = 0.0;
    bool hasClockAnchor = false;
};
// Render time histogram: 10 µs bins, the last one holds every longer quantum.
constexpr std::size_t kRenderBins = 2048;
constexpr std::uint64_t kRenderBinNs = 10'000;
} // namespace

// Shared by the session, its prepare thread and its audio render thread. Each
// field names the threads that touch it. The device callback borrows it as
// user data until PlaybackDevice::close returns.
struct LiveSession::Impl {
    LiveConfig config;
    LiveAudioThreadHooks hooks;
    Registry registry; // prepare thread after open

    live::Domain<AudioPlan> audio;
    // Section 11.1. Writers: the host, the runner worker and the prepare
    // thread. The audio render thread and the render thread read.
    ParamTable params;
    // Written by the audio render thread, read by the render thread.
    AudioAppliedTable applied;
    // Senders: the host and the runner worker. Consumer: the audio render thread.
    EventQueue events;
    // Audio render thread writes, device callback reads.
    std::unique_ptr<nt::audio::PcmRing> ring;
    // Device callback raises it after an underrun, the audio thread reads it.
    std::atomic<std::int64_t> lead{0};
    std::int64_t maxLead = 0;
    // Set by the device notification thread, taken by the device callback (full ring flush).
    std::atomic<bool> flushRequested{false};
    // Explicit ring-coordinate flush boundary set by the audio render thread on
    // pause-resume or reset (AC8/SC10): callback discards only frames strictly
    // before this ring position, never discarding newly rendered resumed audio.
    std::atomic<std::int64_t> flushThroughFrame{-1};
    std::atomic<std::uint64_t> deviceChanges{0};
    // The GUI thread sets it once `device` is assigned and clears it before
    // the device closes. The notification thread reads `device` and follows
    // stops and starts only while it is set: the backend can notify from
    // inside PlaybackDevice::open.
    std::atomic<bool> deviceOpen{false};
    // The device stopped calling back on its own (a suspend, a lost device).
    // The notification thread writes, the audio render thread and
    // `predictAudioSeconds` read.
    std::atomic<bool> deviceStopped{false};
    // Tests only: the latency a reroute reports, or negative for the device's own.
    std::atomic<double> simulatedLatencySeconds{-1.0};
    // Section 11.3. Prepare thread only: it links the blocks into new plans
    // and removes the entries no plan names after drain.
    AudioStateStore states;
    ControlStateStore controlStates;
    AnalysisStateStore analysisStates;
    // Audio render thread only. Outlives the plans, so the first quantum of a
    // new plan can continue the old plan's sink output.
    SinkContinuity continuity;
    // Audio render thread only (A24): preallocated on the host thread before
    // audioThread starts so audioLoop() performs zero heap allocations.
    AudioParamReader audioParamReader;
    std::vector<std::uint64_t> appliedSlotVersions;
    // Prepare thread writes, `stats` reads.
    std::atomic<std::uint64_t> stateBlocks{0};
    std::atomic<std::uint64_t> linkedStates{0};
    std::atomic<std::uint64_t> controlStateBlocks{0};
    std::atomic<std::uint64_t> linkedControlStates{0};
    std::atomic<std::uint64_t> analysisStateBlocks{0};
    std::atomic<std::uint64_t> linkedAnalysisStates{0};
    // Prepare thread only: the value each slot had in the plans published so
    // far, revision 1 once a plan named the slot.
    std::vector<ParamValue> planValues;
    // Prepare thread only: stable slot ID -> live::Domain slot index mapping
    // plus active/candidate slot reference tracking for index recycling (AC7/SC7, A16/S16).
    std::unordered_map<std::string, std::size_t> slotIndices;
    std::unordered_set<std::string> activePlanSlotIds;
    std::unordered_set<std::string> candidatePlanSlotIds;
    std::vector<std::uint64_t> slotLastUsedPlanRev;
    std::uint64_t nextSlotVersion = 1;
    // Prepare thread only (A8/S6): staged plan awaiting cross-domain commit.
    std::unique_ptr<AudioPlan> stagedPlan;
    std::unique_ptr<AnalysisBundle> stagedAnalysisBundle;
    std::vector<std::string> stagedPlanSlotIds;
    bool hasShaderCatalog = false;

    std::atomic<bool> playingFlag{true};
    std::atomic<std::uint64_t> resetEpoch{0};
    std::atomic<bool> audioStopped{false};
    // Maps ring frame coordinates to transport streamFrame across pause/reset
    // (A10/S15): audibleStreamFrame = max(0, ringPos - streamRingOffset).
    std::atomic<std::int64_t> streamRingOffset{0};
    // Bounded-read fallback (A21): lock-free atomics retain the last coherent
    // clock snapshot across SeqLock contention (TSan-safe from any thread).
    mutable std::atomic<std::uint64_t> lastClockFrame{0};
    mutable std::atomic<std::uint64_t> lastClockGen{0};
    mutable std::atomic<bool> lastClockRunning{false};
#ifdef NT_LIVE_GPU
    // Prepare thread only: private-device custom WGSL compiler (RT-F44).
    // Created lazily on first custom shader plan and destroyed at prepareLoop exit.
    std::unique_ptr<CustomShaderCompiler> customShaderCompiler;
#endif

    playback::SeqLock<AudioStats> audioStats;
    playback::SeqLock<CallbackStats> callbackStats;
    // Audio render thread increments, `stats` reads. Relaxed counters: a read
    // may miss the newest quantum, which the percentile tolerates.
    std::array<std::atomic<std::uint32_t>, kRenderBins> renderHistogram{};
    CallbackStats callback; // device callback only
    bool primed = false;     // device callback only
    bool nullCallbackPromoted = false; // device callback only
    // The device's output latency in seconds. The GUI thread writes it
    // before the device starts, the notification thread after a reroute or a
    // restart, and the device callback reads it for the clock anchor.
    std::atomic<double> outputLatencySeconds{0.0};

    // Guards activeTelemetry / previousTelemetry / activeAnalysisTelemetry.
    // Touched ONLY on the prepare thread and wireValues() callers — NEVER on
    // the audio render thread or device callback (zero lock on realtime path).
    mutable std::mutex telemetryMutex;
    std::shared_ptr<WireTelemetryTable> activeTelemetry;
    std::shared_ptr<WireTelemetryTable> previousTelemetry;
    std::vector<AudioPlan::AnalysisTelemetryChannel> activeAnalysisTelemetry;

    // Guarded by Impl::mutex while queued in prepareTasks; dequeued and
    // executed exclusively on the prepare thread (native rule 9).
    // Consecutive plan updates coalesce only at the tail of prepareTasks so
    // slot publications and postPrepareWork callbacks act as strict FIFO
    // ordering boundaries.
    struct PrepareTask {
        bool isUpdate = false;
        std::string planJson;
        std::function<void()> fn;
    };
    // Guards prepareTasks, hooks, stopPrepare and rejection. The prepare
    // thread waits on cv.
    mutable std::mutex mutex;
    std::condition_variable cv;
    std::deque<PrepareTask> prepareTasks;
    std::function<void()> onPrepareCycle;
    std::function<void()> onPrepareShutdown;
    bool stopPrepare = false;
    std::optional<Diagnostic> rejection;
    // Written by the prepare/host threads, read by stats().
    std::atomic<std::uint64_t> publishedPlans{0};
    std::atomic<std::uint64_t> rejectedPlans{0};
    std::atomic<std::uint64_t> unconsumedPlans{0};
    std::atomic<std::uint64_t> coalescedPlans{0};
    std::atomic<std::uint64_t> retiredObjects{0};

    std::unique_ptr<audio::PlaybackDevice> device; // GUI thread
    std::unique_ptr<AnalysisThread> analysisThread; // GUI/prepare thread
    std::jthread audioThread;                      // GUI thread
    std::jthread prepareThread;                    // GUI thread

    explicit Impl(const LiveConfig& c)
        : config(c), audio(c.maxSlots), params(c.maxParams), applied(c.maxParams), events(c.eventCapacity),
          audioParamReader(params, applied), appliedSlotVersions(c.maxSlots, 0),
          planValues(c.maxParams), slotLastUsedPlanRev(c.maxSlots, 0) {
        playingFlag.store(c.startPlaying, std::memory_order_relaxed);
    }

    // ---- device callback ----
    static void render(void* user, float* interleaved, std::uint32_t frames) {
        static_cast<Impl*>(user)->renderDevice(std::span<float>(interleaved, static_cast<std::size_t>(frames) * 2));
    }
    void renderDevice(std::span<float> out) {
        if (!nullCallbackPromoted && config.backend == audio::PlaybackDevice::Backend::Null &&
            config.requestRealtimeClass) {
            nullCallbackPromoted = true;
            (void)RealtimeClass::promoteCallbackThread(config.sampleRate, config.periodFrames);
        }
        const auto frames = static_cast<std::int64_t>(out.size() / 2);
        const double callbackSeconds =
            std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
        if (flushRequested.exchange(false, std::memory_order_acq_rel)) {
            // Section 17 & SC2_6: a device change flushes the ring and starts a
            // new clock anchor; consume any pending transport boundary <= end in
            // the same transition so clockGeneration bumps once (preserving any
            // strictly newer boundary > end).
            const auto end = ring->readableEnd();
            callback.flushedFrames += static_cast<std::uint64_t>(end - ring->readFloor());
            ring->release(end);
            auto pendingBoundary = flushThroughFrame.load(std::memory_order_acquire);
            while (pendingBoundary >= 0 && pendingBoundary <= end) {
                if (flushThroughFrame.compare_exchange_weak(pendingBoundary, -1, std::memory_order_acq_rel,
                                                            std::memory_order_acquire)) {
                    break;
                }
            }
            primed = false;
            ++callback.clockGeneration;
            // AC2_3/SC2_3: single authoritative clockGeneration atomic on AudioAppliedTable
            // shared by device callback, audio producer, RenderLoop, and LiveSession.
            applied.setClockGeneration(callback.clockGeneration);
        } else {
            const auto boundary = flushThroughFrame.load(std::memory_order_acquire);
            if (boundary >= 0) {
                const auto floor = ring->readFloor();
                const auto end = ring->readableEnd();
                const auto target = std::min(boundary, end);
                if (target > floor) {
                    callback.flushedFrames += static_cast<std::uint64_t>(target - floor);
                    ring->release(target);
                }
                if (target >= boundary) {
                    auto expected = boundary;
                    if (flushThroughFrame.compare_exchange_strong(expected, -1, std::memory_order_acq_rel)) {
                        primed = false;
                        ++callback.clockGeneration;
                        applied.setClockGeneration(callback.clockGeneration);
                    }
                }
            }
        }
        const auto begin = ring->readFloor();
        const auto fill = ring->readableEnd() - begin;
        const auto count = std::min(frames, fill);
        // Section 13: the minimum ring fill, counted once the ring first held
        // a full period so the start of a session and a flush do not count.
        if (primed) {
            callback.minRingFillFrames = callback.minRingFillFrames < 0 ? fill : std::min(callback.minRingFillFrames, fill);
        } else if (fill >= frames) {
            primed = true;
            callback.minRingFillFrames = fill;
        }
        callback.devicePeriodFrames = static_cast<std::uint64_t>(frames);
        for (std::int64_t frame = 0; frame < count; ++frame) {
            const auto at = static_cast<std::size_t>(frame) * 2;
            ring->get(begin + frame, out[at], out[at + 1]);
        }
        std::fill(out.begin() + count * 2, out.end(), 0.0f);
        ring->release(begin + count);
        if (count != frames) {
            // Section 17: silence, a count and one quantum more lead up to the limit.
            ++callback.underruns;
            callback.missingFrames += static_cast<std::uint64_t>(frames - count);
            const auto raised = std::min(lead.load(std::memory_order_relaxed) + kQuantumFrames, maxLead);
            lead.store(raised, std::memory_order_relaxed);
        }
        callback.callbackFrames += static_cast<std::uint64_t>(frames);
        callback.leadFrames = lead.load(std::memory_order_relaxed);
        // F12 / A10/S15: ring positions minus transport offset are stream frames.
        // The first frame of this buffer is heard one output latency after the
        // callback started.
        const std::int64_t streamPos = std::max<std::int64_t>(0, begin - streamRingOffset.load(std::memory_order_acquire));
        callback.clockAnchorSeconds = callbackSeconds + outputLatencySeconds.load(std::memory_order_relaxed);
        callback.clockStreamSeconds = static_cast<double>(streamPos) / static_cast<double>(config.sampleRate);
        callback.hasClockAnchor = true;
        callbackStats.store(callback);
        if (hooks.deviceCallbackSamples) {
            hooks.deviceCallbackSamples(hooks.user, out.data(), static_cast<std::uint32_t>(frames));
        }
    }
    // ---- device notification thread ----
    static void notify(void* user, audio::PlaybackDevice::Notification notification) {
        auto& self = *static_cast<Impl*>(user);
        switch (notification) {
            case audio::PlaybackDevice::Notification::Rerouted:
                self.deviceChanged();
                break;
            case audio::PlaybackDevice::Notification::Stopped:
                // The device stopped on its own: no callback drains the ring
                // until it starts again. The render thread stops waiting for
                // the audible position (D7g), and the audio render thread
                // keeps taking plans.
                if (self.deviceOpen.load(std::memory_order_acquire)) {
                    self.deviceStopped.store(true, std::memory_order_release);
                    self.applied.setDeviceRunning(false);
                }
                break;
            case audio::PlaybackDevice::Notification::Started:
                // A resume after such a stop (PulseAudio suspend and resume
                // send the pair without a reroute). The device facts may have
                // changed and the ring holds frames from before the stop.
                if (self.deviceOpen.load(std::memory_order_acquire) &&
                    self.deviceStopped.exchange(false, std::memory_order_acq_rel)) {
                    self.refreshOutputLatency();
                    self.flushRequested.store(true, std::memory_order_release);
                    self.applied.setDeviceRunning(true);
                }
                break;
            default:
                break;
        }
    }
    void deviceChanged() {
        deviceChanges.fetch_add(1, std::memory_order_relaxed);
        // Before the flush, so the first anchor of the new clock generation
        // already carries the new device's latency.
        refreshOutputLatency();
        flushRequested.store(true, std::memory_order_release);
    }
    void refreshOutputLatency() {
        const double simulated = simulatedLatencySeconds.load(std::memory_order_acquire);
        if (simulated >= 0.0) {
            outputLatencySeconds.store(simulated, std::memory_order_relaxed);
        } else if (deviceOpen.load(std::memory_order_acquire)) {
            outputLatencySeconds.store(device->outputLatency().seconds, std::memory_order_relaxed);
        }
    }

    // ---- audio render thread ----
    void audioLoop(const std::stop_token& stop) {
        const RealtimeClass realtime(config.requestRealtimeClass, config.sampleRate);
        if (hooks.loopEnter) { hooks.loopEnter(hooks.user); }
        ProducerWait wait;
        AudioStats stats;
        stats.realtimeRequested = config.requestRealtimeClass;
        stats.realtimeGranted = realtime.granted();
        std::array<float, kQuantum * 2> block{};
        auto& reader = audioParamReader;
        const std::chrono::nanoseconds quantumBudget(static_cast<std::int64_t>(kQuantum) * 1'000'000'000 / config.sampleRate);
        audioStats.store(stats);
        const auto quantumStart = hooks.quantumStart;
        std::uint64_t analysisDeferredTakes = 0;
        const auto takePlan = [this, &stats, &analysisDeferredTakes](std::uint64_t generation, bool& deferred) {
            deferred = false;
            // AC3_1: check AnalysisThread activation queue room UNCONDITIONALLY
            // before calling audio.takePending() so a plan published between
            // hasPendingPlan() and takePending() can never be taken while full.
            if (analysisThread && !analysisThread->canActivate()) {
                if (audio.hasPendingPlan()) {
                    ++analysisDeferredTakes;
                    deferred = true;
                }
                return false;
            }
            if (!audio.takePending()) { return false; }
            ++stats.planSwaps;
            // Section 11.3: the new plan continues the session's stream on
            // the state it linked, from this quantum.
            audio.plan()->audio->continueAt(stats.streamFrame);
            audio.plan()->control->continueAt(stats.streamFrame);
            // AC10/SC7: arm warm-up firstDueFrame ONCE for newly created analysis
            // channels at the exact activation streamFrame (preserved channels
            // stay armed with their original deadline even while writeCount == 0).
            if (audio.plan()->signals) {
                audio.plan()->signals->armEpochOnce(stats.streamFrame);
            }
            continuity.beginPlan();
            // D7g: the render thread swaps a synced plan when this quantum is audible.
            applied.storePlan({audio.plan()->revision, stats.streamFrame, generation});
            // AC1/AC2/SC1/SC2: push unique monotonic publication token lock-free into
            // AnalysisThread's ordered activation queue (room verified above).
            if (analysisThread) {
                (void)analysisThread->activateToken(audio.plan()->analysisToken);
            }
            return true;
        };
        std::uint64_t seenReset = resetEpoch.load(std::memory_order_acquire);
        bool wasPlaying = playingFlag.load(std::memory_order_acquire);
        const auto bindSlots = [this](AudioPlan& plan) noexcept {
            for (std::size_t i = 0; i < plan.domainSlotIndices.size(); ++i) {
                const auto domIdx = plan.domainSlotIndices[i];
                if (domIdx >= audio.maxSlots()) { continue; }
                const auto* ref = audio.slot(domIdx);
                if (!ref || ref->value().version == plan.boundSlotVersions[i]) { continue; }
                const auto& val = ref->value();
                const bool isNewContent = val.version != appliedSlotVersions[domIdx];
                plan.boundSlotVersions[i] = val.version;
                appliedSlotVersions[domIdx] = val.version;
                if (val.payload) {
                    auto* stream = const_cast<AudioStreamRing*>(static_cast<const AudioStreamRing*>(val.payload.get()));
                    plan.audio->bindStreamSlot(i, (stream && stream->channels() == plan.channels) ? stream : nullptr);
                } else if (!val.samples.empty() && val.channels == plan.channels) {
                    const std::uint64_t frames = val.samples.size() / val.channels;
                    std::array<const float*, 2> ptrs{};
                    for (unsigned c = 0; c < val.channels && c < 2; ++c) {
                        ptrs[c] = val.samples.data() + static_cast<std::size_t>(c) * frames;
                    }
                    plan.audio->bindBufferSlot(i, std::span<const float* const>(ptrs.data(), val.channels), frames, isNewContent);
                } else {
                    plan.audio->bindBufferSlot(i, {}, 0, false);
                }
            }
        };
        while (wait.ready() && !stop.stop_requested()) {
            const auto currentReset = resetEpoch.load(std::memory_order_acquire);
            if (currentReset != seenReset) {
                seenReset = currentReset;
                stats.streamFrame = 0;
                continuity.beginPlan();
                // A10/S15 & AC8/SC10: re-anchor transport offset & publish explicit
                // ring-coordinate flush boundary BEFORE rendering reset audio.
                const auto boundary = ring->writeEnd();
                streamRingOffset.store(boundary, std::memory_order_release);
                flushThroughFrame.store(boundary, std::memory_order_release);
                if (auto* plan = audio.plan()) {
                    plan->audio->reset();
                    plan->control->reset();
                    for (auto& v : plan->boundSlotVersions) { v = 0; }
                    applied.storePlan({plan->revision, 0, applied.clockGeneration() + 1});
                }
                audioStats.store(stats);
            }
            if (ring->writeEnd() - ring->readFloor() >= lead.load(std::memory_order_relaxed)) {
                if (deviceStopped.load(std::memory_order_acquire)) {
                    // No callback drains the ring, so no quantum renders until
                    // the device starts again. Plans and synced params still
                    // reach the applied state, which the render thread takes
                    // at once while no device runs (D7g).
                    const auto generation = applied.clockGeneration();
                    bool deferred = false;
                    const bool swapped = takePlan(generation, deferred);
                    const auto appliedBefore = reader.syncedApplied();
                    if (auto* plan = audio.plan()) {
                        bindSlots(*plan);
                        reader.beginQuantum(plan->reads, stats.streamFrame, generation);
                        stats.planRevision = plan->revision;
                    }
                    if (swapped || deferred || reader.syncedApplied() != appliedBefore) {
                        stats.paramReadFailures = reader.failedReads();
                        stats.syncedParamsApplied = reader.syncedApplied();
                        stats.deferredTakes = audio.deferredTakes() + analysisDeferredTakes;
                        stats.playing = playingFlag.load(std::memory_order_acquire);
                        audioStats.store(stats);
                    }
                }
                wait.pause();
                continue;
            }
            if (quantumStart) { quantumStart(hooks.user, stats.streamFrame); }
            const bool isPlaying = playingFlag.load(std::memory_order_acquire);
            if (!wasPlaying && isPlaying) {
                // A10/S15 & AC8/SC10: resuming from pause discards only pause silence
                // strictly before `boundary`, preserving newly rendered resumed audio.
                const auto boundary = ring->writeEnd();
                streamRingOffset.store(boundary - static_cast<std::int64_t>(stats.streamFrame),
                                       std::memory_order_release);
                flushThroughFrame.store(boundary, std::memory_order_release);
            }
            wasPlaying = isPlaying;
            const auto generation = applied.clockGeneration();
            bool unusedDeferred = false;
            takePlan(generation, unusedDeferred);
            stats.playing = isPlaying;
            if (auto* plan = audio.plan()) {
                bindSlots(*plan);
                reader.beginQuantum(plan->reads, stats.streamFrame, generation);
                stats.planRevision = plan->revision;
                if (isPlaying) {
                    const auto started = std::chrono::steady_clock::now();
                    const auto result = plan->process(stats.streamFrame, block, reader, events, continuity);
                    if (!result.controlAccepted) { ++stats.controlRejections; }
                    stats.nonFiniteSamples += result.nonFinite;
                    stats.lateEvents += result.lateEvents;
                    stats.rejectedEvents += result.rejectedEvents;
                    stats.streamSlotUnderruns += result.streamSlotUnderruns;
                    stats.tapQuantaWritten += result.tapQuantaWritten;
                    stats.tapQuantaDropped += result.tapQuantaDropped;
                    stats.lastAudioPeak = result.peak;
                    stats.lastAudioRms = result.rms;
                    recordRenderTime(stats, std::chrono::steady_clock::now() - started, quantumBudget);
                } else {
                    block.fill(0.0f);
                    stats.lastAudioPeak = 0.0f;
                    stats.lastAudioRms = 0.0f;
                }
            } else {
                block.fill(0.0f);
                stats.lastAudioPeak = 0.0f;
                stats.lastAudioRms = 0.0f;
            }
            stats.sinkRamps = continuity.ramps();
            stats.paramReadFailures = reader.failedReads();
            stats.syncedParamsApplied = reader.syncedApplied();
            ring->write(block.data(), kQuantumFrames);
            if (isPlaying) {
                stats.streamFrame += kQuantum;
            } else {
                streamRingOffset.store(ring->writeEnd() - static_cast<std::int64_t>(stats.streamFrame),
                                       std::memory_order_release);
            }
            ++stats.quanta;
            stats.deferredTakes = audio.deferredTakes() + analysisDeferredTakes;
            audioStats.store(stats);
        }
        if (hooks.loopExit) { hooks.loopExit(hooks.user); }
    }

    // Audio render thread. Section 13 worst values: the time of one rendered
    // quantum, against the quantum's duration of audio.
    void recordRenderTime(AudioStats& stats, std::chrono::nanoseconds elapsed, std::chrono::nanoseconds budget) noexcept {
        const auto ns = static_cast<std::uint64_t>(std::max<std::int64_t>(0, elapsed.count()));
        ++stats.renderedQuanta;
        stats.renderNsTotal += ns;
        stats.renderMaxNs = std::max(stats.renderMaxNs, ns);
        if (elapsed > budget) {
            ++stats.quantaOverBudget;
            ++overBudgetRun;
            stats.longestOverBudgetRun = std::max(stats.longestOverBudgetRun, overBudgetRun);
        } else {
            overBudgetRun = 0;
        }
        renderHistogram[std::min<std::size_t>(ns / kRenderBinNs, kRenderBins - 1)].fetch_add(1, std::memory_order_relaxed);
    }
    std::uint64_t overBudgetRun = 0; // audio render thread only

    // ---- prepare thread ----
    void recycleUnusedSlotsLocked() {
        // Retire unreferenced slot payloads/indices once the audio thread has
        // moved past the last revision that referenced them (AC7/SC7, A16/S16).
        const auto activeRev = audioStats.load().planRevision;
        std::vector<std::string> toErase;
        for (const auto& [id, idx] : slotIndices) {
            if (activePlanSlotIds.contains(id) || candidatePlanSlotIds.contains(id)) { continue; }
            if (idx < slotLastUsedPlanRev.size() && activeRev > slotLastUsedPlanRev[idx]) {
                auto empty = std::make_shared<live::SlotValue>();
                empty->id = id;
                empty->version = nextSlotVersion++;
                (void)audio.publishSlot(idx, std::move(empty));
                toErase.push_back(id);
            }
        }
        for (const auto& id : toErase) { slotIndices.erase(id); }
    }

    std::size_t slotIndexFor(const std::string& id, bool trackCandidate = false) {
        if (trackCandidate) { candidatePlanSlotIds.insert(id); }
        const auto found = slotIndices.find(id);
        if (found != slotIndices.end()) { return found->second; }
        if (slotIndices.size() >= config.maxSlots) {
            recycleUnusedSlotsLocked();
        }
        // Find the lowest unused index in [0, config.maxSlots).
        std::vector<bool> used(config.maxSlots, false);
        for (const auto& [_, idx] : slotIndices) {
            if (idx < config.maxSlots) { used[idx] = true; }
        }
        for (std::size_t idx = 0; idx < config.maxSlots; ++idx) {
            if (!used[idx]) {
                slotIndices.emplace(id, idx);
                return idx;
            }
        }
        return config.maxSlots;
    }

    void prepareLoop() {
        for (;;) {
            std::function<void()> task;
            std::optional<std::string> updateJson;
            std::function<void()> cycleHook;
            {
                std::unique_lock lock(mutex);
                cv.wait_for(lock, 5ms, [this] { return stopPrepare || !prepareTasks.empty(); });
                if (stopPrepare) { break; }
                if (!prepareTasks.empty()) {
                    auto item = std::move(prepareTasks.front());
                    prepareTasks.pop_front();
                    if (item.isUpdate) {
                        updateJson = std::move(item.planJson);
                    } else {
                        task = std::move(item.fn);
                    }
                }
                cycleHook = onPrepareCycle;
            }
            audio.drain();
            if (cycleHook) { cycleHook(); }
            // Section 11.3: the blocks no plan names went with the plans drain destroyed.
            states.collect();
            controlStates.collect();
            analysisStates.collect();
            if (task) { task(); }
            else if (updateJson.has_value()) { publish(*updateJson); }
            retiredObjects.store(audio.retiredTotal(), std::memory_order_relaxed);
            stateBlocks.store(states.size(), std::memory_order_relaxed);
            controlStateBlocks.store(controlStates.size(), std::memory_order_relaxed);
            analysisStateBlocks.store(analysisStates.size(), std::memory_order_relaxed);
        }
        // Both audio and render threads have stopped: destroy all plans and state here.
        std::function<void()> shutdownHook;
        std::deque<PrepareTask> droppedTasks;
        {
            const std::lock_guard lock(mutex);
            shutdownHook = std::move(onPrepareShutdown);
            onPrepareCycle = nullptr;
            droppedTasks.swap(prepareTasks);
        }
        droppedTasks.clear();
        if (shutdownHook) { shutdownHook(); }
        {
            const std::lock_guard lock(telemetryMutex);
            activeTelemetry.reset();
            previousTelemetry.reset();
            activeAnalysisTelemetry.clear();
        }
        audio.reclaim();
        states.collect();
        controlStates.collect();
#ifdef NT_LIVE_GPU
        customShaderCompiler.reset();
#endif
        analysisStates.collect();
        stateBlocks.store(states.size(), std::memory_order_relaxed);
        controlStateBlocks.store(controlStates.size(), std::memory_order_relaxed);
        analysisStateBlocks.store(analysisStates.size(), std::memory_order_relaxed);
        retiredObjects.store(audio.retiredTotal(), std::memory_order_relaxed);
    }
    bool stagePlan(const std::string& json, Diagnostic& error) {
        stagedPlan.reset();
        stagedAnalysisBundle.reset();
        stagedPlanSlotIds.clear();
        candidatePlanSlotIds.clear();
        std::unique_ptr<AnalysisBundle> bundle;
        auto plan = buildAudioPlan(json, registry, hasShaderCatalog, config, states, controlStates, analysisStates,
                                   [this](const std::string& id) { return slotIndexFor(id, /*trackCandidate=*/true); },
#ifdef NT_LIVE_GPU
                                   customShaderCompiler,
#endif
                                   bundle, error);
        if (!plan) {
            candidatePlanSlotIds.clear();
            states.discard();
            analysisStates.discard();
            controlStates.collect();
            return false;
        }
        for (const auto& sid : plan->audio->bufferSlots()) {
            stagedPlanSlotIds.push_back(sid);
        }
        stagedPlan = std::move(plan);
        stagedAnalysisBundle = std::move(bundle);
        return true;
    }

    void commitStagedPlan(const std::function<void()>& beforePublish = {}) {
        if (!stagedPlan) { return; }
        auto plan = std::move(stagedPlan);
        const auto rev = plan->revision;
        // Section 11.1: the plan's values enter the param table before the
        // plan does. A value the previous plan already carried for its slot
        // is not written, so a host write survives an edit elsewhere in the
        // graph. A changed or new value is written, and keeps the table's
        // revision when the table already holds it.
        for (const auto& value : plan->initial) {
            auto& previous = planValues[value.slot];
            if (previous.revision != 0 && previous.width == value.width && previous.lanes == value.lanes) { continue; }
            params.writeIfChanged(value.slot, std::span<const double>(value.lanes.data(), value.width));
            previous = {1, value.lanes, value.width};
        }
        // SC12: apply caller host param overrides atomically AFTER plan defaults
        // and BEFORE publishing the new plan to the audio thread.
        if (beforePublish) { beforePublish(); }
        activePlanSlotIds.clear();
        candidatePlanSlotIds.clear();
        for (const auto& sid : stagedPlanSlotIds) {
            activePlanSlotIds.insert(sid);
            const auto it = slotIndices.find(sid);
            if (it != slotIndices.end() && it->second < slotLastUsedPlanRev.size()) {
                slotLastUsedPlanRev[it->second] = rev;
            }
        }
        stagedPlanSlotIds.clear();
        states.commit();
        analysisStates.commit();
        // AC1/AC2/SC1/SC2: stage the revision's analysis bundle BEFORE publishing the
        // audio plan and store its unique monotonic publication token on the plan.
        if (analysisThread) {
            plan->analysisToken = analysisThread->stageBundle(plan->revision, std::move(stagedAnalysisBundle));
        }
        stagedAnalysisBundle.reset();
        linkedStates.store(plan->audio->linkedStates(), std::memory_order_relaxed);
        linkedControlStates.store(plan->control->linkedStates(), std::memory_order_relaxed);
        linkedAnalysisStates.store(plan->linkedAnalysis, std::memory_order_relaxed);
        {
            const std::lock_guard lock(telemetryMutex);
            if (activeTelemetry && activeTelemetry->hasWritten()) {
                previousTelemetry = activeTelemetry;
            }
            activeTelemetry = plan->telemetry;
            activeAnalysisTelemetry = plan->analysisTelemetry;
        }
        // AC2_2/SC2_2: if publishPlan displaced an untaken audio plan, immediately
        // cancel and destroy its staged AnalysisBundle off-lock so displaced bundles
        // never accumulate in stagedQueue.
        if (auto displaced = audio.publishPlanDisplaced(std::move(plan))) {
            if (analysisThread && displaced->analysisToken != 0) {
                (void)analysisThread->cancelStagedToken(displaced->analysisToken);
            }
            unconsumedPlans.fetch_add(1, std::memory_order_relaxed);
        }
        publishedPlans.fetch_add(1, std::memory_order_relaxed);
        recycleUnusedSlotsLocked();
    }

    void discardStagedPlan(std::optional<Diagnostic> error) {
        stagedPlan.reset();
        stagedAnalysisBundle.reset();
        stagedPlanSlotIds.clear();
        candidatePlanSlotIds.clear();
        states.discard();
        analysisStates.discard();
        controlStates.collect();
        if (error) {
            {
                const std::lock_guard lock(mutex);
                rejection = std::move(*error);
            }
            rejectedPlans.fetch_add(1, std::memory_order_release);
        }
    }

    void publish(const std::string& json) {
        Diagnostic error;
        if (!stagePlan(json, error)) {
            discardStagedPlan(std::move(error));
            return;
        }
        commitStagedPlan();
    }
};

LiveSession::LiveSession(Key, std::shared_ptr<Impl> impl) : m_impl(std::move(impl)) {}

std::unique_ptr<LiveSession> LiveSession::open(const LiveConfig& config, std::string* error, LiveAudioThreadHooks hooks) {
    const auto fail = [error](const char* why) {
        if (error) { *error = why; }
        return std::unique_ptr<LiveSession>{};
    };
    if ((config.sampleRate != 44100 && config.sampleRate != 48000) || config.periodFrames == 0 ||
        config.periodFrames > 8192 || config.minLeadQuanta == 0 || config.maxLeadQuanta < config.minLeadQuanta ||
        config.maxLeadQuanta > 256 || config.maxSlots > 256 || config.maxParams == 0 ||
        config.maxParams > 100000 || config.eventCapacity == 0 || config.eventCapacity > 4096) {
        return fail("invalid live session configuration");
    }
    auto impl = std::make_shared<Impl>(config);
    impl->hooks = hooks;
    if (config.registry) { impl->registry = *config.registry; }
    registerControlOperations(impl->registry);
    registerAudioKernels(impl->registry);
    impl->hasShaderCatalog = registerLiveCatalogModules(impl->registry);
    registerFeedbackModules(impl->registry);
    const std::int64_t lead = std::max<std::int64_t>(std::int64_t{2} * config.periodFrames,
                                                     std::int64_t{config.minLeadQuanta} * kQuantumFrames);
    impl->maxLead = std::max<std::int64_t>(lead, std::int64_t{config.maxLeadQuanta} * kQuantumFrames);
    impl->lead.store(lead);
    // Room for the largest lead, one quantum the producer writes past it and
    // one device period.
    impl->ring = std::make_unique<nt::audio::PcmRing>(impl->maxLead + kQuantumFrames + config.periodFrames, 0);

    std::string deviceError;
    audio::PlaybackDevice::Selector selector;
    if (config.backend == audio::PlaybackDevice::Backend::System && !config.deviceName.empty()) {
        const std::string_view target(config.deviceName);
        selector = [target](std::span<const std::string> names) noexcept -> std::optional<std::size_t> {
            for (std::size_t i = 0; i < names.size(); ++i) {
                if (names[i] == target) { return i; }
            }
            for (std::size_t i = 0; i < names.size(); ++i) {
                if (names[i].find(target) != std::string::npos) { return i; }
            }
            return std::nullopt;
        };
    }
    impl->device = audio::PlaybackDevice::open(
        {config.backend, static_cast<int>(config.sampleRate), static_cast<int>(config.periodFrames), 2},
        {&Impl::render, &Impl::notify, impl.get()}, selector, &deviceError);
    if (!impl->device) {
        if (error) { *error = deviceError; }
        return {};
    }
    impl->deviceOpen.store(true, std::memory_order_release);
    impl->outputLatencySeconds.store(impl->device->outputLatency().seconds, std::memory_order_relaxed);
    if (config.backend == audio::PlaybackDevice::Backend::System && !config.deviceName.empty() &&
        !impl->device->selectedDevice()) {
        impl->deviceOpen.store(false, std::memory_order_release);
        impl->device->close();
        if (error) { *error = "requested audio output device not found: " + config.deviceName; }
        return {};
    }
    impl->analysisThread = std::make_unique<AnalysisThread>();
    const std::weak_ptr<Impl> weak = impl;
    impl->prepareThread = std::jthread([weak] {
        if (const auto self = weak.lock()) { self->prepareLoop(); }
    });
    impl->audioThread = std::jthread([weak](const std::stop_token& stop) {
        if (const auto self = weak.lock()) { self->audioLoop(stop); }
    });
    auto session = std::make_unique<LiveSession>(Key{}, impl);
    // Prefill the ring with its lead before the device starts.
    const auto deadline = std::chrono::steady_clock::now() + 2s;
    while (impl->ring->readableEnd() < lead && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(1ms);
    }
    if (impl->ring->readableEnd() < lead) { return fail("the audio render thread did not fill the ring"); }
    if (!impl->device->start()) { return fail("cannot start the audio device"); }
    impl->applied.setDeviceRunning(true);
    return session;
}

void LiveSession::stopAudio() {
    if (m_impl->audioStopped.exchange(true, std::memory_order_acq_rel)) { return; }
    m_impl->deviceOpen.store(false, std::memory_order_release);
    m_impl->applied.setDeviceRunning(false);
    if (m_impl->device) { m_impl->device->close(); }
    m_impl->audioThread.request_stop();
    if (m_impl->audioThread.joinable()) { m_impl->audioThread.join(); }
}

LiveSession::~LiveSession() {
    // Section 7: stop the device, then join the audio render thread, then the
    // prepare thread, which destroys the plans before it returns.
    stopAudio();
    // Stop prepare before destroying analysisThread so no concurrent setBundle occurs.
    {
        const std::lock_guard lock(m_impl->mutex);
        m_impl->stopPrepare = true;
    }
    m_impl->cv.notify_one();
    if (m_impl->prepareThread.joinable()) { m_impl->prepareThread.join(); }
    m_impl->analysisThread.reset();
}

void LiveSession::update(std::string planJson) {
    // Coalesce consecutive pending plan updates ONLY when the tail of
    // prepareTasks is another plan update, keeping burst updates O(1) while
    // treating slot publications and arbitrary postPrepareWork callbacks as
    // strict FIFO ordering boundaries. Displaced strings destroy outside mutex.
    std::string displaced;
    {
        const std::lock_guard lock(m_impl->mutex);
        if (m_impl->stopPrepare) { return; }
        if (!m_impl->prepareTasks.empty() && m_impl->prepareTasks.back().isUpdate) {
            displaced = std::move(m_impl->prepareTasks.back().planJson);
            m_impl->prepareTasks.back().planJson = std::move(planJson);
            m_impl->coalescedPlans.fetch_add(1, std::memory_order_relaxed);
        } else {
            m_impl->prepareTasks.push_back(Impl::PrepareTask{true, std::move(planJson), {}});
        }
    }
    m_impl->cv.notify_one();
}

void LiveSession::play() { m_impl->playingFlag.store(true, std::memory_order_release); }
void LiveSession::pause() { m_impl->playingFlag.store(false, std::memory_order_release); }
void LiveSession::reset() { m_impl->resetEpoch.fetch_add(1, std::memory_order_acq_rel); }
bool LiveSession::playing() const noexcept { return m_impl->playingFlag.load(std::memory_order_acquire); }

void LiveSession::publishBufferSlot(std::string slotId, unsigned channels, std::vector<float> planarSamples) {
    std::weak_ptr<Impl> weak = m_impl;
    postPrepareWork([weak, id = std::move(slotId), channels, samples = std::move(planarSamples)]() mutable {
        const auto self = weak.lock();
        if (!self) { return; }
        const auto idx = self->slotIndexFor(id);
        if (idx >= self->config.maxSlots) { return; }
        auto val = std::make_shared<live::SlotValue>();
        val->id = id;
        val->version = self->nextSlotVersion;
        val->sampleRate = self->config.sampleRate;
        val->channels = channels;
        val->samples = std::move(samples);
        (void)self->audio.publishSlot(idx, std::move(val));
        ++self->nextSlotVersion;
    });
}

void LiveSession::publishStreamSlotOnPrepareThread(const std::string& slotId, std::shared_ptr<AudioStreamRing> stream) {
    const auto idx = m_impl->slotIndexFor(slotId);
    if (idx >= m_impl->config.maxSlots) { return; }
    auto val = std::make_shared<live::SlotValue>();
    val->id = slotId;
    val->version = m_impl->nextSlotVersion;
    val->sampleRate = m_impl->config.sampleRate;
    val->channels = stream ? stream->channels() : 2;
    val->payload = std::move(stream);
    (void)m_impl->audio.publishSlot(idx, std::move(val));
    ++m_impl->nextSlotVersion;
}

void LiveSession::publishStreamSlot(std::string slotId, std::shared_ptr<AudioStreamRing> stream) {
    std::weak_ptr<Impl> weak = m_impl;
    postPrepareWork([weak, id = std::move(slotId), stream = std::move(stream)]() mutable {
        const auto self = weak.lock();
        if (!self) { return; }
        const auto idx = self->slotIndexFor(id);
        if (idx >= self->config.maxSlots) { return; }
        auto val = std::make_shared<live::SlotValue>();
        val->id = id;
        val->version = self->nextSlotVersion;
        val->sampleRate = self->config.sampleRate;
        val->channels = stream ? stream->channels() : 2;
        val->payload = std::move(stream);
        (void)self->audio.publishSlot(idx, std::move(val));
        ++self->nextSlotVersion;
    });
}

bool LiveSession::preparePlanOnPrepareThread(const std::string& planJson, Diagnostic* error) {
    Diagnostic diag;
    if (!m_impl->stagePlan(planJson, diag)) {
        if (error) { *error = std::move(diag); }
        return false;
    }
    return true;
}

std::shared_ptr<SignalHistoryBank> LiveSession::stagedSignalsOnPrepareThread() const noexcept {
    return m_impl->stagedAnalysisBundle ? m_impl->stagedAnalysisBundle->signals : nullptr;
}

void LiveSession::commitPreparedPlanOnPrepareThread(std::function<void()> beforePublish) {
    m_impl->commitStagedPlan(beforePublish);
}

void LiveSession::discardPreparedPlanOnPrepareThread(std::optional<Diagnostic> rejectionError) {
    m_impl->discardStagedPlan(std::move(rejectionError));
}

void LiveSession::postPrepareWork(std::function<void()> task) {
    if (!task) { return; }
    {
        const std::lock_guard lock(m_impl->mutex);
        if (m_impl->stopPrepare) { return; }
        m_impl->prepareTasks.push_back(Impl::PrepareTask{false, {}, std::move(task)});
    }
    m_impl->cv.notify_one();
}

void LiveSession::setPrepareHooks(std::function<void()> onCycle, std::function<void()> onShutdown) {
    const std::lock_guard lock(m_impl->mutex);
    m_impl->onPrepareCycle = std::move(onCycle);
    m_impl->onPrepareShutdown = std::move(onShutdown);
}

ControlStateStore& LiveSession::controlStateStore() { return m_impl->controlStates; }

RenderClockView LiveSession::renderClockView(double presentationSeconds) const {
    // A21: bounded tryLoad from a single coherent CallbackStats snapshot,
    // retaining the last coherent view on contention (section 11.4).
    const auto fallbackView = [this]() noexcept -> RenderClockView {
        return {m_impl->lastClockFrame.load(std::memory_order_acquire),
                m_impl->lastClockGen.load(std::memory_order_acquire),
                m_impl->lastClockRunning.load(std::memory_order_acquire)};
    };
    CallbackStats c{};
    if (!m_impl->callbackStats.tryLoad(c, 8)) {
        return fallbackView();
    }
    const double rate = static_cast<double>(m_impl->config.sampleRate);
    double seconds = 0.0;
    const bool paused = !m_impl->playingFlag.load(std::memory_order_acquire);
    const bool stopped = m_impl->deviceStopped.load(std::memory_order_acquire);
    if (!c.hasClockAnchor || paused) {
        AudioStats a{};
        if (m_impl->audioStats.tryLoad(a, 8)) {
            seconds = static_cast<double>(a.streamFrame) / rate;
        } else {
            return fallbackView();
        }
    } else {
        seconds = c.clockStreamSeconds + (presentationSeconds - c.clockAnchorSeconds);
        if (stopped) {
            AudioStats a{};
            if (m_impl->audioStats.tryLoad(a, 8)) {
                seconds = std::min(seconds, static_cast<double>(a.streamFrame) / rate);
            }
        }
    }
    const auto audibleFrame = static_cast<std::uint64_t>(std::max(0.0, seconds) * rate);
    const bool running = m_impl->applied.deviceRunning();
    m_impl->lastClockFrame.store(audibleFrame, std::memory_order_release);
    m_impl->lastClockGen.store(c.clockGeneration, std::memory_order_release);
    m_impl->lastClockRunning.store(running, std::memory_order_release);
    return {audibleFrame, c.clockGeneration, running};
}

double LiveSession::predictAudioSeconds(double presentationSeconds) const {
    const auto c = m_impl->callbackStats.load();
    const bool paused = !m_impl->playingFlag.load(std::memory_order_acquire);
    if (!c.hasClockAnchor || paused) {
        const auto a = m_impl->audioStats.load();
        return static_cast<double>(a.streamFrame) / static_cast<double>(m_impl->config.sampleRate);
    }
    const double predicted = c.clockStreamSeconds + (presentationSeconds - c.clockAnchorSeconds);
    if (!m_impl->deviceStopped.load(std::memory_order_acquire)) { return predicted; }
    // A stopped device plays nothing, so the audible position holds at the
    // frames rendered so far instead of following the wall clock.
    const auto a = m_impl->audioStats.load();
    return std::min(predicted, static_cast<double>(a.streamFrame) / static_cast<double>(m_impl->config.sampleRate));
}

LiveStats LiveSession::stats() const {
    const auto audio = m_impl->audioStats.load();
    const auto callback = m_impl->callbackStats.load();
    LiveStats result;
    result.quanta = audio.quanta;
    result.streamFrame = audio.streamFrame;
    result.planRevision = audio.planRevision;
    result.planSwaps = audio.planSwaps;
    result.nonFiniteSamples = audio.nonFiniteSamples;
    result.controlRejections = audio.controlRejections;
    result.deferredTakes = audio.deferredTakes;
    result.paramReadFailures = audio.paramReadFailures;
    result.syncedParamsApplied = audio.syncedParamsApplied;
    result.lateEvents = audio.lateEvents;
    result.rejectedEvents = audio.rejectedEvents;
    result.droppedEvents = m_impl->events.dropped();
    result.realtimeRequested = audio.realtimeRequested;
    result.realtimeGranted = audio.realtimeGranted;
    result.playing = audio.playing;
    result.lastAudioPeak = audio.lastAudioPeak;
    result.lastAudioRms = audio.lastAudioRms;
    result.streamSlotUnderruns = audio.streamSlotUnderruns;
    result.callbackFrames = callback.callbackFrames;
    result.underruns = callback.underruns;
    result.missingFrames = callback.missingFrames;
    result.flushedFrames = callback.flushedFrames;
    result.clockGeneration = callback.clockGeneration;
    result.leadFrames = callback.leadFrames;
    result.publishedPlans = m_impl->publishedPlans.load(std::memory_order_relaxed);
    result.rejectedPlans = m_impl->rejectedPlans.load(std::memory_order_acquire);
    result.unconsumedPlans = m_impl->unconsumedPlans.load(std::memory_order_relaxed);
    result.coalescedPlans = m_impl->coalescedPlans.load(std::memory_order_relaxed);
    result.retiredObjects = m_impl->retiredObjects.load(std::memory_order_relaxed);
    result.deviceChanges = m_impl->deviceChanges.load(std::memory_order_relaxed);
    result.stateBlocks = m_impl->stateBlocks.load(std::memory_order_relaxed);
    result.linkedStates = m_impl->linkedStates.load(std::memory_order_relaxed);
    result.controlStateBlocks = m_impl->controlStateBlocks.load(std::memory_order_relaxed);
    result.linkedControlStates = m_impl->linkedControlStates.load(std::memory_order_relaxed);
    result.sinkRamps = audio.sinkRamps;
    result.renderedQuanta = audio.renderedQuanta;
    result.renderMeanNs = audio.renderedQuanta == 0 ? 0 : audio.renderNsTotal / audio.renderedQuanta;
    result.renderMaxNs = audio.renderMaxNs;
    result.quantaOverBudget = audio.quantaOverBudget;
    result.longestOverBudgetRun = audio.longestOverBudgetRun;
    {
        std::array<std::uint64_t, kRenderBins> counts{};
        std::uint64_t total = 0;
        for (std::size_t i = 0; i < kRenderBins; ++i) {
            counts[i] = m_impl->renderHistogram[i].load(std::memory_order_relaxed);
            total += counts[i];
        }
        // The smallest bin edge with at least 99.9% of the quanta at or below it.
        const auto target = total - total / 1000;
        std::uint64_t seen = 0;
        for (std::size_t i = 0; i < kRenderBins && total > 0; ++i) {
            seen += counts[i];
            if (seen >= target) {
                result.renderP999Ns = i + 1 == kRenderBins ? audio.renderMaxNs : (i + 1) * kRenderBinNs;
                break;
            }
        }
    }
    result.minRingFillFrames = callback.minRingFillFrames;
    result.devicePeriodFrames = callback.devicePeriodFrames;
    result.tapQuantaWritten = audio.tapQuantaWritten;
    result.tapQuantaDropped = audio.tapQuantaDropped;
    result.analysisStateBlocks = m_impl->analysisStateBlocks.load(std::memory_order_relaxed);
    result.linkedAnalysisStates = m_impl->linkedAnalysisStates.load(std::memory_order_relaxed);
    if (m_impl->analysisThread) {
        result.analysisEntriesWritten = m_impl->analysisThread->stats().entriesWritten;
        if (const auto bank = m_impl->analysisThread->activeSignals()) {
            const auto sigStats = bank->stats();
            result.analysisLateReads = sigStats.lateReads;
            result.analysisStaleReads = sigStats.staleReads;
        }
    }
    return result;
}

std::vector<WireTelemetrySample> LiveSession::wireValues() const {
    std::shared_ptr<WireTelemetryTable> active;
    std::shared_ptr<WireTelemetryTable> previous;
    std::vector<AudioPlan::AnalysisTelemetryChannel> analysisChannels;
    {
        const std::lock_guard lock(m_impl->telemetryMutex);
        active = m_impl->activeTelemetry;
        previous = m_impl->previousTelemetry;
        analysisChannels = m_impl->activeAnalysisTelemetry;
    }
    std::vector<WireTelemetrySample> out;
    const auto table = (active && active->hasWritten()) ? active : (previous ? previous : active);
    if (table && table->hasWritten()) {
        table->appendSnapshot(out);
    }
    if (!analysisChannels.empty() && m_impl->analysisThread) {
        if (const auto bank = m_impl->analysisThread->activeSignals()) {
            for (const auto& ch : analysisChannels) {
                const auto* hist = bank->get(ch.signalId);
                if (!hist) { continue; }
                SignalEntry entry{};
                if (!hist->latest(entry)) { continue; }
                const double raw = entry.lanes[0];
                WireTelemetrySample sample;
                sample.sourceNodeId = ch.sourceNodeId;
                sample.sourceHandle = ch.sourceHandle;
                sample.kind = WireValueKind::Control;
                sample.value = std::isfinite(raw) ? static_cast<float>(raw) : 0.0f;
                out.push_back(std::move(sample));
            }
        }
    }
    return out;
}

std::optional<Diagnostic> LiveSession::lastRejection() const {
    const std::lock_guard lock(m_impl->mutex);
    return m_impl->rejection;
}

bool LiveSession::waitForRevision(std::uint64_t revision, std::chrono::milliseconds timeout) const {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    for (;;) {
        const auto st = m_impl->audioStats.load();
        if (st.planSwaps > 0 && st.planRevision >= revision) { return true; }
        if (std::chrono::steady_clock::now() >= deadline) { return false; }
        std::this_thread::sleep_for(1ms);
    }
}

bool LiveSession::setParam(std::uint32_t slot, std::span<const double> lanes) {
    return m_impl->params.write(slot, lanes) != 0;
}

bool LiveSession::sendEvent(const AudioEvent& event) { return m_impl->events.send(event); }

const ParamTable& LiveSession::params() const { return m_impl->params; }

const AudioAppliedTable& LiveSession::audioApplied() const { return m_impl->applied; }

std::uint64_t LiveSession::clockGeneration() const noexcept {
    return m_impl->applied.clockGeneration();
}

std::shared_ptr<const SignalHistoryBank> LiveSession::signalHistory() const {
    return m_impl->analysisThread ? m_impl->analysisThread->activeSignals() : nullptr;
}

std::shared_ptr<const SignalHistoryBank> LiveSession::signalHistoryForRevision(std::uint64_t revision) const {
    return m_impl->analysisThread ? m_impl->analysisThread->signalHistoryForRevision(revision) : nullptr;
}

std::shared_ptr<const SignalHistoryBank> LiveSession::signalHistoryForToken(std::uint64_t token) const {
    return m_impl->analysisThread ? m_impl->analysisThread->signalHistoryForToken(token) : nullptr;
}

std::uint64_t LiveSession::activeAnalysisRevision() const noexcept {
    return m_impl->analysisThread ? m_impl->analysisThread->activeRevision() : 0;
}

std::uint64_t LiveSession::activeAnalysisToken() const noexcept {
    return m_impl->analysisThread ? m_impl->analysisThread->activeToken() : 0;
}

void LiveSession::simulateDeviceChangeForTest(std::optional<double> outputLatencySeconds) {
    if (outputLatencySeconds) { m_impl->simulatedLatencySeconds.store(*outputLatencySeconds, std::memory_order_release); }
    m_impl->deviceChanged();
}

bool LiveSession::stopDeviceForTest() { return m_impl->device->stop(); }

bool LiveSession::startDeviceForTest() { return m_impl->device->start(); }

} // namespace nt::realtime
