#include "core.h"
#include "audio/PcmRing.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif
#include "playback/AudioClockFeed.h"
#include "miniaudio.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <locale>
#include <memory>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <windows.h>
#include <avrt.h>
#elif defined(__APPLE__)
#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <malloc/malloc.h>
#include <os/object.h>
#include <os/workgroup.h>
#include <pthread.h>
#endif

#if defined(__APPLE__) && !defined(NT_SANITIZED)
// Darwin malloc_logger hook for complete C allocation auditing on the audio render thread.
extern "C" {
using NtMallocLoggerFn = void (*)(uint32_t type, uintptr_t arg1, uintptr_t arg2, uintptr_t arg3,
                                  uintptr_t result, uint32_t numHotFramesToSkip);
extern NtMallocLoggerFn malloc_logger;
}
#endif

namespace {
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
using namespace nt::spike;

#if defined(__APPLE__) && !defined(NT_SANITIZED)
// Never use C++ thread_local inside malloc_logger: first TLS access on a new
// thread allocates via malloc and recurses. Compare pthread_self() atomically.
std::atomic<pthread_t> g_auditedThread{nullptr};
std::atomic<std::uint64_t> g_mallocCount{0};

void ntMallocLogger(uint32_t type, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uint32_t) {
    // MALLOC_LOG_TYPE_ALLOCATE = 2 (malloc, calloc, realloc, valloc, posix_memalign).
    constexpr uint32_t kAllocateFlag = 2u;
    if ((type & kAllocateFlag) != 0 &&
        g_auditedThread.load(std::memory_order_relaxed) == pthread_self()) {
        g_mallocCount.fetch_add(1, std::memory_order_relaxed);
    }
}

__attribute__((noinline)) std::unique_ptr<void, decltype(&std::free)> ntControlMalloc(std::size_t bytes) {
    return {std::malloc(bytes), &std::free}; // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): positive control for Darwin malloc_logger
}

__attribute__((noinline)) void ntControlUse(void* ptr) {
    asm volatile("" : : "r"(ptr) : "memory");
}

bool verifyMallocLoggerPositiveControl() {
    auto* previous = malloc_logger;
    g_mallocCount.store(0, std::memory_order_relaxed);
    malloc_logger = ntMallocLogger;
    g_auditedThread.store(pthread_self(), std::memory_order_release);
    auto ptr = ntControlMalloc(64);
    ntControlUse(ptr.get());
    g_auditedThread.store(nullptr, std::memory_order_release);
    const bool detected = g_mallocCount.load(std::memory_order_relaxed) > 0;
    ptr.reset();
    malloc_logger = previous;
    return detected;
}

// Main thread installs before audio thread starts and restores after join.
class ScopedMallocAuditHook {
public:
    ScopedMallocAuditHook() : previous_(malloc_logger) { malloc_logger = ntMallocLogger; }
    ~ScopedMallocAuditHook() {
        g_auditedThread.store(nullptr, std::memory_order_release);
        malloc_logger = previous_;
    }
    ScopedMallocAuditHook(const ScopedMallocAuditHook&) = delete;
    ScopedMallocAuditHook& operator=(const ScopedMallocAuditHook&) = delete;
private:
    NtMallocLoggerFn previous_;
};
#endif

// Main thread only.
struct Options {
    double seconds = 2;
    unsigned rate = 44100;
    std::string profile = "idle"; // idle | busy | stall | gpu | swap
    bool nullDevice = true;
    std::string deviceName;
    std::string wave;
    bool enableRamp = true;
    unsigned busyThreads = 0;
};

template <typename T>
T number(const std::string& value) {
    T parsed{};
    std::istringstream input(value);
    input.imbue(std::locale::classic());
    input >> std::noskipws >> parsed;
    if (!input || input.peek() != std::char_traits<char>::eof()) {
        throw std::runtime_error("Invalid numeric option");
    }
    return parsed;
}

Options options(int argc, char** argv) {
    Options result;
    for (int index = 1; index < argc; ++index) {
        const std::string key = argv[index];
        if (key == "--no-ramp") {
            result.enableRamp = false;
            continue;
        }
        if (index + 1 == argc) { throw std::runtime_error("Each option requires a value"); }
        const std::string value = argv[++index];
        if (key == "--seconds") { result.seconds = number<double>(value); }
        else if (key == "--rate") { result.rate = number<unsigned>(value); }
        else if (key == "--profile") { result.profile = value; }
        else if (key == "--wav") { result.wave = value; }
        else if (key == "--device-name") { result.deviceName = value; result.nullDevice = false; }
        else if (key == "--busy-threads") { result.busyThreads = number<unsigned>(value); }
        else if (key == "--device" && (value == "null" || value == "default")) {
            result.nullDevice = value == "null";
        } else { throw std::runtime_error("Unknown option or device"); }
    }
    if (!std::isfinite(result.seconds) || result.seconds < 0.25 || result.seconds > 605 ||
        (result.rate != 44100 && result.rate != 48000) ||
        (result.profile != "idle" && result.profile != "busy" && result.profile != "stall" &&
         result.profile != "gpu" && result.profile != "swap")) {
        throw std::runtime_error("Use 0.25..605 seconds, 44100/48000 Hz and idle/busy/stall/gpu/swap profile");
    }
    return result;
}

// Value snapshot handed from device callback to host through a seqlock.
struct ClockPair { std::uint64_t frame = 0; std::int64_t hostNs = 0; };

// Shared by the main owner and joined workers. The PCM ring and mailbox are
// SPSC. Params/applied/clock use bounded seqlock snapshots. Remaining fields
// have one named writer and are read by main only after the device/threads stop.
struct Session {
    explicit Session(const Options& opt)
        : ring(65536, 0), kernel(opt.rate),
          durations(static_cast<std::size_t>((opt.seconds + 10) * opt.rate / quantum) + 64),
          callbackDurations(static_cast<std::size_t>((opt.seconds + 10) * opt.rate / 64) + 64),
          recording(opt.wave.empty() ? 0 : static_cast<std::size_t>((opt.seconds + 3) * opt.rate) * 2),
          rate(opt.rate),
          enableRamp(opt.enableRamp) {}
    nt::audio::PcmRing ring;
    AudioKernel kernel; // Audio render thread.
    PlanMailbox plans;
    nt::playback::SeqLock<Param> params; // Prepare writes, audio reads.
    nt::playback::SeqLock<Applied> applied; // Audio writes, host reads.
    nt::playback::SeqLock<ClockPair> clock; // Device callback writes, host reads.
    std::vector<double> durations; // Preallocated. Audio writes.
    std::vector<double> callbackDurations; // Preallocated. Device callback writes.
    std::vector<float> recording; // Preallocated when --wav is set. Device callback writes.
    std::size_t durationCount = 0, callbackCount = 0, recordedFrames = 0;
    std::uint64_t callbackFrames = 0, underruns = 0, missingFrames = 0, nonFiniteCallbackSamples = 0;
    std::int64_t minimumFill = 65536;
    std::uint64_t swaps = 0, snapshotMisses = 0;
    std::uint64_t cppAllocations = 0, cAllocations = 0;
    std::atomic<bool> failed{false};
    std::atomic<unsigned> stalls{0};
    std::int64_t lead = 1024; // Main sets before starting threads.
    unsigned rate = 44100;
    bool enableRamp = true;
    bool priorityGranted = false; // Audio writes once.
    int timeConstraintStatus = 0; // Audio writes once (kern_return_t on macOS).
    bool workgroupObtained = false; // Main sets before audio thread starts.
    int workgroupStatus = 0; // OSStatus on macOS.
    bool workgroupJoined = false; // Audio writes once.
    int workgroupJoinStatus = 0; // errno / 0 on macOS.
#ifdef __APPLE__
    os_workgroup_t workgroup = nullptr; // Main acquires and releases after join.
#endif
    // Held only by the deliberate stall worker (never touched by audio threads).
    std::mutex stallMutex;
};

// Device callback only. The main shared owner outlives ma_device_uninit,
// which waits for callbacks before the borrowed user-data pointer expires.
void callback(ma_device* device, void* destination, const void*, ma_uint32 frames) {
    const auto cbStart = Clock::now();
    auto& session = *static_cast<Session*>(device->pUserData);
    auto output = std::span<float>(static_cast<float*>(destination), static_cast<std::size_t>(frames) * 2);
    const auto begin = session.ring.readFloor();
    const auto available = session.ring.readableEnd() - begin;
    const auto count = std::min<std::int64_t>(frames, available);
    session.minimumFill = std::min(session.minimumFill, available);
    std::fill(output.begin(), output.end(), 0.0f);
    for (std::int64_t frame = 0; frame < count; ++frame) {
        float l = 0.0f;
        float r = 0.0f;
        session.ring.get(begin + frame, l, r);
        if (!std::isfinite(l) || !std::isfinite(r)) {
            ++session.nonFiniteCallbackSamples;
            l = 0.0f;
            r = 0.0f;
        }
        output[static_cast<std::size_t>(frame) * 2] = l;
        output[static_cast<std::size_t>(frame) * 2 + 1] = r;
    }
    session.ring.release(begin + count);
    if (count != frames) {
        ++session.underruns;
        session.missingFrames += frames - static_cast<std::uint64_t>(count);
    }
    if (!session.recording.empty()) {
        const auto room = session.recording.size() / 2 - session.recordedFrames;
        const auto copied = std::min<std::size_t>(frames, room);
        std::copy_n(output.begin(), copied * 2, session.recording.begin() + session.recordedFrames * 2);
        session.recordedFrames += copied;
    }
    const auto now = std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now().time_since_epoch()).count();
    session.clock.store(ClockPair{session.callbackFrames, now});
    session.callbackFrames += frames;
    if (session.callbackCount < session.callbackDurations.size()) {
        session.callbackDurations[session.callbackCount++] =
            std::chrono::duration<double, std::micro>(Clock::now() - cbStart).count();
    }
}

// Main thread only. miniaudio owns backend resources until this RAII destructor.
class Context {
public:
    explicit Context(bool nullDevice) {
        const ma_backend backend = ma_backend_null;
        if (ma_context_init(nullDevice ? &backend : nullptr, nullDevice ? 1 : 0, nullptr, &value) != MA_SUCCESS) {
            throw std::runtime_error("Cannot initialize miniaudio context");
        }
    }
    ~Context() { ma_context_uninit(&value); }
    Context(const Context&) = delete;
    Context& operator=(const Context&) = delete;
    ma_context value{};
};

// Main thread owns device lifetime. miniaudio alone invokes the callback.
class Device {
public:
    Device(Session& session, const Options& opt) : context_(opt.nullDevice) {
        auto config = ma_device_config_init(ma_device_type_playback);
        config.playback.format = ma_format_f32;
        config.playback.channels = 2;
        config.sampleRate = opt.rate;
        config.periodSizeInFrames = 256;
        config.dataCallback = callback;
        config.pUserData = &session;

        ma_device_id selectedId{};
        bool hasSelectedId = false;
        if (!opt.nullDevice && !opt.deviceName.empty()) {
            ma_device_info* playbackInfos = nullptr;
            ma_uint32 playbackCount = 0;
            if (ma_context_get_devices(&context_.value, &playbackInfos, &playbackCount, nullptr, nullptr) != MA_SUCCESS) {
                throw std::runtime_error("Cannot enumerate audio devices");
            }
            for (ma_uint32 i = 0; i < playbackCount; ++i) {
                const std::string name = playbackInfos[i].name;
                if (name.find(opt.deviceName) != std::string::npos) {
                    selectedId = playbackInfos[i].id;
                    hasSelectedId = true;
                    deviceName_ = name;
                    break;
                }
            }
            if (!hasSelectedId) {
                throw std::runtime_error("Cannot find playback device matching: " + opt.deviceName);
            }
            config.playback.pDeviceID = &selectedId;
        }
        if (ma_device_init(&context_.value, &config, &value_) != MA_SUCCESS) {
            throw std::runtime_error("Cannot open playback device");
        }
        if (deviceName_.empty()) {
            deviceName_ = value_.playback.name;
        }
#ifdef __APPLE__
        if (!opt.nullDevice && context_.value.backend == ma_backend_coreaudio) {
            AudioObjectID devId = static_cast<AudioObjectID>(value_.coreaudio.deviceObjectIDPlayback);
            if (devId == kAudioObjectUnknown) {
                AudioObjectPropertyAddress defAddr{
                    kAudioHardwarePropertyDefaultOutputDevice,
                    kAudioObjectPropertyScopeGlobal,
                    kAudioObjectPropertyElementMain};
                UInt32 defSize = sizeof(devId);
                AudioObjectGetPropertyData(kAudioObjectSystemObject, &defAddr, 0, nullptr, &defSize, &devId);
            }
            if (devId != kAudioObjectUnknown) {
                AudioObjectPropertyAddress wgAddr{
                    kAudioDevicePropertyIOThreadOSWorkgroup,
                    kAudioObjectPropertyScopeGlobal,
                    kAudioObjectPropertyElementMain};
                os_workgroup_t wg = nullptr;
                UInt32 wgSize = sizeof(os_workgroup_t);
                const OSStatus st = AudioObjectGetPropertyData(
                    devId, &wgAddr, 0, nullptr, &wgSize, static_cast<void*>(&wg));
                session.workgroupStatus = static_cast<int>(st);
                if (st == noErr && wg != nullptr) {
                    session.workgroup = wg;
                    session.workgroupObtained = true;
                }
            }
        }
#endif
    }
    ~Device() { ma_device_uninit(&value_); }
    Device(const Device&) = delete;
    Device& operator=(const Device&) = delete;
    void start() {
        if (ma_device_start(&value_) != MA_SUCCESS) { throw std::runtime_error("Cannot start playback"); }
    }
    void stop() { ma_device_stop(&value_); }
    unsigned period() const { return value_.playback.internalPeriodSizeInFrames; }
    unsigned hardwareRate() const { return value_.playback.internalSampleRate; }
    const char* backendName() const { return ma_get_backend_name(context_.value.backend); }
    const std::string& deviceName() const { return deviceName_; }
private:
    Context context_;
    ma_device value_{};
    std::string deviceName_;
};

#ifdef _WIN32
struct RevertPriority {
    void operator()(void* task) const { AvRevertMmThreadCharacteristics(task); }
};
struct CloseTimer {
    void operator()(void* timer) const { CloseHandle(timer); }
};
#elif defined(__APPLE__)
// Audio render thread only. Joins the CoreAudio device workgroup for the thread's lifetime.
class ScopedMacOsRealtime {
public:
    ScopedMacOsRealtime(Session& session, unsigned sampleRate) : workgroup_(session.workgroup) {
        mach_timebase_info_data_t tb{};
        if (mach_timebase_info(&tb) == KERN_SUCCESS && tb.numer != 0) {
            const double ticksPerNs = static_cast<double>(tb.denom) / static_cast<double>(tb.numer);
            const double periodNs = 1e9 * static_cast<double>(quantum) / static_cast<double>(sampleRate);
            thread_time_constraint_policy_data_t policy{};
            policy.period = static_cast<uint32_t>(periodNs * ticksPerNs);
            policy.computation = static_cast<uint32_t>(periodNs * 0.5 * ticksPerNs);
            policy.constraint = static_cast<uint32_t>(periodNs * ticksPerNs);
            policy.preemptible = 1;
            const kern_return_t kr = thread_policy_set(
                pthread_mach_thread_np(pthread_self()),
                THREAD_TIME_CONSTRAINT_POLICY,
                reinterpret_cast<thread_policy_t>(&policy),
                THREAD_TIME_CONSTRAINT_POLICY_COUNT);
            session.timeConstraintStatus = static_cast<int>(kr);
            session.priorityGranted = (kr == KERN_SUCCESS);
        }
        if (workgroup_ != nullptr) {
            const int rc = os_workgroup_join(workgroup_, &token_);
            session.workgroupJoinStatus = rc;
            joined_ = (rc == 0);
            session.workgroupJoined = joined_;
        }
    }
    ~ScopedMacOsRealtime() {
        if (joined_ && workgroup_ != nullptr) {
            os_workgroup_leave(workgroup_, &token_);
        }
    }
    ScopedMacOsRealtime(const ScopedMacOsRealtime&) = delete;
    ScopedMacOsRealtime& operator=(const ScopedMacOsRealtime&) = delete;
private:
    os_workgroup_t workgroup_ = nullptr;
    os_workgroup_join_token_s token_{};
    bool joined_ = false;
};
#endif

// Audio thread only. Initialize once before allocation counting starts.
class ProducerWait {
public:
    bool ready() const {
#ifdef _WIN32
        return timer_ != nullptr;
#else
        return true;
#endif
    }
    bool pause() {
#ifdef _WIN32
        LARGE_INTEGER due;
        due.QuadPart = -1000;
        return SetWaitableTimerEx(timer_.get(), &due, 0, nullptr, nullptr, nullptr, 0) &&
            WaitForSingleObject(timer_.get(), INFINITE) == WAIT_OBJECT_0;
#else
        std::this_thread::sleep_for(100us);
        return true;
#endif
    }
private:
#ifdef _WIN32
    std::unique_ptr<void, CloseTimer> timer_{CreateWaitableTimerExW(
        nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS)};
#endif
};

void render(std::stop_token stop, const std::weak_ptr<Session>& weak) {
    const auto session = weak.lock();
    if (!session) { return; }
#ifdef _WIN32
    DWORD index = 0;
    std::unique_ptr<void, RevertPriority> priority(AvSetMmThreadCharacteristicsW(L"Pro Audio", &index));
    session->priorityGranted = priority != nullptr;
#elif defined(__APPLE__)
    ScopedMacOsRealtime realtimeGuard(*session, session->rate);
#endif
    ProducerWait wait;
    if (!wait.ready()) { session->failed.store(true); return; }
    Block output{};
    Param param;
#ifndef NT_SANITIZED
    nt::testing::allocations = 0;
    nt::testing::countAllocations = true;
#ifdef __APPLE__
    g_mallocCount.store(0, std::memory_order_relaxed);
    g_auditedThread.store(pthread_self(), std::memory_order_release);
#endif
#endif
    while (!stop.stop_requested()) {
        if (session->ring.writeEnd() - session->ring.readFloor() >= session->lead) {
            if (!wait.pause()) { session->failed.store(true); break; }
            continue;
        }
        const auto started = Clock::now();
        if (session->plans.take()) { ++session->swaps; }
        if (!session->params.tryLoad(param, 64)) { ++session->snapshotMisses; }
        const auto& plan = session->plans.current();
        const auto frame = session->kernel.framesStepped();
        session->applied.store(Applied{param.revision, plan.revision, frame, 1, param.gain});
        session->kernel.render(plan, param, output);
        if (session->durationCount == session->durations.size() ||
            session->ring.write(output.data(), quantum) != quantum) {
            session->failed.store(true);
            break;
        }
        const double micros = std::chrono::duration<double, std::micro>(Clock::now() - started).count();
        session->durations[session->durationCount++] = micros;
    }
#ifndef NT_SANITIZED
#ifdef __APPLE__
    g_auditedThread.store(nullptr, std::memory_order_release);
    session->cAllocations = g_mallocCount.load(std::memory_order_relaxed);
#endif
    nt::testing::countAllocations = false;
    session->cppAllocations = nt::testing::allocations;
#endif
}

void prepare(std::stop_token stop, const std::weak_ptr<Session>& weak, bool swap) {
    const auto session = weak.lock();
    if (!session) { return; }
    auto next = Clock::now() + 1s;
    std::uint64_t revision = 0;
    while (!stop.stop_requested()) {
        if (Clock::now() >= next) {
            ++revision;
            session->params.store(Param{revision, revision % 2 ? 0.08f : 0.12f});
            if (swap && !session->plans.publish(Plan{revision, revision, revision % 2 ? 0.6f : 1.0f, session->enableRamp})) {
                session->failed.store(true);
            }
            next += 1s;
        }
        std::this_thread::sleep_for(1ms);
    }
}

void writeWave(const std::string& path, const Session& session, unsigned rate) {
    if (path.empty()) { return; }
    std::ofstream stream(path, std::ios::binary);
    const auto word = [&stream](std::uint32_t value, unsigned bytes) {
        for (unsigned byte = 0; byte < bytes; ++byte) { stream.put(static_cast<char>(value >> (byte * 8))); }
    };
    const auto length = static_cast<std::uint32_t>(session.recordedFrames * 4);
    stream.write("RIFF", 4); word(36 + length, 4); stream.write("WAVEfmt ", 8);
    word(16, 4); word(1, 2); word(2, 2); word(rate, 4); word(rate * 4, 4);
    word(4, 2); word(16, 2); stream.write("data", 4); word(length, 4);
    for (std::size_t index = 0; index < session.recordedFrames * 2; ++index) {
        const float value = std::clamp(session.recording[index], -1.0f, 1.0f);
        word(static_cast<std::uint16_t>(static_cast<std::int16_t>(value * 32767)), 2);
    }
    stream.flush();
    if (!stream) { throw std::runtime_error("Cannot write the callback recording"); }
}

struct TimingStats {
    double mean = 0;
    double stddev = 0;
    double p999 = 0;
    double worst = 0;
};

TimingStats computeStats(std::vector<double>& values, std::size_t count) {
    TimingStats st;
    if (count == 0) { return st; }
    values.resize(count);
    double sum = 0;
    for (double v : values) { sum += v; }
    st.mean = sum / static_cast<double>(count);
    double var = 0;
    for (double v : values) {
        const double d = v - st.mean;
        var += d * d;
    }
    st.stddev = std::sqrt(var / static_cast<double>(count));
    std::sort(values.begin(), values.end());
    st.worst = values.back();
    st.p999 = values[std::min(count - 1, static_cast<std::size_t>(std::ceil(static_cast<double>(count) * 0.999)) - 1)];
    return st;
}

} // namespace

int main(int argc, char** argv) {
    try {
        const auto config = options(argc, argv);
#ifndef NT_SANITIZED
        if (!nt::testing::countsAnAllocation()) { throw std::runtime_error("C++ allocation counter control failed"); }
#ifdef __APPLE__
        if (!verifyMallocLoggerPositiveControl()) { throw std::runtime_error("macOS malloc_logger control failed"); }
        ScopedMallocAuditHook mallocAuditHook;
#endif
#endif
        // Main and workers share lifetime because callbacks borrow this session
        // until device stop, and each worker keeps it alive until its join.
        auto session = std::make_shared<Session>(config);
        Device device(*session, config);
        if (device.hardwareRate() == 0) { throw std::runtime_error("Device sample rate is unknown"); }
        const auto sessionPeriod = static_cast<std::int64_t>(std::ceil(
            static_cast<double>(device.period()) * config.rate / device.hardwareRate()));
        session->lead = std::max<std::int64_t>(sessionPeriod * 2, 8 * quantum);
        if (session->lead + static_cast<std::int64_t>(quantum) >= session->ring.capacity()) {
            throw std::runtime_error("Device period exceeds ring capacity");
        }
        const std::weak_ptr<Session> weak = session;
        std::jthread audio([weak](std::stop_token stop) { render(stop, weak); });
        const auto deadline = Clock::now() + 5s;
        while (session->ring.readableEnd() < session->lead && Clock::now() < deadline && !session->failed.load()) {
            std::this_thread::sleep_for(1ms);
        }
        if (session->ring.readableEnd() < session->lead) { throw std::runtime_error("Audio prefill failed"); }
        std::jthread producer([weak, swap = config.profile == "swap"](std::stop_token stop) { prepare(stop, weak, swap); });
        std::jthread worker([weak, stall = config.profile == "stall"](std::stop_token stop) {
            const auto owned = weak.lock();
            if (!owned) { return; }
            auto next = Clock::now() + 5s;
            while (!stop.stop_requested()) {
                if (stall && Clock::now() >= next) {
                    const std::lock_guard lock(owned->stallMutex);
                    std::this_thread::sleep_for(500ms);
                    owned->stalls.fetch_add(1);
                    next += 5s;
                }
                std::this_thread::sleep_for(1ms);
            }
        });
        std::vector<std::jthread> busyWorkers;
        if (config.profile == "busy") {
            const unsigned cores = config.busyThreads > 0
                ? config.busyThreads
                : std::max(1u, std::thread::hardware_concurrency());
            busyWorkers.reserve(cores);
            for (unsigned c = 0; c < cores; ++c) {
                busyWorkers.emplace_back([c](std::stop_token stop) {
                    double acc = static_cast<double>(c + 1) * 0.1234567;
                    while (!stop.stop_requested()) {
                        for (int i = 0; i < 4096; ++i) {
                            acc = std::sin(acc + 0.001) * std::cos(acc - 0.002) + 1.00001;
                        }
                    }
                    if (acc == 0.0) { std::cerr << ""; }
                });
            }
        }

        device.start();
        std::this_thread::sleep_for(std::chrono::duration<double>(config.seconds));
        device.stop();
        for (auto& bw : busyWorkers) { bw.request_stop(); }
        for (auto& bw : busyWorkers) { bw.join(); }
        worker.request_stop(); producer.request_stop(); audio.request_stop();
        worker.join(); producer.join(); audio.join();
#ifdef __APPLE__
        if (session->workgroup != nullptr) {
            os_release(session->workgroup);
            session->workgroup = nullptr;
        }
#endif
        if (session->failed.load() || session->durationCount == 0 ||
            session->cppAllocations != 0 || session->cAllocations != 0 ||
            session->callbackFrames == 0 || session->nonFiniteCallbackSamples != 0 ||
            (config.profile == "swap" && config.seconds >= 1.25 && session->swaps == 0) ||
            (config.profile == "stall" && config.seconds >= 5.75 && session->stalls.load() == 0)) {
            throw std::runtime_error("Audio invariant or allocation check failed");
        }
        writeWave(config.wave, *session, config.rate);

        std::size_t overBudget = 0, run = 0, longest = 0;
        for (std::size_t i = 0; i < session->durationCount; ++i) {
            if (session->durations[i] > 2900.0) { ++overBudget; ++run; longest = std::max(longest, run); }
            else { run = 0; }
        }
        const auto renderStats = computeStats(session->durations, session->durationCount);
        const auto cbStats = computeStats(session->callbackDurations, session->callbackCount);
        const auto applied = session->applied.load();
        std::cout.imbue(std::locale::classic());
        std::cout << "{\"qualification\":" << (!config.nullDevice ? "true" : "false")
            << ",\"backend\":\"" << device.backendName()
            << "\",\"device_name\":\"" << device.deviceName()
            << "\",\"profile\":\"" << config.profile << "\",\"seconds\":" << config.seconds
            << ",\"session_rate\":" << config.rate << ",\"device_rate\":" << device.hardwareRate()
            << ",\"device_period\":" << device.period() << ",\"ring_lead\":" << session->lead
            << ",\"session_period\":" << sessionPeriod
            << ",\"quanta\":" << session->durationCount << ",\"mean_us\":" << renderStats.mean
            << ",\"stddev_us\":" << renderStats.stddev
            << ",\"worst_us\":" << renderStats.worst
            << ",\"p999_us\":" << renderStats.p999
            << ",\"over_2900_us\":" << overBudget << ",\"longest_over_budget_run\":" << longest
            << ",\"callback_count\":" << session->callbackCount
            << ",\"callback_mean_us\":" << cbStats.mean
            << ",\"callback_p999_us\":" << cbStats.p999
            << ",\"callback_worst_us\":" << cbStats.worst
            << ",\"underruns\":" << session->underruns << ",\"missing_frames\":" << session->missingFrames
            << ",\"minimum_ring_fill\":" << session->minimumFill
#ifdef NT_SANITIZED
            << ",\"render_new_allocations\":null,\"render_malloc_allocations\":null,\"allocation_audit\":\"separate_unsanitized_run_required\""
#elif defined(__APPLE__)
            << ",\"render_new_allocations\":" << session->cppAllocations
            << ",\"render_malloc_allocations\":" << session->cAllocations
            << ",\"allocation_audit\":\"cpp_new_and_darwin_malloc_logger\""
#else
            << ",\"render_new_allocations\":" << session->cppAllocations
            << ",\"render_malloc_allocations\":null,\"allocation_audit\":\"cpp_new\""
#endif
            << ",\"plan_swaps\":" << session->swaps << ",\"worker_stalls\":" << session->stalls.load()
            << ",\"snapshot_misses\":" << session->snapshotMisses << ",\"applied_revision\":" << applied.revision
            << ",\"applied_stream_frame\":" << applied.streamFrame
            << ",\"priority_granted\":" << (session->priorityGranted ? "true" : "false")
#ifdef __APPLE__
            << ",\"macos_time_constraint_status\":" << session->timeConstraintStatus
            << ",\"macos_workgroup_obtained\":" << (session->workgroupObtained ? "true" : "false")
            << ",\"macos_workgroup_status\":" << session->workgroupStatus
            << ",\"macos_workgroup_joined\":" << (session->workgroupJoined ? "true" : "false")
            << ",\"macos_workgroup_join_status\":" << session->workgroupJoinStatus
            << ",\"macos_policy_and_workgroup\":\"implemented\""
#else
            << ",\"macos_policy_and_workgroup\":\"not_applicable\""
#endif
            << "}\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
