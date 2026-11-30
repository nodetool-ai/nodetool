#pragma once
// Real wgpu-native surface presenter for Metal, Win32, Xlib, XCB and Wayland
// (realtime design 9.2, RT-D4, RT-D14, RT-R1, RT-F23). Built only when
// NT_REALTIME_OFFLINE_GPU=ON so headless core builds stay free of GPU SDKs.
#include "render_loop.h"

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>

namespace nt::realtime {

// Typed non-owning borrow of the process-wide wgpu-native device (design 9.2:
// replaces the raw compute() callback). The owner (e.g. gr::host::gpu::Device)
// must outlive every presenter that borrows it.
struct WgpuSharedDeviceContext {
    void* instance = nullptr; // WGPUInstance
    void* adapter = nullptr;  // WGPUAdapter
    void* device = nullptr;   // WGPUDevice
    void* queue = nullptr;    // WGPUQueue
    // Design 17: the owner's record of the device's loss, read on the render
    // and poll threads, so it must be thread-safe. Empty while the device
    // works, else the reason. Only the owner sees the device-lost callback,
    // so a presenter without it never learns of a loss.
    std::function<std::string()> lostReason;

    bool valid() const noexcept {
        return instance != nullptr && adapter != nullptr && device != nullptr && queue != nullptr;
    }
};

// Thread-safe record of a device's loss for a device owner: a mutex guards
// the reason, and an atomic flag lets readers skip the lock. The owner's
// device-lost callback marks it, and `reasonSource` feeds
// WgpuSharedDeviceContext::lostReason.
class DeviceLostSignal {
public:
    void mark(std::string reason);
    bool lost() const noexcept { return m_lost.load(std::memory_order_acquire); }
    std::string reason() const;
    // A reader for WgpuSharedDeviceContext::lostReason that keeps `signal` alive.
    static std::function<std::string()> reasonSource(std::shared_ptr<const DeviceLostSignal> signal);
    // Uncaptured validation errors the device reported, counted by attach.
    std::uint64_t uncapturedErrors() const noexcept { return m_uncaptured.load(std::memory_order_relaxed); }
    // Sets the device-lost callback of a WGPUDeviceDescriptor (passed as void*
    // so this header needs no webgpu.h) to mark `signal`, and its uncaptured
    // error callback to count errors: wgpu-native's default handler aborts the
    // process, and every call on a lost device reports one until the render
    // loop sees the loss. The signal must outlive the device: the callbacks
    // can run while the device is released.
    static void attach(void* deviceDescriptor, DeviceLostSignal& signal);

private:
    std::atomic<bool> m_lost{false};
    std::atomic<std::uint64_t> m_uncaptured{0};
    mutable std::mutex m_mutex; // guards m_reason
    std::string m_reason;
};

// Frame draw callback invoked on the render thread inside SubmitGate::submitFrame().
// Arguments: (WGPUDevice, WGPUQueue, WGPUTextureView targetView, surfaceFormat, frameCtx).
// Must return true on success, false if encoding/submission failed.
using WgpuFrameDrawCallback = std::function<bool(void*, void*, void*, std::uint32_t, const RenderFrameContext&)>;

// Owns a WGPUSurface configured on a host window (Metal, Win32, X11/XCB, or
// Wayland). Checks adapter surface capabilities at open() time, configures
// Fifo on the first surface and Mailbox (falling back to Fifo) on secondary
// surfaces, and applies a bounded acquire timeout on Wayland (RT-R1).
//
// Thread affinity: open() on host GUI thread; configure(), acquire(),
// renderAndSubmit(), present(), and unconfigure() on the render thread only;
// poll() on the prepare/poll thread only (design 9.2 rule 5).
class WgpuSurfacePresenter final : public RenderTargetBackend {
    struct Storage;
    struct Key { explicit Key() = default; };

public:
    static std::unique_ptr<WgpuSurfacePresenter> open(const WgpuSharedDeviceContext& sharedDevice,
                                                      const SurfaceDescriptor& surface,
                                                      WgpuFrameDrawCallback drawCallback = {},
                                                      std::string* error = nullptr);
    WgpuSurfacePresenter(Key, std::unique_ptr<Storage> storage);
    ~WgpuSurfacePresenter() override;
    WgpuSurfacePresenter(const WgpuSurfacePresenter&) = delete;
    WgpuSurfacePresenter& operator=(const WgpuSurfacePresenter&) = delete;

    bool configure(std::uint32_t width, std::uint32_t height, std::string* error) override;
    AcquireStatus acquire(std::chrono::milliseconds timeout) override;
    bool renderAndSubmit(const RenderFrameContext& frame) override;
    void present() override;
    void abandonFrame() override;
    void unconfigure() override;
    void poll() override;
    bool deviceLost() const override;
    std::string deviceLostReason() const override;

    // Selected WGPUTextureFormat and WGPUPresentMode from adapter capabilities.
    std::uint32_t surfaceFormat() const noexcept;
    std::uint32_t presentMode() const noexcept;
    void markDeviceLost(std::string reason);

private:
    void applyConfiguration(std::uint32_t width, std::uint32_t height);

    std::unique_ptr<Storage> m_storage;
};

// Headless wgpu-native target backed by an owned offscreen WGPUTexture on a
// shared or private device. Used for headless real-GPU gate verification and
// live bench without opening a visible window.
//
// Thread affinity: same as RenderTargetBackend.
class WgpuHeadlessBackend final : public RenderTargetBackend {
    struct Storage;
    struct Key { explicit Key() = default; };

public:
    static std::unique_ptr<WgpuHeadlessBackend> open(const WgpuSharedDeviceContext& sharedDevice,
                                                     std::uint32_t width,
                                                     std::uint32_t height,
                                                     double pacedPeriodSeconds,
                                                     WgpuFrameDrawCallback drawCallback = {},
                                                     std::string* error = nullptr);
    WgpuHeadlessBackend(Key, std::unique_ptr<Storage> storage);
    ~WgpuHeadlessBackend() override;
    WgpuHeadlessBackend(const WgpuHeadlessBackend&) = delete;
    WgpuHeadlessBackend& operator=(const WgpuHeadlessBackend&) = delete;

    bool configure(std::uint32_t width, std::uint32_t height, std::string* error) override;
    AcquireStatus acquire(std::chrono::milliseconds timeout) override;
    bool renderAndSubmit(const RenderFrameContext& frame) override;
    void present() override;
    void unconfigure() override;
    void poll() override;
    bool deviceLost() const override;
    std::string deviceLostReason() const override;

    void markDeviceLost(std::string reason);

private:
    std::unique_ptr<Storage> m_storage;
};

} // namespace nt::realtime
