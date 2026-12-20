#include "nodetool/realtime/control.h"
#include "nodetool/realtime/math.h"
#include "plan_analysis.h"
#include <algorithm>
#include <atomic>
#include <bit>
#include <cmath>
#include <cstring>
#include <queue>
#include <type_traits>

namespace nt::realtime {
namespace {
constexpr int kHandoverAttempts = 64;
constexpr std::uint64_t kMaxAudioHandoverCatchup = 64;

// Shared +1 ULP quantum boundary rounding used by both tick() and reposition()
// so exact quantum timestamps (e.g. 3456/48000 = quantum 27) agree identically (AC3_2).
std::uint64_t quantumStepForSeconds(double seconds, double sampleRate, double quantum) noexcept {
    const double steps = seconds * sampleRate / quantum;
    if (!std::isfinite(steps) || steps <= 0.0 || steps >= 0x1p53) { return 0; }
    const double rounded = std::bit_cast<double>(std::bit_cast<std::uint64_t>(steps) + 1);
    return static_cast<std::uint64_t>(rounded);
}

// Self-contained single-writer seqlock using atomic words so nodetool_realtime
// stays free of audio-io dependencies and TSan-clean during cross-domain
// stateful control hand-overs (section 11.3, RT-F47).
template <typename T>
class ControlSeqLock {
    static_assert(std::is_trivially_copyable_v<T>);
    static constexpr std::size_t kWords = (sizeof(T) + 7) / 8;

public:
    ControlSeqLock() noexcept { store(T{}); }

    void store(const T& value) noexcept {
        std::array<std::uint64_t, kWords> words{};
        std::memcpy(words.data(), &value, sizeof(T));
        const std::uint64_t s = m_seq.load(std::memory_order_relaxed);
        m_seq.store(s + 1, std::memory_order_relaxed);
        std::atomic_thread_fence(std::memory_order_release);
        for (std::size_t i = 0; i < kWords; ++i) { m_words[i].store(words[i], std::memory_order_relaxed); }
        m_seq.store(s + 2, std::memory_order_release);
    }

    bool tryLoad(T& out, int attempts) const noexcept {
        std::array<std::uint64_t, kWords> words{};
        for (int i = 0; i < attempts; ++i) {
            const std::uint64_t s1 = m_seq.load(std::memory_order_acquire);
            if ((s1 & 1u) != 0) { continue; }
            for (std::size_t w = 0; w < kWords; ++w) { words[w] = m_words[w].load(std::memory_order_relaxed); }
            std::atomic_thread_fence(std::memory_order_acquire);
            if (m_seq.load(std::memory_order_relaxed) != s1) { continue; }
            std::memcpy(&out, words.data(), sizeof(T));
            return true;
        }
        return false;
    }

private:
    std::atomic<std::uint64_t> m_seq{0};
    std::array<std::atomic<std::uint64_t>, kWords> m_words{};
};

enum class Op {
    constant, seconds, beats, dt, frame, width, height,
    add, subtract, multiply, divide, minimum, maximum, less, equal, remap,
    vec2, vec3, vec4, lane, sine, noise, pow, tanh, signalRead,
    damp, envelope, oscillator, hold, integrate, counter, seqStep
};
constexpr unsigned kSeqStepMaxSteps = 16;
constexpr unsigned kSeqStepInputs = 5 + kSeqStepMaxSteps * 3;
struct Definition { std::string_view name; Op op; unsigned inputs; bool stateful; };
constexpr Definition definitions[] = {
    {"constant", Op::constant, 0, false}, {"time.seconds", Op::seconds, 0, false},
    {"time.beats", Op::beats, 0, false}, {"time.dt", Op::dt, 0, false},
    {"time.frame", Op::frame, 0, false}, {"output.width", Op::width, 0, false},
    {"output.height", Op::height, 0, false}, {"add", Op::add, 2, false},
    {"subtract", Op::subtract, 2, false}, {"multiply", Op::multiply, 2, false},
    {"divide", Op::divide, 2, false}, {"min", Op::minimum, 2, false},
    {"max", Op::maximum, 2, false}, {"less", Op::less, 2, false},
    {"equal", Op::equal, 2, false}, {"remap", Op::remap, 5, false},
    {"vec2", Op::vec2, 2, false}, {"vec3", Op::vec3, 3, false},
    {"vec4", Op::vec4, 4, false}, {"lane", Op::lane, 1, false},
    {"sine", Op::sine, 0, false}, {"noise", Op::noise, 0, false},
    {"pow", Op::pow, 2, false}, {"tanh", Op::tanh, 1, false},
    {"signal.read", Op::signalRead, 0, false}, {"damp", Op::damp, 2, true},
    {"envelope", Op::envelope, 3, true}, {"oscillator", Op::oscillator, 1, true},
    {"sample_hold", Op::hold, 1, true}, {"integrator", Op::integrate, 1, true},
    {"counter", Op::counter, 2, true}, {"seq.step", Op::seqStep, kSeqStepInputs, true}
};
// Values built on the prepare thread, read on the executor's owning thread.
struct Instruction {
    Op op{};
    std::uint32_t inputOffset = 0;
    std::uint32_t inputCount = 0;
    ControlValue literal;
    unsigned output = 0;
    unsigned width = 1;
    std::uint32_t seed = 0;
    std::uint32_t signalId = 0;
    int signalStateIndex = -1;
    int stateIndex = -1;
    bool stateful = false;
    bool stepRequired = false;
};
// Cleared by the host in prepare/reset, exclusively mutated by the owner thread.
struct State {
    std::array<double, 4> value{};
    double phase = 0;
    std::uint64_t index = 0;
    ControlValue lastOutput{};
    bool high = false;
    bool hasOutput = false;
};
// Trivially copyable snapshot published after each step for cross-domain handover.
struct StateSnapshot {
    std::array<double, 4> value{};
    double phase = 0;
    std::uint64_t index = 0;
    std::uint64_t completed = 0;
    ControlValue lastOutput{};
    bool high = false;
    bool hasOutput = false;
    bool valid = false;
};
std::uint32_t nodeSeed(std::uint32_t session, std::string_view node) {
    auto seed = session ^ 2166136261u;
    for (unsigned char c : node) { seed = (seed ^ c) * 16777619u; }
    return seed;
}
double clearSmall(double value) noexcept { return std::abs(value) < 1e-30 ? 0 : value; }
// Callers prove |value| < 2^52 before this conversion.
std::int64_t floorBounded(double value) noexcept {
    const auto integer = static_cast<std::int64_t>(value);
    return static_cast<double>(integer) > value ? integer - 1 : integer;
}
double phase(double value) noexcept {
    if (!std::isfinite(value) || std::abs(value) >= 0x1p52) { return 0; }
    return value - static_cast<double>(floorBounded(value));
}
}

struct ControlStateBlock::Impl {
    ControlDomain domain = ControlDomain::render;
    // Live state and step watermark: owning domain's realtime thread only.
    State state{};
    std::uint64_t completed = 0;
    // Written by the owning domain's realtime thread, read by the receiving
    // domain's realtime thread during cross-domain handover (RT-F47).
    ControlSeqLock<StateSnapshot> snapshot;

    explicit Impl(ControlDomain d) noexcept : domain(d) {}

    void publishSnapshot() noexcept {
        StateSnapshot snap;
        snap.value = state.value;
        snap.phase = state.phase;
        snap.index = state.index;
        snap.completed = completed;
        snap.lastOutput = state.lastOutput;
        snap.high = state.high;
        snap.hasOutput = state.hasOutput;
        snap.valid = true;
        snapshot.store(snap);
    }
};

ControlStateBlock::ControlStateBlock(ControlDomain domain) : m_impl(std::make_unique<Impl>(domain)) {}
ControlStateBlock::~ControlStateBlock() = default;
ControlDomain ControlStateBlock::domain() const noexcept { return m_impl->domain; }

ControlStateStore::Acquired ControlStateStore::acquire(const std::string& key, ControlDomain domain) {
    auto& entry = m_entries[key];
    auto& target = domain == ControlDomain::render ? entry.render : entry.audio;
    auto& other = domain == ControlDomain::render ? entry.audio : entry.render;
    if (!entry.render && !entry.audio) {
        target = std::make_shared<ControlStateBlock>(domain);
        entry.lastDomain = domain;
        return {target, nullptr, true, false};
    }
    if (entry.lastDomain == domain && target) {
        return {target, nullptr, false, false};
    }
    // Cross-domain hand-over (section 11.3, RT-F47): keep the previous
    // domain's block alive for lock-free snapshot transfer and give the new
    // domain its own block so both realtime threads never mutate one block.
    std::shared_ptr<const ControlStateBlock> previous =
        entry.lastDomain == ControlDomain::render ? entry.render : entry.audio;
    if (!previous) { previous = other; }
    target = std::make_shared<ControlStateBlock>(domain);
    entry.lastDomain = domain;
    return {target, previous, previous == nullptr, previous != nullptr};
}

std::size_t ControlStateStore::collect() {
    std::size_t removed = 0;
    for (auto it = m_entries.begin(); it != m_entries.end();) {
        auto& entry = it->second;
        if (entry.render && entry.render.use_count() == 1) { entry.render.reset(); }
        if (entry.audio && entry.audio.use_count() == 1) { entry.audio.reset(); }
        if (!entry.render && !entry.audio) {
            it = m_entries.erase(it);
            ++removed;
            continue;
        }
        if (entry.lastDomain == ControlDomain::render && !entry.render && entry.audio) {
            entry.lastDomain = ControlDomain::audio;
        } else if (entry.lastDomain == ControlDomain::audio && !entry.audio && entry.render) {
            entry.lastDomain = ControlDomain::render;
        }
        ++it;
    }
    return removed;
}

// Same exclusive affinity as ControlExecutor. All storage allocated at prepare.
struct ControlExecutor::Storage {
    struct StatefulBinding {
        std::shared_ptr<ControlStateBlock> block;
        std::shared_ptr<const ControlStateBlock> handoverFrom;
        bool handoverApplied = false;
    };

    std::vector<Instruction> instructions;
    std::vector<unsigned> inputTable;
    std::vector<int> constantInstrByReg;
    std::vector<ControlValue> registers;
    std::vector<StatefulBinding> bindings;
    // Separate fixed-step cursor (for stateful controls stepped per quantum) vs
    // presentation cursor (committed only on successful frame submit, AC9/SC8).
    std::vector<SignalReadState> stepSignalStates;
    std::vector<SignalReadState> committedFrameSignalStates;
    std::vector<SignalReadState> pendingFrameSignalStates;
    ControlDomain domain = ControlDomain::render;
    double sampleRate = 44100;
    double quantum = 128;
    std::uint64_t completed = 0;
    double lastSeconds = 0;
    std::size_t linked = 0;
    std::size_t handedOver = 0;
    bool hasState = false;
    bool pendingHandovers = false;

    std::uint64_t evaluate(const TickContext& tick, bool advance, std::uint64_t stepNumber,
                           const SignalHistoryBank* signals,
                           bool recordSignalStats,
                           std::uint64_t& lateReads, std::uint64_t& staleReads) noexcept {
        std::uint64_t evaluated = 0;
        for (const auto& instruction : instructions) {
            auto& output = registers[instruction.output];
            if (advance && !instruction.stepRequired) { continue; }
            if (instruction.stateful) {
                auto& block = *bindings[static_cast<std::size_t>(instruction.stateIndex)].block->m_impl;
                if (!advance) {
                    if (block.state.hasOutput) { output = block.state.lastOutput; }
                    continue;
                }
                if (stepNumber != 0 && block.completed >= stepNumber) {
                    if (block.state.hasOutput) { output = block.state.lastOutput; }
                    continue;
                }
                auto& state = block.state;
                ++evaluated;
                const auto input = [&](unsigned port, unsigned lane) {
                    const auto& value = registers[inputTable[instruction.inputOffset + port]];
                    return value.lanes[value.width == 1 ? 0 : lane];
                };
                if (instruction.op == Op::seqStep) {
                    const auto readScalar = [&](unsigned port, double fallback) noexcept {
                        const double v = input(port, 0);
                        return std::isfinite(v) ? v : fallback;
                    };
                    const double bpm = std::clamp(readScalar(0, 120.0), 20.0, 300.0);
                    const double rawSteps = readScalar(1, 8.0);
                    const auto steps = static_cast<unsigned>(std::clamp(std::floor(rawSteps + 0.5), 1.0, 16.0));
                    const double subdivision = std::clamp(readScalar(2, 4.0), 0.25, 16.0);
                    const double gateLength = std::clamp(readScalar(3, 0.65), 0.05, 0.98);
                    const double rootNote = std::clamp(readScalar(4, 48.0), 0.0, 127.0);

                    const auto stepIdx = static_cast<unsigned>(state.index % steps);
                    const unsigned basePort = 5u + stepIdx * 3u;
                    const double stepGate = readScalar(basePort + 0u, 0.0);
                    const double stepOffset = std::clamp(readScalar(basePort + 1u, 0.0), -48.0, 48.0);
                    const double stepVelocity = std::clamp(readScalar(basePort + 2u, 0.8), 0.0, 1.0);

                    const double stepInc = (bpm / 60.0) * subdivision * tick.dt;
                    const bool activeStep = stepGate > 0.5;
                    const bool gateHigh = activeStep && (state.phase < gateLength || state.phase < stepInc);
                    if (gateHigh) {
                        const double midiNote = std::clamp(rootNote + stepOffset, 0.0, 127.0);
                        state.value[0] = 440.0 * math::power(2.0, (midiNote - 69.0) / 12.0);
                        state.value[1] = stepVelocity;
                        state.high = true;
                    }

                    output.lanes[0] = state.high
                        ? state.value[0]
                        : 440.0 * math::power(2.0, (rootNote - 69.0) / 12.0);
                    output.lanes[1] = gateHigh ? 1.0 : 0.0;
                    output.lanes[2] = state.high ? state.value[1] : 0.0;
                    output.lanes[3] = static_cast<double>(stepIdx);

                    const double nextPhase = state.phase + stepInc;
                    if (std::isfinite(nextPhase) && nextPhase >= 0.0 && nextPhase < 0x1p52) {
                        if (nextPhase >= 1.0) {
                            const auto adv = static_cast<std::uint64_t>(floorBounded(nextPhase));
                            state.index += adv;
                            state.phase = nextPhase - static_cast<double>(adv);
                        } else {
                            state.phase = nextPhase;
                        }
                    }
                    state.lastOutput = output;
                    state.hasOutput = true;
                    if (stepNumber != 0) { block.completed = stepNumber; }
                    continue;
                }
                if (instruction.op == Op::oscillator || instruction.op == Op::hold) {
                    const double increment = input(0, 0) * tick.dt;
                    const double next = state.phase + increment;
                    if (instruction.op == Op::hold && std::isfinite(next) && std::abs(next) < 0x1p52) {
                        // Negative crossings move through the same cyclic uint64 sequence.
                        state.index += static_cast<std::uint64_t>(floorBounded(next));
                    }
                    state.phase = phase(next);
                }
                for (unsigned lane = 0; lane < instruction.width; ++lane) {
                    double value = 0;
                    const auto a = [&] { return input(0, lane); };
                    const auto b = [&] { return input(1, lane); };
                    switch (instruction.op) {
                    case Op::damp: {
                        const double decay = b() <= 0 ? 0 : math::exponential(-tick.dt / b());
                        value = a() + (state.value[lane] - a()) * decay;
                        state.value[lane] = clearSmall(value); value = state.value[lane]; break;
                    }
                    case Op::envelope: {
                        const bool high = a() > 0;
                        const double duration = high ? b() : input(2, lane);
                        const double step = duration <= 0 ? 1 : tick.dt / duration;
                        value = std::clamp(state.value[lane] + (high ? step : -step), 0.0, 1.0);
                        state.value[lane] = clearSmall(value); break;
                    }
                    case Op::oscillator: value = math::sine(6.2831853071795864769 * state.phase); break;
                    case Op::hold: value = math::noise(state.index, instruction.seed); break;
                    case Op::integrate: value = clearSmall(state.value[lane] + a() * tick.dt); state.value[lane] = value; break;
                    case Op::counter: {
                        const bool high = a() > 0;
                        if (b() > 0) { state.value[0] = 0; }
                        else if (high && !state.high) { state.value[0] += 1; }
                        state.high = high; value = state.value[0]; break;
                    }
                    default: break;
                    }
                    output.lanes[lane] = value;
                }
                state.lastOutput = output;
                state.hasOutput = true;
                if (stepNumber != 0) { block.completed = stepNumber; }
                continue;
            }
            if (instruction.op == Op::signalRead) {
                ++evaluated;
                const auto stateIdx = static_cast<std::size_t>(instruction.signalStateIndex);
                auto& readState = advance ? stepSignalStates[stateIdx] : pendingFrameSignalStates[stateIdx];
                if (!advance) {
                    readState = committedFrameSignalStates[stateIdx];
                }
                if (signals) {
                    if (const auto* history = signals->get(instruction.signalId)) {
                        const double rawFrame = tick.seconds * sampleRate;
                        const std::uint64_t audibleFrame =
                            (std::isfinite(rawFrame) && rawFrame > 0.0)
                                ? static_cast<std::uint64_t>(std::floor(rawFrame + 1e-6))
                                : 0;
                        // Fixed-quantum step reads advance stepSignalStates without recording
                        // presentation stats; presentation reads advance pendingFrameSignalStates
                        // and record stats only when recordSignalStats is true (AC9/SC8).
                        const bool recStats = !advance && recordSignalStats;
                        const bool advCursor = advance ? true : recordSignalStats;
                        const auto res = history->readAt(
                            audibleFrame, static_cast<std::uint32_t>(sampleRate), readState, recStats, advCursor);
                        if (recStats) {
                            if (res.late) { ++lateReads; }
                            if (res.stale) { ++staleReads; }
                        }
                        for (unsigned lane = 0; lane < instruction.width; ++lane) {
                            output.lanes[lane] = res.lanes[lane];
                        }
                        continue;
                    }
                }
                for (unsigned lane = 0; lane < instruction.width; ++lane) {
                    output.lanes[lane] = readState.hasValue ? readState.lanes[lane] : 0.0;
                }
                continue;
            }
            ++evaluated;
            const auto input = [&](unsigned port, unsigned lane) {
                const auto& value = registers[inputTable[instruction.inputOffset + port]];
                return value.lanes[value.width == 1 ? 0 : lane];
            };
            for (unsigned lane = 0; lane < instruction.width; ++lane) {
                double value = 0;
                const auto a = [&] { return input(0, lane); };
                const auto b = [&] { return input(1, lane); };
                switch (instruction.op) {
                case Op::constant: value = instruction.literal.lanes[lane]; break;
                case Op::seconds: value = tick.seconds; break;
                case Op::beats: value = tick.beats; break;
                case Op::dt: value = tick.dt; break;
                case Op::frame: value = static_cast<double>(tick.frame); break;
                case Op::width: value = tick.width; break;
                case Op::height: value = tick.height; break;
                case Op::add: value = a() + b(); break;
                case Op::subtract: value = a() - b(); break;
                case Op::multiply: value = a() * b(); break;
                case Op::divide: value = b() == 0 ? 0 : a() / b(); break;
                case Op::minimum: value = std::min(a(), b()); break;
                case Op::maximum: value = std::max(a(), b()); break;
                case Op::less: value = a() < b() ? 1 : 0; break;
                case Op::equal: value = a() == b() ? 1 : 0; break;
                case Op::pow: value = math::power(a(), b()); break;
                case Op::tanh: value = math::hyperbolicTangent(a()); break;
                case Op::remap: {
                    const double range = input(2, lane) - b();
                    value = range == 0 ? input(3, lane) : input(3, lane) +
                        (a() - b()) / range * (input(4, lane) - input(3, lane));
                    break;
                }
                case Op::vec2: case Op::vec3: case Op::vec4: value = input(lane, 0); break;
                case Op::lane: {
                    const auto laneIdx = static_cast<unsigned>(instruction.literal.lanes[0]);
                    const auto& src = registers[inputTable[instruction.inputOffset]];
                    value = laneIdx < src.width ? src.lanes[laneIdx] : 0.0;
                    break;
                }
                case Op::sine:
                    value = math::sine(6.2831853071795864769 * phase(tick.seconds * instruction.literal.lanes[0] + instruction.literal.lanes[1])); break;
                case Op::noise: {
                    const double bucket = tick.seconds * instruction.literal.lanes[0];
                    value = std::isfinite(bucket) && bucket >= 0 && bucket < 0x1p64 ?
                        math::noise(static_cast<std::uint64_t>(bucket), instruction.seed) : 0;
                    break;
                }
                default: break;
                }
                output.lanes[lane] = value;
            }
        }
        return evaluated;
    }

    void publishSnapshots() noexcept {
        for (auto& binding : bindings) { binding.block->m_impl->publishSnapshot(); }
    }
};

void registerControlOperations(Registry& registry) {
    for (const auto& definition : definitions) {
        (definition.stateful ? registry.statefulOps : registry.analyticOps).emplace(definition.name);
    }
}
ControlExecutor::ControlExecutor(std::unique_ptr<Storage> storage) : storage_(std::move(storage)) {}
ControlExecutor::~ControlExecutor() = default;
std::span<const ControlValue> ControlExecutor::registers() const noexcept { return storage_->registers; }
bool ControlExecutor::setConstant(unsigned reg, const ControlValue& value) noexcept {
    if (value.width == 0 || value.width > value.lanes.size()) { return false; }
    return setConstant(reg, std::span<const double>(value.lanes.data(), value.width));
}
void ControlExecutor::continueAt(std::uint64_t streamFrame) noexcept {
    auto& data = *storage_;
    const auto q = static_cast<std::uint64_t>(data.quantum);
    data.completed = q == 0 ? 0 : streamFrame / q;
    data.lastSeconds = static_cast<double>(data.completed) * data.quantum / data.sampleRate;
    for (std::size_t i = 0; i < data.stepSignalStates.size(); ++i) {
        SignalHistory::anchorReader(data.stepSignalStates[i], streamFrame);
        SignalHistory::anchorReader(data.committedFrameSignalStates[i], streamFrame);
        SignalHistory::anchorReader(data.pendingFrameSignalStates[i], streamFrame);
    }
}
void ControlExecutor::reposition(double seconds) noexcept {
    auto& data = *storage_;
    if (!std::isfinite(seconds) || seconds < 0.0) { seconds = 0.0; }
    const auto completed = quantumStepForSeconds(seconds, data.sampleRate, data.quantum);
    // AC2_4/SC2_4: reset stateful block completion, accumulated state, cached
    // output, and registers coherently with the repositioned quantum clock so
    // stateful ops (e.g. integrator/oscillator) step cleanly instead of freezing
    // at stale future values.
    for (auto& binding : data.bindings) {
        auto& impl = *binding.block->m_impl;
        impl.state = State{};
        impl.completed = completed;
        impl.snapshot.store(StateSnapshot{});
        binding.handoverApplied = true;
    }
    data.pendingHandovers = false;
    for (auto& value : data.registers) { value.lanes.fill(0.0); }
    data.completed = completed;
    data.lastSeconds = seconds;
    const double rawFrame = seconds * data.sampleRate;
    const auto frame = (std::isfinite(rawFrame) && rawFrame > 0.0)
        ? static_cast<std::uint64_t>(std::floor(rawFrame + 1e-6))
        : 0;
    for (std::size_t i = 0; i < data.stepSignalStates.size(); ++i) {
        SignalHistory::anchorReader(data.stepSignalStates[i], frame);
        SignalHistory::anchorReader(data.committedFrameSignalStates[i], frame);
        SignalHistory::anchorReader(data.pendingFrameSignalStates[i], frame);
    }
}
void ControlExecutor::commitSignalReads() noexcept {
    auto& data = *storage_;
    for (std::size_t i = 0; i < data.committedFrameSignalStates.size(); ++i) {
        data.committedFrameSignalStates[i] = data.pendingFrameSignalStates[i];
    }
}
bool ControlExecutor::setConstant(unsigned reg, std::span<const double> lanes) noexcept {
    auto& data = *storage_;
    if (reg >= data.constantInstrByReg.size()) { return false; }
    const int instrIdx = data.constantInstrByReg[reg];
    if (instrIdx < 0) { return false; }
    auto& instr = data.instructions[static_cast<std::size_t>(instrIdx)];
    if (lanes.size() != instr.width) { return false; }
    for (unsigned i = 0; i < instr.width; ++i) {
        if (!std::isfinite(lanes[i])) { return false; }
    }
    for (unsigned i = 0; i < instr.width; ++i) {
        instr.literal.lanes[i] = lanes[i];
    }
    return true;
}
std::size_t ControlExecutor::linkedStates() const noexcept { return storage_->linked; }
std::size_t ControlExecutor::handedOverStates() const noexcept { return storage_->handedOver; }
void ControlExecutor::reset() noexcept {
    auto& data = *storage_;
    for (auto& binding : data.bindings) {
        auto& impl = *binding.block->m_impl;
        impl.state = State{};
        impl.completed = 0;
        impl.snapshot.store(StateSnapshot{});
        binding.handoverApplied = true;
    }
    data.pendingHandovers = false;
    for (auto& value : data.registers) { value.lanes.fill(0); }
    for (std::size_t i = 0; i < data.stepSignalStates.size(); ++i) {
        data.stepSignalStates[i] = SignalReadState{};
        data.committedFrameSignalStates[i] = SignalReadState{};
        data.pendingFrameSignalStates[i] = SignalReadState{};
    }
    data.completed = 0; data.lastSeconds = 0;
}

ControlTickResult ControlExecutor::tick(const TickContext& context) noexcept {
    return tick(context, nullptr, true, true);
}

ControlTickResult ControlExecutor::tick(const TickContext& context,
                                        const SignalHistoryBank* signals,
                                        bool recordSignalStats,
                                        bool autoCommitSignals) noexcept {
    auto& data = *storage_;
    const double steps = context.seconds * data.sampleRate / data.quantum;
    if (!std::isfinite(steps) || steps < 0 || steps >= 0x1p53 || context.seconds < data.lastSeconds ||
        !std::isfinite(context.beats) || !std::isfinite(context.beatsPerSecond) ||
        !std::isfinite(context.dt) || context.dt < 0 || context.width == 0 || context.height == 0) { return {}; }
    const auto target = quantumStepForSeconds(context.seconds, data.sampleRate, data.quantum);
    std::uint64_t lateReads = 0;
    std::uint64_t staleReads = 0;
    if (!data.hasState) {
        const auto operations = data.evaluate(context, false, 0, signals, recordSignalStats, lateReads, staleReads);
        if (recordSignalStats && autoCommitSignals) { commitSignalReads(); }
        data.completed = target; data.lastSeconds = context.seconds;
        return {true, 0, 0, operations, lateReads, staleReads};
    }
    const auto missing = target - data.completed;
    const auto limit = static_cast<std::uint64_t>(0.25 * data.sampleRate / data.quantum);
    const auto count = data.domain == ControlDomain::render ? std::min(missing, limit) : missing;
    // Audio ticks represent at most one quantum. Reject a gap instead of doing
    // unbounded catch-up work on the audio thread. Offline drivers tick each one.
    if (data.domain == ControlDomain::audio && count > 1) { return {}; }

    std::uint64_t operations = 0;
    bool stepped = false;
    if (data.pendingHandovers) {
        std::uint64_t minCompleted = data.completed;
        for (auto& binding : data.bindings) {
            if (!binding.handoverFrom || binding.handoverApplied) { continue; }
            StateSnapshot snap;
            if (binding.handoverFrom->m_impl->snapshot.tryLoad(snap, kHandoverAttempts) && snap.valid) {
                auto& dst = *binding.block->m_impl;
                dst.state.value = snap.value;
                dst.state.phase = snap.phase;
                dst.state.index = snap.index;
                dst.state.lastOutput = snap.lastOutput;
                dst.state.high = snap.high;
                dst.state.hasOutput = snap.hasOutput;
                dst.completed = snap.completed;
                dst.publishSnapshot();
                if (snap.completed < minCompleted) { minCompleted = snap.completed; }
            }
            binding.handoverApplied = true;
        }
        data.pendingHandovers = false;
        // When a render-domain stateful op moves to the audio domain while the
        // audio producer is ahead by the ring lead, catch the handed-over block
        // up to data.completed (bounded so the audio thread never stalls).
        if (minCompleted < data.completed) {
            const std::uint64_t cap = data.domain == ControlDomain::audio ? kMaxAudioHandoverCatchup : limit;
            const std::uint64_t catchupStart =
                (data.completed - minCompleted > cap) ? (data.completed - cap) : minCompleted;
            for (auto& binding : data.bindings) {
                if (binding.block->m_impl->completed < catchupStart) {
                    binding.block->m_impl->completed = catchupStart;
                }
            }
            TickContext step = context;
            step.dt = data.quantum / data.sampleRate;
            for (std::uint64_t s = catchupStart + 1; s <= data.completed; ++s) {
                step.seconds = static_cast<double>(s) * data.quantum / data.sampleRate;
                step.beats = context.beats - (context.seconds - step.seconds) * context.beatsPerSecond;
                step.frame = s;
                operations += data.evaluate(step, true, s, signals, false, lateReads, staleReads);
                stepped = true;
            }
        }
    }

    data.completed += missing - count;
    TickContext step = context;
    step.dt = data.quantum / data.sampleRate;
    for (std::uint64_t i = 0; i < count; ++i) {
        ++data.completed;
        step.seconds = static_cast<double>(data.completed) * data.quantum / data.sampleRate;
        step.beats = context.beats - (context.seconds - step.seconds) * context.beatsPerSecond;
        step.frame = data.completed;
        operations += data.evaluate(step, true, data.completed, signals, false, lateReads, staleReads);
        stepped = true;
    }
    if (stepped) { data.publishSnapshots(); }
    operations += data.evaluate(context, false, 0, signals, recordSignalStats, lateReads, staleReads);
    if (recordSignalStats && autoCommitSignals) { commitSignalReads(); }
    data.lastSeconds = context.seconds;
    return {true, count, missing - count, operations, lateReads, staleReads};
}

ControlExecutor::Prepared ControlExecutor::prepare(const Plan& plan, ControlDomain domain, ControlPrepareOptions options) {
    std::string current = "$control";
    const auto failure = [&](std::string reason, std::string detail) -> Prepared {
        return {nullptr, Diagnostic{current, std::move(reason), std::move(detail)}};
    };
    try {
        auto data = std::make_unique<Storage>();
        data->domain = domain;
        data->sampleRate = plan.at("session").at("sampleRate").get<double>();
        data->quantum = plan.at("session").at("quantum").get<double>();
        if ((data->sampleRate != 44100 && data->sampleRate != 48000) || data->quantum != 128) { return failure("session", "Unsupported sample rate or quantum"); }
        const auto& control = plan.at("control");
        const auto count = control.at("registers").get<unsigned>();
        if (count > 100000) { return failure("register", "Too many registers"); }
        data->registers.resize(count);
        data->constantInstrByReg.assign(count, -1);
        const bool hasAnalysis = plan.contains("analysis");
        bool hasSignalRead = false;
        if (domain == ControlDomain::render && control.contains("ops") && control["ops"].is_array()) {
            for (const auto& op : control["ops"]) {
                if (op.is_object() && op.value("op", std::string()) == "signal.read") {
                    hasSignalRead = true;
                    break;
                }
            }
        }
        detail::ValidatedAnalysisInfo analysisInfo;
        if (domain == ControlDomain::render && (hasAnalysis || hasSignalRead)) {
            if (const auto analysisError = detail::validatePlanAnalysis(plan, nullptr, &analysisInfo)) {
                return {nullptr, analysisError};
            }
        }
        std::vector<const Plan*> operations;
        std::vector<Instruction> unsorted;
        std::vector<std::optional<std::size_t>> producers(count);
        for (const auto* list : {"ops", "stateful"}) {
            for (const auto& operation : control.at(list)) {
                if (operation.at("domain") != (domain == ControlDomain::render ? "render" : "audio")) { continue; }
                current = operation.at("node").get<std::string>();
                const auto name = operation.at("op").get<std::string>();
                const auto found = std::find_if(std::begin(definitions), std::end(definitions), [&](const auto& d) { return d.name == name; });
                if (found == std::end(definitions)) { return failure("unknown_control", name); }
                if (found->stateful != (std::string_view(list) == "stateful")) { return failure("control_class", name); }
                if (found->stateful && operation.at("stateVersion") != 1) { return failure("state_version", "Expected version 1"); }
                if (operation.at("in").size() != found->inputs) { return failure("control_arity", name); }
                Instruction instruction;
                instruction.op = found->op; instruction.stateful = found->stateful;
                data->hasState = data->hasState || instruction.stateful;
                instruction.output = operation.at("out").get<unsigned>();
                if (instruction.output >= count || producers[instruction.output]) { return failure("register", "Invalid or multiply-written register"); }
                instruction.inputOffset = static_cast<std::uint32_t>(data->inputTable.size());
                instruction.inputCount = found->inputs;
                for (unsigned i = 0; i < found->inputs; ++i) {
                    const auto inReg = operation.at("in")[i].get<unsigned>();
                    if (inReg >= count) { return failure("register", "Input out of bounds"); }
                    data->inputTable.push_back(inReg);
                }
                const auto& values = operation.at("values");
                const auto size = values.size();
                if (found->op == Op::signalRead) {
                    if (domain != ControlDomain::render) { return failure("signal_domain", "signal.read is only valid in the render domain"); }
                    if (size != 1 && size != 2) { return failure("control_values", name); }
                    std::uint32_t sigId = 0;
                    if (!detail::readBoundedUint(values[0], 0, detail::kMaxAnalysisId, sigId)) {
                        return failure("control_values", "Invalid signal id");
                    }
                    std::uint32_t signalWidth = 1;
                    if (size == 2 && !detail::readBoundedUint(values[1], 1, 4, signalWidth)) {
                        return failure("control_values", "Invalid signal width");
                    }
                    if (hasAnalysis || hasSignalRead) {
                        const auto it = analysisInfo.signalWidths.find(sigId);
                        if (it == analysisInfo.signalWidths.end()) {
                            return failure("missing_signal", "signal.read references an undeclared analysis signal");
                        }
                        if (signalWidth != it->second) {
                            return failure("signal_width", "signal.read width does not match analysis producer width");
                        }
                    }
                    instruction.signalId = sigId;
                    instruction.literal.width = signalWidth;
                } else if (found->op == Op::lane) {
                    if (size != 1) { return failure("control_values", name); }
                    std::uint32_t laneIndex = 0;
                    if (!detail::readBoundedUint(values[0], 0, 3, laneIndex)) {
                        return failure("control_values", "Lane index must be an integer in [0, 3]");
                    }
                    instruction.literal.lanes[0] = static_cast<double>(laneIndex);
                    instruction.literal.width = 1;
                } else {
                    if ((found->op == Op::constant && (size < 1 || size > 4)) ||
                        (found->op == Op::sine && size != 2) || (found->op == Op::noise && size != 1) ||
                        (found->op != Op::constant && found->op != Op::sine && found->op != Op::noise && size != 0)) {
                        return failure("control_values", name);
                    }
                    for (std::size_t i = 0; i < size; ++i) {
                        instruction.literal.lanes[i] = values[i].get<double>();
                        if (!std::isfinite(instruction.literal.lanes[i])) { return failure("control_values", "Non-finite literal"); }
                    }
                    if (found->op == Op::noise && instruction.literal.lanes[0] < 0) { return failure("control_values", "Noise rate must be nonnegative"); }
                    instruction.literal.width = static_cast<unsigned>(size);
                }
                instruction.seed = nodeSeed(plan.at("session").at("seed").get<std::uint32_t>(), current);
                producers[instruction.output] = unsorted.size();
                operations.push_back(&operation); unsorted.push_back(instruction);
            }
        }
        std::vector<std::vector<std::size_t>> edges(unsorted.size());
        std::vector<unsigned> incoming(unsorted.size());
        for (std::size_t i = 0; i < unsorted.size(); ++i) {
            current = operations[i]->at("node").get<std::string>();
            for (const auto& input : operations[i]->at("in")) {
                const auto producer = producers[input.get<unsigned>()];
                if (!producer) { return failure("register", "Input has no producer in this domain"); }
                edges[*producer].push_back(i); ++incoming[i];
            }
        }
        // RT-D15: only state and its transitive inputs need quantum evaluation.
        // Independent analytic outputs run once at the consumer's tick.
        std::queue<std::size_t> stateInputs;
        for (std::size_t i = 0; i < unsorted.size(); ++i) {
            if (unsorted[i].stateful) { unsorted[i].stepRequired = true; stateInputs.push(i); }
        }
        while (!stateInputs.empty()) {
            const auto index = stateInputs.front(); stateInputs.pop();
            for (const auto& input : operations[index]->at("in")) {
                const auto producer = *producers[input.get<unsigned>()];
                if (!unsorted[producer].stepRequired) {
                    unsorted[producer].stepRequired = true; stateInputs.push(producer);
                }
            }
        }
        std::queue<std::size_t> ready;
        for (std::size_t i = 0; i < incoming.size(); ++i) { if (incoming[i] == 0) { ready.push(i); } }
        std::vector<const Plan*> sortedOps;
        sortedOps.reserve(unsorted.size());
        while (!ready.empty()) {
            const auto i = ready.front(); ready.pop();
            current = operations[i]->at("node").get<std::string>();
            auto instruction = unsorted[i];
            const bool packed = instruction.op == Op::vec2 || instruction.op == Op::vec3 || instruction.op == Op::vec4;
            unsigned width = 1;
            for (const auto& input : operations[i]->at("in")) {
                const auto inputWidth = data->registers[input.get<unsigned>()].width;
                if ((packed || instruction.op == Op::counter || instruction.op == Op::oscillator ||
                     instruction.op == Op::hold || instruction.op == Op::seqStep) && inputWidth != 1) {
                    return failure("control_width", "This operation requires scalar inputs");
                }
                if (inputWidth != 1 && width != 1 && inputWidth != width) { return failure("control_width", "Incompatible vector widths"); }
                width = std::max(width, inputWidth);
            }
            if (packed) { width = static_cast<unsigned>(operations[i]->at("in").size()); }
            if (instruction.op == Op::seqStep) { width = 4; }
            if (instruction.op == Op::lane) {
                const auto laneIdx = static_cast<unsigned>(instruction.literal.lanes[0]);
                const auto srcWidth = data->registers[data->inputTable[instruction.inputOffset]].width;
                if (laneIdx >= srcWidth) {
                    return failure("control_width", "Lane index exceeds input register width");
                }
                width = 1;
            }
            if (instruction.op == Op::constant || instruction.op == Op::signalRead) { width = instruction.literal.width; }
            if (instruction.op == Op::signalRead) {
                instruction.signalStateIndex = static_cast<int>(data->stepSignalStates.size());
                SignalReadState initial{};
                initial.width = width;
                data->stepSignalStates.push_back(initial);
                data->committedFrameSignalStates.push_back(initial);
                data->pendingFrameSignalStates.push_back(initial);
            }
            instruction.width = width;
            data->registers[instruction.output].width = width;
            if (instruction.op == Op::constant) {
                data->constantInstrByReg[instruction.output] = static_cast<int>(data->instructions.size());
            }
            data->instructions.push_back(instruction);
            sortedOps.push_back(operations[i]);
            for (auto target : edges[i]) { if (--incoming[target] == 0) { ready.push(target); } }
        }
        if (data->instructions.size() != unsorted.size()) { return failure("cycle", "Control dependency cycle"); }

        // Acquire stateful control blocks only after all validation succeeds so
        // a rejected plan never mutates ControlStateStore (section 11.3, RT-F47).
        const auto rate = static_cast<unsigned>(data->sampleRate);
        const auto quantum = static_cast<unsigned>(data->quantum);
        for (std::size_t i = 0; i < data->instructions.size(); ++i) {
            auto& instruction = data->instructions[i];
            if (!instruction.stateful) { continue; }
            const auto& opJson = *sortedOps[i];
            Storage::StatefulBinding binding;
            if (options.states) {
                const auto key = Plan::array({
                    opJson.at("node").get<std::string>(),
                    opJson.at("op").get<std::string>(),
                    opJson.at("stateVersion").get<unsigned>(),
                    rate,
                    quantum,
                }).dump();
                auto acquired = options.states->acquire(key, domain);
                binding.block = std::move(acquired.block);
                binding.handoverFrom = std::move(acquired.handoverFrom);
                if (!acquired.created) { ++data->linked; }
                if (acquired.handedOver) {
                    ++data->handedOver;
                    data->pendingHandovers = true;
                }
            } else {
                binding.block = std::make_shared<ControlStateBlock>(domain);
            }
            instruction.stateIndex = static_cast<int>(data->bindings.size());
            data->bindings.push_back(std::move(binding));
        }
        return {std::make_unique<ControlExecutor>(std::move(data)), std::nullopt};
    } catch (const Plan::exception& error) { return failure("structure", error.what()); }
}
}
