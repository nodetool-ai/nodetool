#pragma once
// Optional real-GPU offscreen rig for `live bench` when built with
// NT_REALTIME_OFFLINE_GPU=ON (WP15, design sections 13 and 15). Never opens a
// visible window: renders to WgpuHeadlessBackend's offscreen WGPUTexture and
// submits compute batch dispatches through RenderLoop's SubmitGate.
#include "nodetool/realtime/render_loop.h"

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>

namespace nt::realtime {

// Owns a private WGPUInstance/Adapter/Device/Queue and compute workload for
// `live bench`. Must outlive any RenderLoop created from createBackend().
//
// Thread affinity: open(), createBackend(), drain(), and destructor on host
// thread; submitComputeBatch() may be called from the batch producer thread.
class LiveBenchGpuRig {
    struct Storage;
    struct Key { explicit Key() = default; };

public:
    static std::unique_ptr<LiveBenchGpuRig> open(std::string* error = nullptr);
    LiveBenchGpuRig(Key, std::unique_ptr<Storage> storage);
    ~LiveBenchGpuRig();
    LiveBenchGpuRig(const LiveBenchGpuRig&) = delete;
    LiveBenchGpuRig& operator=(const LiveBenchGpuRig&) = delete;

    std::string adapterName() const;
    bool isSoftwareAdapter() const noexcept;

    std::unique_ptr<RenderTargetBackend> createBackend(std::uint32_t width,
                                                       std::uint32_t height,
                                                       double pacedPeriodSeconds,
                                                       std::string* error = nullptr);

    // Queues one compute batch dispatch through `loop.submitBatch()`. Returns
    // false if the gate is closed.
    bool submitComputeBatch(RenderLoop& loop, const std::shared_ptr<std::atomic<std::uint64_t>>& completed);

    // Waits for any remaining submitted GPU callbacks after RenderLoop detaches.
    void drain();

private:
    std::unique_ptr<Storage> m_storage;
};

} // namespace nt::realtime
