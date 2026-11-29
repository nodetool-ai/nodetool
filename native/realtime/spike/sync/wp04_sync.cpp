// WP04 spike (RT-D7b, RT-D7c, RT-D7g, RT-D7h, design 8 & 16):
// Combines WP01 (Qt container window + wgpu Metal Fifo surface + VisualClock)
// and WP02 (buffered 128-frame CoreAudio driver + seqlock clock & synced param)
// in one process. A synced param drives both an audio click and a screen flash
// at the audible stream time so a phone camera + microphone recording can be
// analyzed by native/realtime/spike/sync/analyze.mjs.

#include "../qt-wgpu-surface/metal_layer.h"
#include "audio/OutputLatency.h"
#include "audio/PcmRing.h"
#include "miniaudio.h"
#include "nodetool/realtime/visual_clock.h"
#include "playback/AudioClockFeed.h"

#include <QApplication>
#include <QMetaObject>
#include <QPointer>
#include <QVBoxLayout>
#include <QWidget>
#include <QWindow>

#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <nlohmann/json.hpp>
#include <os/object.h>
#include <os/workgroup.h>
#include <pthread.h>
#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <locale>
#include <memory>
#include <mutex>
#include <numbers>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <type_traits>
#include <vector>

namespace {

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
using Json = nlohmann::json;

constexpr std::size_t kQuantum = 128;

template <class T, auto release>
struct WgpuRelease {
    void operator()(T value) const noexcept {
        if (value) { release(value); }
    }
};
template <class T, auto release>
using Handle = std::unique_ptr<std::remove_pointer_t<T>, WgpuRelease<T, release>>;

using Instance = Handle<WGPUInstance, wgpuInstanceRelease>;
using Surface = Handle<WGPUSurface, wgpuSurfaceRelease>;
using Adapter = Handle<WGPUAdapter, wgpuAdapterRelease>;
using Device = Handle<WGPUDevice, wgpuDeviceRelease>;
using Queue = Handle<WGPUQueue, wgpuQueueRelease>;
using Texture = Handle<WGPUTexture, wgpuTextureRelease>;
using TextureView = Handle<WGPUTextureView, wgpuTextureViewRelease>;
using Buffer = Handle<WGPUBuffer, wgpuBufferRelease>;
using ShaderModule = Handle<WGPUShaderModule, wgpuShaderModuleRelease>;
using BindGroupLayout = Handle<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease>;
using PipelineLayout = Handle<WGPUPipelineLayout, wgpuPipelineLayoutRelease>;
using RenderPipeline = Handle<WGPURenderPipeline, wgpuRenderPipelineRelease>;
using BindGroup = Handle<WGPUBindGroup, wgpuBindGroupRelease>;
using CommandEncoder = Handle<WGPUCommandEncoder, wgpuCommandEncoderRelease>;
using CommandBuffer = Handle<WGPUCommandBuffer, wgpuCommandBufferRelease>;
using RenderPass = Handle<WGPURenderPassEncoder, wgpuRenderPassEncoderRelease>;

WGPUStringView toWgpuStr(std::string_view v) noexcept { return {v.data(), v.size()}; }
void require(bool cond, const std::string& msg) {
    if (!cond) { throw std::runtime_error(msg); }
}

// Main thread only.
struct Options {
    double seconds = 12.0;
    double leadInSeconds = 1.5;
    double intervalSeconds = 1.0;
    double flashMs = 35.0;
    double clickMs = 10.0;
    double latencyOffsetMs = 0.0;
    unsigned rate = 44100;
    unsigned windowWidth = 960;
    unsigned windowHeight = 540;
    bool nullAudio = false;
    std::string outPath;
};

template <typename T>
T parseNum(const std::string& value) {
    T out{};
    std::istringstream iss(value);
    iss.imbue(std::locale::classic());
    iss >> std::noskipws >> out;
    if (!iss || iss.peek() != std::char_traits<char>::eof()) {
        throw std::runtime_error("Invalid numeric option: " + value);
    }
    return out;
}

Options parseOptions(int argc, char** argv) {
    Options opt;
    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        if (key == "--null-audio") { opt.nullAudio = true; continue; }
        require(i + 1 < argc, "Missing value for " + key);
        const std::string val = argv[++i];
        if (key == "--seconds") { opt.seconds = parseNum<double>(val); }
        else if (key == "--lead-in") { opt.leadInSeconds = parseNum<double>(val); }
        else if (key == "--interval") { opt.intervalSeconds = parseNum<double>(val); }
        else if (key == "--flash-ms") { opt.flashMs = parseNum<double>(val); }
        else if (key == "--click-ms") { opt.clickMs = parseNum<double>(val); }
        else if (key == "--latency-offset-ms") { opt.latencyOffsetMs = parseNum<double>(val); }
        else if (key == "--rate") { opt.rate = parseNum<unsigned>(val); }
        else if (key == "--out") { opt.outPath = val; }
        else { throw std::runtime_error("Unknown option: " + key); }
    }
    require(opt.seconds >= 3.0 && opt.seconds <= 300.0, "Seconds must be in [3, 300]");
    require(opt.rate == 44100 || opt.rate == 48000, "Rate must be 44100 or 48000");
    return opt;
}

// Seqlock snapshots.
struct SyncParam {
    std::uint64_t revision = 0;
};

struct AudioAppliedTrigger {
    std::uint64_t revision = 0;
    std::uint64_t streamFrame = 0;
    std::uint64_t clockGeneration = 1;
};

struct DeviceClockPair {
    std::uint64_t framesRendered = 0;
    std::int64_t hostTimeNs = 0;
    std::uint64_t generation = 1;
};

struct PulseRecord {
    std::uint64_t revision = 0;
    std::uint64_t scheduledStreamFrame = 0;
    double estimatedAudibleHostSec = 0.0;
    double flashAcquireHostSec = 0.0;
    double flashPredictedPresentHostSec = 0.0;
    double internalOffsetMs = 0.0;
};

// Shared across main, audio render, device callback, and visual render threads.
// Main holds ownership until device stops and all threads join.
struct SharedSyncSession {
    explicit SharedSyncSession(const Options& o) : opt(o), ring(65536, 0) {}

    Options opt;
    nt::audio::PcmRing ring;
    nt::playback::SeqLock<SyncParam> paramLock;
    nt::playback::SeqLock<AudioAppliedTrigger> appliedLock;
    nt::playback::SeqLock<DeviceClockPair> clockLock;
    nt::audio::OutputLatency outputLatency;
    std::int64_t ringLead = 1024;
    std::uint64_t streamFrameWritten = 0; // Audio render thread only.
    std::uint64_t callbackFrames = 0; // Callback only.
    std::uint64_t underruns = 0; // Callback only.
    std::int64_t minRingFill = 65536; // Callback only.
    Clock::time_point epoch = Clock::now();

    // macOS audio realtime status.
    os_workgroup_t workgroup = nullptr;
    bool priorityGranted = false;
    bool workgroupJoined = false;

    // GPU handles (main creates, render thread draws, main destroys after join).
    nt::spike::macos::MetalViewInfo metalInfo;
    Instance instance;
    Surface surface;
    Adapter adapter;
    Device device;
    Queue queue;
    WGPUTextureFormat surfaceFormat = WGPUTextureFormat_BGRA8Unorm;
    Buffer colorUniform;
    BindGroupLayout layout;
    RenderPipeline pipeline;
    BindGroup bindGroup;
    std::atomic<bool> gpuFailed{false};

    // Telemetry written by render thread, read by main after join.
    std::vector<PulseRecord> pulses;
    std::uint64_t framesRendered = 0;
    std::uint64_t visualClockMisses = 0;
    double measuredRefreshPeriodMs = 0.0;
    std::mutex errorMutex;
    std::string runError;
};

void audioCallback(ma_device* device, void* outputPtr, const void*, ma_uint32 frames) {
    auto& s = *static_cast<SharedSyncSession*>(device->pUserData);
    auto* out = static_cast<float*>(outputPtr);
    const auto begin = s.ring.readFloor();
    const auto avail = s.ring.readableEnd() - begin;
    const auto count = std::min<std::int64_t>(frames, avail);
    s.minRingFill = std::min(s.minRingFill, avail);
    std::fill_n(out, static_cast<std::size_t>(frames) * 2, 0.0f);
    for (std::int64_t f = 0; f < count; ++f) {
        s.ring.get(begin + f, out[static_cast<std::size_t>(f) * 2], out[static_cast<std::size_t>(f) * 2 + 1]);
    }
    s.ring.release(begin + count);
    if (count != frames) {
        ++s.underruns;
    }
    const auto nowNs = std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now() - s.epoch).count();
    s.clockLock.store(DeviceClockPair{s.callbackFrames, nowNs, 1});
    s.callbackFrames += frames;
}

// Main thread owns miniaudio context and device.
class AudioHost {
public:
    AudioHost(SharedSyncSession& session, bool nullAudio, unsigned rate) {
        const ma_backend nullBackend = ma_backend_null;
        require(ma_context_init(nullAudio ? &nullBackend : nullptr, nullAudio ? 1 : 0, nullptr, &ctx_) == MA_SUCCESS,
                "Failed to init miniaudio context");
        auto cfg = ma_device_config_init(ma_device_type_playback);
        cfg.playback.format = ma_format_f32;
        cfg.playback.channels = 2;
        cfg.sampleRate = rate;
        cfg.periodSizeInFrames = 256;
        cfg.dataCallback = audioCallback;
        cfg.pUserData = &session;
        require(ma_device_init(&ctx_, &cfg, &dev_) == MA_SUCCESS, "Failed to open playback device");
        deviceName_ = dev_.playback.name;
        if (!nullAudio && ctx_.backend == ma_backend_coreaudio) {
            AudioObjectID devId = static_cast<AudioObjectID>(dev_.coreaudio.deviceObjectIDPlayback);
            if (devId == kAudioObjectUnknown) {
                AudioObjectPropertyAddress defAddr{
                    kAudioHardwarePropertyDefaultOutputDevice,
                    kAudioObjectPropertyScopeGlobal,
                    kAudioObjectPropertyElementMain};
                UInt32 defSize = sizeof(devId);
                AudioObjectGetPropertyData(kAudioObjectSystemObject, &defAddr, 0, nullptr, &defSize, &devId);
            }
            if (devId != kAudioObjectUnknown) {
                session.outputLatency = nt::audio::queryCoreAudioOutputLatency(devId);
                AudioObjectPropertyAddress wgAddr{
                    kAudioDevicePropertyIOThreadOSWorkgroup,
                    kAudioObjectPropertyScopeGlobal,
                    kAudioObjectPropertyElementMain};
                os_workgroup_t wg = nullptr;
                UInt32 wgSize = sizeof(os_workgroup_t);
                if (AudioObjectGetPropertyData(devId, &wgAddr, 0, nullptr, &wgSize, static_cast<void*>(&wg)) == noErr && wg) {
                    session.workgroup = wg;
                }
            }
        }
    }
    ~AudioHost() {
        ma_device_uninit(&dev_);
        ma_context_uninit(&ctx_);
    }
    AudioHost(const AudioHost&) = delete;
    AudioHost& operator=(const AudioHost&) = delete;
    void start() { require(ma_device_start(&dev_) == MA_SUCCESS, "Failed to start audio device"); }
    void stop() { ma_device_stop(&dev_); }
    unsigned period() const { return dev_.playback.internalPeriodSizeInFrames; }
    unsigned hardwareRate() const { return dev_.playback.internalSampleRate; }
    const std::string& deviceName() const { return deviceName_; }
private:
    ma_context ctx_{};
    ma_device dev_{}; // NOLINT(bugprone-invalid-enum-default-initialization): zero-initialized before ma_device_init
    std::string deviceName_;
};

void runAudioThread(std::stop_token stop, const std::weak_ptr<SharedSyncSession>& weak) {
    const auto s = weak.lock();
    if (!s) { return; }

    mach_timebase_info_data_t tb{};
    if (mach_timebase_info(&tb) == KERN_SUCCESS && tb.numer != 0) {
        const double ticksPerNs = static_cast<double>(tb.denom) / static_cast<double>(tb.numer);
        const double periodNs = 1e9 * static_cast<double>(kQuantum) / static_cast<double>(s->opt.rate);
        thread_time_constraint_policy_data_t policy{};
        policy.period = static_cast<uint32_t>(periodNs * ticksPerNs);
        policy.computation = static_cast<uint32_t>(periodNs * 0.5 * ticksPerNs);
        policy.constraint = static_cast<uint32_t>(periodNs * ticksPerNs);
        policy.preemptible = 1;
        s->priorityGranted = thread_policy_set(pthread_mach_thread_np(pthread_self()),
                                               THREAD_TIME_CONSTRAINT_POLICY,
                                               reinterpret_cast<thread_policy_t>(&policy),
                                               THREAD_TIME_CONSTRAINT_POLICY_COUNT) == KERN_SUCCESS;
    }
    os_workgroup_join_token_s joinToken{};
    if (s->workgroup && os_workgroup_join(s->workgroup, &joinToken) == 0) {
        s->workgroupJoined = true;
    }

    nt::playback::RealtimeSeqLockReader<SyncParam> paramReader(s->paramLock);
    SyncParam param{};
    std::uint64_t lastRevision = 0;
    std::uint64_t clickRemaining = 0;
    const auto clickSamples = static_cast<std::uint64_t>(std::round(s->opt.clickMs * 0.001 * s->opt.rate));
    double clickPhase = 0.0;
    const double clickStep = 2.0 * std::numbers::pi * 1500.0 / static_cast<double>(s->opt.rate);
    std::array<float, kQuantum * 2> block{};

    while (!stop.stop_requested()) {
        if (s->ring.writeEnd() - s->ring.readFloor() >= s->ringLead) {
            std::this_thread::sleep_for(100us);
            continue;
        }
        paramReader.tryLoad(param);
        const std::uint64_t qStart = s->streamFrameWritten;
        if (param.revision > lastRevision) {
            lastRevision = param.revision;
            clickRemaining = clickSamples;
            clickPhase = 0.0;
            // RT-D7g: publish the exact quantum streamFrame where the click begins.
            s->appliedLock.store(AudioAppliedTrigger{lastRevision, qStart, 1});
        }
        for (std::size_t i = 0; i < kQuantum; ++i) {
            float sample = 0.0f;
            if (clickRemaining > 0) {
                // Sharp leading edge on sample 0 followed by 1.5 kHz burst for crisp mic detection.
                sample = (clickRemaining == clickSamples)
                    ? 0.90f
                    : static_cast<float>(0.85 * std::sin(clickPhase));
                clickPhase += clickStep;
                --clickRemaining;
            }
            block[i * 2] = sample;
            block[i * 2 + 1] = sample;
        }
        s->ring.write(block.data(), kQuantum);
        s->streamFrameWritten += kQuantum;
    }

    if (s->workgroupJoined && s->workgroup) {
        os_workgroup_leave(s->workgroup, &joinToken);
    }
}

const char* kFlashShader = R"(
struct Uniforms { color: vec4f };
@group(0) @binding(0) var<uniform> u: Uniforms;
@vertex fn vs(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4f {
  let x = f32((idx << 1u) & 2u);
  let y = f32(idx & 2u);
  return vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f {
  return u.color;
}
)";

void runVisualRenderThread(std::stop_token stop, const std::weak_ptr<SharedSyncSession>& weak, QPointer<QApplication> app) {
    const auto s = weak.lock();
    if (!s) { return; }
    try {
        const double nominalPeriodSec = 1.0 / std::max(s->metalInfo.maxRefreshHz, 30.0);
        nt::realtime::VisualClockOptions vcOpts;
        vcOpts.latencyOffsetSeconds = s->opt.latencyOffsetMs * 0.001;
        nt::realtime::VisualClock visualClock(nominalPeriodSec, vcOpts);

        nt::playback::RealtimeSeqLockReader<DeviceClockPair> clockReader(s->clockLock);
        nt::playback::RealtimeSeqLockReader<AudioAppliedTrigger> appliedReader(s->appliedLock);
        DeviceClockPair devClock{};
        AudioAppliedTrigger applied{};

        std::uint64_t lastRecordedFlashRev = 0;
        const double flashDurationSec = s->opt.flashMs * 0.001;
        const double sampleRate = static_cast<double>(s->opt.rate);
        const double outLatencySec = s->outputLatency.ok ? s->outputLatency.seconds : 0.0;
        const auto runEnd = s->epoch + std::chrono::duration<double>(s->opt.seconds);

        while (!stop.stop_requested() && Clock::now() < runEnd) {
            WGPUSurfaceTexture st{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
            wgpuSurfaceGetCurrentTexture(s->surface.get(), &st);
            const auto status = static_cast<uint32_t>(st.status);
            if (status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Occluded) ||
                status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Timeout)) {
                visualClock.idle();
                std::this_thread::sleep_for(4ms);
                continue;
            }
            if (!st.texture) {
                continue;
            }
            Texture tex(st.texture);
            TextureView view(wgpuTextureCreateView(tex.get(), nullptr));

            // Read monotonic acquire time immediately after acquire (design 9.3).
            const double acquireSec = std::chrono::duration<double>(Clock::now() - s->epoch).count();
            const double predictedPresentSec = visualClock.presentationTime(acquireSec);

            // Predict audible audio stream time at predictedPresentSec (design F12, D7b, D7e).
            clockReader.tryLoad(devClock);
            double predictedAudioSec = predictedPresentSec;
            if (devClock.hostTimeNs > 0) {
                const double cbHostSec = static_cast<double>(devClock.hostTimeNs) * 1e-9;
                const double cbStreamSec = static_cast<double>(devClock.framesRendered) / sampleRate;
                predictedAudioSec = std::max(0.0, cbStreamSec + (predictedPresentSec - cbHostSec) - outLatencySec);
            }
            const auto tick = visualClock.tick({acquireSec, predictedAudioSec});

            // RT-D7g: read audio-applied trigger and flash when audible time reaches streamFrame.
            appliedReader.tryLoad(applied);
            bool flashOn = false;
            if (applied.revision > 0) {
                const double triggerSec = static_cast<double>(applied.streamFrame) / sampleRate;
                const double ageSec = tick.seconds - triggerSec;
                if (ageSec >= 0.0 && ageSec <= flashDurationSec) {
                    flashOn = true;
                    if (applied.revision > lastRecordedFlashRev) {
                        lastRecordedFlashRev = applied.revision;
                        // Estimate host time when triggerSec becomes audible at the speaker.
                        double audibleHostSec = acquireSec;
                        if (devClock.hostTimeNs > 0) {
                            const double cbHostSec = static_cast<double>(devClock.hostTimeNs) * 1e-9;
                            const double cbStreamSec = static_cast<double>(devClock.framesRendered) / sampleRate;
                            audibleHostSec = cbHostSec + (triggerSec - cbStreamSec) + outLatencySec;
                        }
                        s->pulses.push_back(PulseRecord{
                            applied.revision,
                            applied.streamFrame,
                            audibleHostSec,
                            acquireSec,
                            predictedPresentSec,
                            (predictedPresentSec - audibleHostSec) * 1000.0,
                        });
                    }
                }
            }

            const std::array<float, 4> color = flashOn
                ? std::array<float, 4>{1.0f, 1.0f, 1.0f, 1.0f}
                : std::array<float, 4>{0.0f, 0.0f, 0.0f, 1.0f};
            wgpuQueueWriteBuffer(s->queue.get(), s->colorUniform.get(), 0, color.data(), sizeof(color));

            WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
            CommandEncoder encoder(wgpuDeviceCreateCommandEncoder(s->device.get(), &ed));
            WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
            ca.view = view.get();
            ca.loadOp = WGPULoadOp_Clear;
            ca.storeOp = WGPUStoreOp_Store;
            WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
            rpd.colorAttachmentCount = 1;
            rpd.colorAttachments = &ca;
            RenderPass rp(wgpuCommandEncoderBeginRenderPass(encoder.get(), &rpd));
            wgpuRenderPassEncoderSetPipeline(rp.get(), s->pipeline.get());
            wgpuRenderPassEncoderSetBindGroup(rp.get(), 0, s->bindGroup.get(), 0, nullptr);
            wgpuRenderPassEncoderDraw(rp.get(), 3, 1, 0, 0);
            wgpuRenderPassEncoderEnd(rp.get());
            WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
            CommandBuffer cmd(wgpuCommandEncoderFinish(encoder.get(), &cbd));
            const WGPUCommandBuffer raw = cmd.get();
            wgpuQueueSubmit(s->queue.get(), 1, &raw);
            wgpuSurfacePresent(s->surface.get());
            ++s->framesRendered;
        }
        s->visualClockMisses = visualClock.missedRefreshes();
        s->measuredRefreshPeriodMs = visualClock.period() * 1000.0;
    } catch (const std::exception& ex) {
        const std::lock_guard lock(s->errorMutex);
        s->runError = ex.what();
    }
    if (app) {
        QMetaObject::invokeMethod(app, &QApplication::quit, Qt::QueuedConnection);
    }
}

void runParamScheduler(std::stop_token stop, const std::weak_ptr<SharedSyncSession>& weak) {
    const auto s = weak.lock();
    if (!s) { return; }
    auto next = s->epoch + std::chrono::duration<double>(s->opt.leadInSeconds);
    std::uint64_t rev = 0;
    while (!stop.stop_requested()) {
        if (Clock::now() >= next) {
            ++rev;
            s->paramLock.store(SyncParam{rev});
            next += std::chrono::duration<double>(s->opt.intervalSeconds);
        }
        std::this_thread::sleep_for(1ms);
    }
}

} // namespace

int main(int argc, char** argv) {
    try {
        const Options opt = parseOptions(argc, argv);
        QApplication app(argc, argv);

        QWidget host;
        host.setWindowTitle("WP04 Sync Spike (Click + Flash)");
        host.resize(static_cast<int>(opt.windowWidth), static_cast<int>(opt.windowHeight));
        auto* layout = new QVBoxLayout(&host); // NOLINT(cppcoreguidelines-owning-memory): parented to host
        layout->setContentsMargins(0, 0, 0, 0);
        auto* surfaceWindow = new QWindow(); // NOLINT(cppcoreguidelines-owning-memory): owned by createWindowContainer
        surfaceWindow->setSurfaceType(QSurface::MetalSurface);
        QWidget* container = QWidget::createWindowContainer(surfaceWindow, &host);
        layout->addWidget(container);
        host.show();
        host.raise();
        host.activateWindow();
        QApplication::processEvents();

        auto session = std::make_shared<SharedSyncSession>(opt);
        session->metalInfo = nt::spike::macos::attachMetalLayer(reinterpret_cast<void*>(surfaceWindow->winId()));
        require(session->metalInfo.layer != nullptr, "Failed to attach CAMetalLayer");

        // Setup wgpu Metal surface + flash pipeline.
        WGPUInstanceDescriptor id = WGPU_INSTANCE_DESCRIPTOR_INIT;
        session->instance.reset(wgpuCreateInstance(&id));
        WGPUSurfaceSourceMetalLayer metalSrc = WGPU_SURFACE_SOURCE_METAL_LAYER_INIT;
        metalSrc.layer = session->metalInfo.layer;
        WGPUSurfaceDescriptor sd = WGPU_SURFACE_DESCRIPTOR_INIT;
        sd.nextInChain = &metalSrc.chain;
        session->surface.reset(wgpuInstanceCreateSurface(session->instance.get(), &sd));

        struct AdapterReq { Adapter val; std::atomic<bool> done{false}; } aReq;
        WGPURequestAdapterOptions ao = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
        ao.compatibleSurface = session->surface.get();
        WGPURequestAdapterCallbackInfo acb = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
        acb.mode = WGPUCallbackMode_AllowProcessEvents;
        acb.userdata1 = &aReq;
        acb.callback = [](WGPURequestAdapterStatus, WGPUAdapter a, WGPUStringView, void* u, void*) {
            auto& r = *static_cast<AdapterReq*>(u);
            r.val.reset(a);
            r.done.store(true, std::memory_order_release);
        };
        wgpuInstanceRequestAdapter(session->instance.get(), &ao, acb);
        while (!aReq.done.load(std::memory_order_acquire)) { wgpuInstanceProcessEvents(session->instance.get()); std::this_thread::yield(); }
        session->adapter = std::move(aReq.val);
        require(bool(session->adapter), "No adapter");

        struct DeviceReq { Device val; std::atomic<bool> done{false}; } dReq;
        WGPUDeviceDescriptor dd = WGPU_DEVICE_DESCRIPTOR_INIT;
        WGPURequestDeviceCallbackInfo dcb = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
        dcb.mode = WGPUCallbackMode_AllowProcessEvents;
        dcb.userdata1 = &dReq;
        dcb.callback = [](WGPURequestDeviceStatus, WGPUDevice d, WGPUStringView, void* u, void*) {
            auto& r = *static_cast<DeviceReq*>(u);
            r.val.reset(d);
            r.done.store(true, std::memory_order_release);
        };
        wgpuAdapterRequestDevice(session->adapter.get(), &dd, dcb);
        while (!dReq.done.load(std::memory_order_acquire)) { wgpuInstanceProcessEvents(session->instance.get()); std::this_thread::yield(); }
        session->device = std::move(dReq.val);
        session->queue.reset(wgpuDeviceGetQueue(session->device.get()));

        WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
        require(wgpuSurfaceGetCapabilities(session->surface.get(), session->adapter.get(), &caps) == WGPUStatus_Success && caps.formatCount > 0, "Surface capabilities failed");
        session->surfaceFormat = caps.formats[0];
        for (std::size_t i = 0; i < caps.formatCount; ++i) {
            if (caps.formats[i] == WGPUTextureFormat_BGRA8Unorm) { session->surfaceFormat = WGPUTextureFormat_BGRA8Unorm; break; }
        }
        wgpuSurfaceCapabilitiesFreeMembers(caps);

        WGPUSurfaceConfiguration cfg = WGPU_SURFACE_CONFIGURATION_INIT;
        WGPUSurfaceConfigurationExtras extras{
            {nullptr, static_cast<WGPUSType>(WGPUSType_SurfaceConfigurationExtras)}, // NOLINT(clang-analyzer-optin.core.EnumCastOutOfRange): wgpu-native extension sType
            1,
        };
        cfg.nextInChain = &extras.chain;
        cfg.device = session->device.get();
        cfg.format = session->surfaceFormat;
        cfg.usage = WGPUTextureUsage_RenderAttachment;
        cfg.width = std::max<uint32_t>(1, static_cast<uint32_t>(std::round(surfaceWindow->width() * session->metalInfo.backingScale)));
        cfg.height = std::max<uint32_t>(1, static_cast<uint32_t>(std::round(surfaceWindow->height() * session->metalInfo.backingScale)));
        cfg.alphaMode = WGPUCompositeAlphaMode_Opaque;
        cfg.presentMode = WGPUPresentMode_Fifo;
        wgpuSurfaceConfigure(session->surface.get(), &cfg);

        WGPUBufferDescriptor ubd = WGPU_BUFFER_DESCRIPTOR_INIT;
        ubd.size = 16;
        ubd.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
        session->colorUniform.reset(wgpuDeviceCreateBuffer(session->device.get(), &ubd));

        WGPUBindGroupLayoutEntry bgle = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        bgle.binding = 0;
        bgle.visibility = WGPUShaderStage_Fragment;
        bgle.buffer.type = WGPUBufferBindingType_Uniform;
        bgle.buffer.minBindingSize = 16;
        WGPUBindGroupLayoutDescriptor bgld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
        bgld.entryCount = 1;
        bgld.entries = &bgle;
        session->layout.reset(wgpuDeviceCreateBindGroupLayout(session->device.get(), &bgld));

        WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
        wgsl.code = toWgpuStr(kFlashShader);
        WGPUShaderModuleDescriptor smd = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
        smd.nextInChain = &wgsl.chain;
        ShaderModule sm(wgpuDeviceCreateShaderModule(session->device.get(), &smd));
        WGPUPipelineLayoutDescriptor pld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
        const WGPUBindGroupLayout rawLayout = session->layout.get();
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &rawLayout;
        PipelineLayout pl(wgpuDeviceCreatePipelineLayout(session->device.get(), &pld));
        WGPUColorTargetState ct = WGPU_COLOR_TARGET_STATE_INIT;
        ct.format = session->surfaceFormat;
        WGPUFragmentState fs = WGPU_FRAGMENT_STATE_INIT;
        fs.module = sm.get();
        fs.entryPoint = toWgpuStr("fs");
        fs.targetCount = 1;
        fs.targets = &ct;
        WGPURenderPipelineDescriptor rpd = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
        rpd.layout = pl.get();
        rpd.vertex.module = sm.get();
        rpd.vertex.entryPoint = toWgpuStr("vs");
        rpd.fragment = &fs;
        session->pipeline.reset(wgpuDeviceCreateRenderPipeline(session->device.get(), &rpd));

        WGPUBindGroupEntry bge = WGPU_BIND_GROUP_ENTRY_INIT;
        bge.binding = 0;
        bge.buffer = session->colorUniform.get();
        bge.size = 16;
        WGPUBindGroupDescriptor bgd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
        bgd.layout = session->layout.get();
        bgd.entryCount = 1;
        bgd.entries = &bge;
        session->bindGroup.reset(wgpuDeviceCreateBindGroup(session->device.get(), &bgd));

        // Setup buffered CoreAudio host.
        AudioHost audioHost(*session, opt.nullAudio, opt.rate);
        const auto sessionPeriod = static_cast<std::int64_t>(std::ceil(
            static_cast<double>(audioHost.period()) * opt.rate / std::max(1u, audioHost.hardwareRate())));
        session->ringLead = std::max<std::int64_t>(sessionPeriod * 2, 8 * kQuantum);
        session->epoch = Clock::now();

        const std::weak_ptr<SharedSyncSession> weak = session;
        std::jthread audioThread([weak](std::stop_token st) { runAudioThread(st, weak); });
        const auto prefillDeadline = Clock::now() + 5s;
        while (session->ring.readableEnd() < session->ringLead && Clock::now() < prefillDeadline) {
            std::this_thread::sleep_for(1ms);
        }
        audioHost.start();
        std::jthread paramThread([weak](std::stop_token st) { runParamScheduler(st, weak); });
        std::jthread renderThread([weak, appPtr = QPointer<QApplication>(&app)](std::stop_token st) {
            runVisualRenderThread(st, weak, appPtr);
        });

        app.exec();

        paramThread.request_stop();
        renderThread.request_stop();
        paramThread.join();
        renderThread.join();
        audioHost.stop();
        audioThread.request_stop();
        audioThread.join();
        if (session->workgroup) {
            os_release(session->workgroup);
            session->workgroup = nullptr;
        }
        wgpuSurfaceUnconfigure(session->surface.get());
        session->surface.reset();
        wgpuDeviceDestroy(session->device.get());
        wgpuDevicePoll(session->device.get(), true, nullptr);
        wgpuInstanceProcessEvents(session->instance.get());

        if (!session->runError.empty()) {
            throw std::runtime_error(session->runError);
        }

        double sumOffset = 0.0;
        double minOffset = 0.0;
        double maxOffset = 0.0;
        Json pulsesJson = Json::array();
        for (std::size_t i = 0; i < session->pulses.size(); ++i) {
            const auto& p = session->pulses[i];
            sumOffset += p.internalOffsetMs;
            if (i == 0 || p.internalOffsetMs < minOffset) { minOffset = p.internalOffsetMs; }
            if (i == 0 || p.internalOffsetMs > maxOffset) { maxOffset = p.internalOffsetMs; }
            pulsesJson.push_back({
                {"revision", p.revision},
                {"scheduled_stream_frame", p.scheduledStreamFrame},
                {"estimated_audible_host_sec", p.estimatedAudibleHostSec},
                {"flash_acquire_host_sec", p.flashAcquireHostSec},
                {"flash_predicted_present_host_sec", p.flashPredictedPresentHostSec},
                {"internal_predicted_offset_ms", p.internalOffsetMs},
            });
        }
        const double meanOffset = session->pulses.empty() ? 0.0 : sumOffset / static_cast<double>(session->pulses.size());

        const Json report = {
            {"qualification", false},
            {"note", "Software/clock telemetry from the live combined WP01+WP02 click+flash producer. Does not replace the physical phone camera + microphone recording analyzed by analyze.mjs (D7h)."},
            {"audio_device", audioHost.deviceName()},
            {"session_rate", opt.rate},
            {"hardware_rate", audioHost.hardwareRate()},
            {"device_period_frames", audioHost.period()},
            {"ring_lead_frames", session->ringLead},
            {"coreaudio_output_latency_ms", session->outputLatency.ok ? session->outputLatency.seconds * 1000.0 : -1.0},
            {"audio_priority_granted", session->priorityGranted},
            {"audio_workgroup_joined", session->workgroupJoined},
            {"audio_underruns", session->underruns},
            {"audio_min_ring_fill", session->minRingFill},
            {"display_measured_refresh_period_ms", session->measuredRefreshPeriodMs},
            {"frames_rendered", session->framesRendered},
            {"visual_clock_missed_refreshes", session->visualClockMisses},
            {"pulse_count", session->pulses.size()},
            {"internal_predicted_offset_mean_ms", meanOffset},
            {"internal_predicted_offset_min_ms", minOffset},
            {"internal_predicted_offset_max_ms", maxOffset},
            {"pulses", pulsesJson},
        };
        const std::string output = report.dump(2) + "\n";
        if (!opt.outPath.empty()) {
            std::ofstream out(opt.outPath);
            require(out.good(), "Cannot write report");
            out << output;
        }
        std::cout << output;
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << "WP04 sync spike error: " << ex.what() << '\n';
        return 1;
    }
}
