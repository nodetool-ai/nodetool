#include "nodetool/realtime/offline.h"
#include "nodetool/realtime/analysis.h"
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/offline_clock.h"
#include "offline_slots.h"
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <fstream>
#include <limits>
#include <stdexcept>
#ifdef NT_OFFLINE_GPU
#include "nodetool/realtime/offline_gpu.h"
#include "offline_image.h"
#include <chrono>
#include <condition_variable>
#include <deque>
#include <memory>
#include <mutex>
#include <thread>
#endif

namespace nt::realtime {
namespace {
// Offline host thread only. Internal exception carrying pre-commit
// cancellation unwinding back to runOffline().
struct OfflineCancelled final : std::exception {
    const char* what() const noexcept override { return "Offline export cancelled"; }
};

void storeLittle(char* dst, std::uint32_t value, unsigned bytes = 4) noexcept {
    for (unsigned i = 0; i < bytes; ++i) {
        dst[i] = static_cast<char>((value >> (8u * i)) & 255u);
    }
}

// Offline host thread only. Owns one file stream and its buffered interleaved
// output storage; closed cleanly on scope exit.
class Wave {
public:
    Wave(const std::filesystem::path& path, unsigned channels, unsigned rate, std::uint64_t samples)
        : channels_(channels) {
        static_assert(sizeof(float) == 4 && std::numeric_limits<float>::is_iec559);
        if (channels != 1 && channels != 2) { throw std::logic_error("Unexpected audio channel count"); }
        const auto bytes = samples * channels * 4;
        if (bytes > std::numeric_limits<std::uint32_t>::max() - 50) { throw std::length_error("WAV exceeds RIFF size limit"); }
        stream_.exceptions(std::ios::failbit | std::ios::badbit);
        stream_.open(path, std::ios::binary | std::ios::out | std::ios::trunc);
        std::array<char, 58> header{};
        std::memcpy(header.data(), "RIFF", 4);
        storeLittle(header.data() + 4, static_cast<std::uint32_t>(bytes + 50));
        std::memcpy(header.data() + 8, "WAVEfmt ", 8);
        storeLittle(header.data() + 16, 18);
        storeLittle(header.data() + 20, 3, 2);
        storeLittle(header.data() + 22, channels, 2);
        storeLittle(header.data() + 24, rate);
        storeLittle(header.data() + 28, rate * channels * 4);
        storeLittle(header.data() + 32, channels * 4, 2);
        storeLittle(header.data() + 34, 32, 2);
        storeLittle(header.data() + 36, 0, 2);
        std::memcpy(header.data() + 38, "fact", 4);
        storeLittle(header.data() + 42, 4);
        storeLittle(header.data() + 46, static_cast<std::uint32_t>(samples));
        std::memcpy(header.data() + 50, "data", 4);
        storeLittle(header.data() + 54, static_cast<std::uint32_t>(bytes));
        std::memcpy(buffer_.data(), header.data(), header.size());
        buffered_ = header.size();
    }
    ~Wave() { closeQuietly(); }
    Wave(const Wave&) = delete;
    Wave& operator=(const Wave&) = delete;

    void append(std::span<const float> planar, unsigned samples) {
        if (samples > 128 || planar.size() != static_cast<std::size_t>(channels_) * 128) {
            throw std::logic_error("Unexpected audio sink layout");
        }
        if (samples == 0) { return; }
        const std::size_t bytes = static_cast<std::size_t>(samples) * channels_ * 4;
        if (buffered_ + bytes > buffer_.size()) { flush(); }
        char* dst = buffer_.data() + buffered_;
        if (channels_ == 1) {
            if constexpr (std::endian::native == std::endian::little) {
                std::memcpy(dst, planar.data(), bytes);
            } else {
                for (unsigned sample = 0; sample < samples; ++sample) {
                    storeLittle(dst + static_cast<std::size_t>(sample) * 4,
                                std::bit_cast<std::uint32_t>(planar[sample]));
                }
            }
        } else {
            const float* left = planar.data();
            const float* right = planar.data() + 128;
            if constexpr (std::endian::native == std::endian::little) {
                std::array<float, 256> interleaved{};
                for (unsigned sample = 0; sample < samples; ++sample) {
                    interleaved[static_cast<std::size_t>(sample) * 2] = left[sample];
                    interleaved[static_cast<std::size_t>(sample) * 2 + 1] = right[sample];
                }
                std::memcpy(dst, interleaved.data(), bytes);
            } else {
                for (unsigned sample = 0; sample < samples; ++sample) {
                    const std::size_t outOff = static_cast<std::size_t>(sample) * 8;
                    storeLittle(dst + outOff, std::bit_cast<std::uint32_t>(left[sample]));
                    storeLittle(dst + outOff + 4, std::bit_cast<std::uint32_t>(right[sample]));
                }
            }
        }
        buffered_ += bytes;
    }

    void close() {
        flush();
        stream_.close();
    }

    void closeQuietly() noexcept {
        buffered_ = 0;
        try {
            stream_.exceptions(std::ios::goodbit);
            if (stream_.is_open()) { stream_.close(); }
        } catch (...) {
            stream_.setstate(std::ios::badbit);
        }
    }

private:
    void flush() {
        if (buffered_ > 0) {
            stream_.write(buffer_.data(), static_cast<std::streamsize>(buffered_));
            buffered_ = 0;
        }
    }

    unsigned channels_;
    std::ofstream stream_;
    std::array<char, std::size_t{64} * 1024> buffer_{};
    std::size_t buffered_ = 0;
};

// Offline host thread only. Removes temporary and partial artifacts created in a
// newly created export directory if the run fails or is cancelled before
// manifest.json is atomically published. Declared before Wave/writer objects so
// streams and worker threads close/join before files are removed.
class OutputCleanupGuard {
public:
    explicit OutputCleanupGuard(std::filesystem::path outputDir)
        : outputDir_(std::move(outputDir)) {}
    ~OutputCleanupGuard() {
        if (!armed_) { return; }
        std::error_code ec;
        for (const auto& path : paths_) {
            std::filesystem::remove(path, ec);
        }
        std::filesystem::remove(outputDir_, ec);
    }
    OutputCleanupGuard(const OutputCleanupGuard&) = delete;
    OutputCleanupGuard& operator=(const OutputCleanupGuard&) = delete;

    void track(std::filesystem::path path) { paths_.push_back(std::move(path)); }
    void disarm() noexcept { armed_ = false; }

private:
    std::filesystem::path outputDir_;
    std::vector<std::filesystem::path> paths_;
    bool armed_ = true;
};

#ifdef NT_OFFLINE_GPU
// Thread-safe (all mutable fields guarded by mutex_): bounded free-list pool of
// RGBA readback byte buffers. Shared via std::shared_ptr between
// OfflinePngWriter, its worker state, and active PooledPixelBuffer leases so
// every lease returns its storage through its RAII destructor without dangling,
// including on cancellation, error, or abort (native rules 1, 8, 9).
class PngBufferPool {
public:
    PngBufferPool(std::size_t pixelBytes, std::size_t poolSize)
        : freeBuffers_(poolSize), freeCount_(poolSize) {
        for (std::size_t i = 0; i < poolSize; ++i) {
            freeBuffers_[i].resize(pixelBytes);
        }
    }
    ~PngBufferPool() = default;
    PngBufferPool(const PngBufferPool&) = delete;
    PngBufferPool& operator=(const PngBufferPool&) = delete;

    void recycle(std::vector<std::byte> storage) noexcept {
        {
            const std::lock_guard lock(mutex_);
            if (!closed_ && freeCount_ < freeBuffers_.size()) {
                freeBuffers_[freeCount_++] = std::move(storage);
            }
        }
        cv_.notify_all();
    }

    void close() noexcept {
        {
            const std::lock_guard lock(mutex_);
            closed_ = true;
        }
        cv_.notify_all();
    }

    std::vector<std::byte> take(const std::atomic<bool>* cancel,
                                const std::atomic<bool>& failed) {
        std::unique_lock lock(mutex_);
        while (freeCount_ == 0 && !closed_ && !failed.load(std::memory_order_acquire)) {
            if (cancel && cancel->load(std::memory_order_acquire)) { return {}; }
            cv_.wait_for(lock, std::chrono::milliseconds(5));
        }
        if (closed_ || failed.load(std::memory_order_acquire) ||
            (cancel && cancel->load(std::memory_order_acquire))) {
            return {};
        }
        return std::move(freeBuffers_[--freeCount_]);
    }

private:
    // Guards freeBuffers_, freeCount_, and closed_.
    std::mutex mutex_;
    std::condition_variable cv_;
    std::vector<std::vector<std::byte>> freeBuffers_;
    std::size_t freeCount_ = 0;
    bool closed_ = false;
};

// Single-owner move-only RAII lease over one pooled RGBA readback buffer.
// Accessed by one thread at a time (offline host thread during GPU readback,
// then moved across the queue handoff to the PNG worker thread). Its destructor
// returns storage to PngBufferPool automatically (native rules 7, 8, 9).
class PooledPixelBuffer {
public:
    PooledPixelBuffer() = default;
    PooledPixelBuffer(std::shared_ptr<PngBufferPool> pool, std::vector<std::byte> storage) noexcept
        : pool_(std::move(pool)), storage_(std::move(storage)) {}
    ~PooledPixelBuffer() { release(); }

    PooledPixelBuffer(const PooledPixelBuffer&) = delete;
    PooledPixelBuffer& operator=(const PooledPixelBuffer&) = delete;

    PooledPixelBuffer(PooledPixelBuffer&& other) noexcept
        : pool_(std::move(other.pool_)), storage_(std::move(other.storage_)) {}
    PooledPixelBuffer& operator=(PooledPixelBuffer&& other) noexcept {
        if (this != &other) {
            release();
            pool_ = std::move(other.pool_);
            storage_ = std::move(other.storage_);
        }
        return *this;
    }

    explicit operator bool() const noexcept { return pool_ != nullptr && !storage_.empty(); }
    std::vector<std::byte>& bytes() noexcept { return storage_; }
    const std::vector<std::byte>& bytes() const noexcept { return storage_; }

private:
    void release() noexcept {
        if (pool_) {
            auto pool = std::move(pool_);
            if (!storage_.empty()) {
                pool->recycle(std::move(storage_));
            }
        }
    }

    // Shared with PngBufferPool owner so returning storage on any unwind or
    // abort path never dangles (native rule 1).
    std::shared_ptr<PngBufferPool> pool_;
    std::vector<std::byte> storage_;
};

// Thread-safe (mutable fields guarded by mutex; failed flag atomic): shared via
// std::shared_ptr between OfflinePngWriter (offline host thread) and its
// internal PNG encoding worker thread so the worker lambda never captures a raw
// `this` pointer (native rules 1, 9, 12).
struct PngWorkerState {
    // Moved from host thread into pending queue under mutex, then owned
    // exclusively by the PNG worker thread until scope exit recycles `pixels`.
    struct Job {
        std::filesystem::path path;
        PooledPixelBuffer pixels;
    };

    PngWorkerState(std::size_t pixelBytes, unsigned w, unsigned h, std::size_t poolSize)
        : width(w),
          height(h),
          pool(std::make_shared<PngBufferPool>(pixelBytes, poolSize)) {}

    unsigned width = 0;
    unsigned height = 0;
    // Shared with active PooledPixelBuffer leases for RAII return on destruction.
    std::shared_ptr<PngBufferPool> pool;
    std::atomic<bool> failed{false};
    // Guards pending, finishing, aborting, and error.
    std::mutex mutex;
    std::condition_variable cv;
    std::deque<Job> pending;
    bool finishing = false;
    bool aborting = false;
    std::string error;
};

#if !defined(__EMSCRIPTEN__) || defined(__EMSCRIPTEN_PTHREADS__)
void runPngWorker(const std::shared_ptr<PngWorkerState>& state) {
    for (;;) {
        std::string err;
        {
            PngWorkerState::Job job;
            {
                std::unique_lock lock(state->mutex);
                state->cv.wait(lock, [&state] {
                    return state->aborting || !state->pending.empty() || state->finishing;
                });
                if (state->aborting) { return; }
                if (state->pending.empty()) {
                    if (state->finishing) { return; }
                    continue;
                }
                job = std::move(state->pending.front());
                state->pending.pop_front();
            }
            try {
                writeOfflinePng(job.path, job.pixels.bytes(), state->width, state->height);
            } catch (const std::exception& e) {
                err = e.what();
            } catch (...) {
                err = "PNG encoding failed";
            }
        } // job.pixels (~PooledPixelBuffer) returns storage to state->pool via RAII here.
        if (!err.empty()) {
            std::deque<PngWorkerState::Job> dropped;
            {
                const std::lock_guard lock(state->mutex);
                if (state->error.empty()) { state->error = std::move(err); }
                state->aborting = true;
                dropped.swap(state->pending);
            }
            state->failed.store(true, std::memory_order_release);
            state->pool->close();
            state->cv.notify_all();
            return;
        }
    }
}
#endif

// Offline host thread only. Coordinates with one internal PNG encoding worker
// thread through shared PngWorkerState (mutex + condition variable), or writes
// synchronously inline on single-threaded Emscripten builds where spawning a
// background thread is unsupported. Destructor aborts remaining work, closes
// the buffer pool, and joins any worker thread.
class OfflinePngWriter {
public:
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
    OfflinePngWriter(std::size_t pixelBytes, unsigned width, unsigned height, std::size_t poolSize = 4)
        : state_(std::make_shared<PngWorkerState>(pixelBytes, width, height, poolSize)) {}
    ~OfflinePngWriter() { abort(); }
    OfflinePngWriter(const OfflinePngWriter&) = delete;
    OfflinePngWriter& operator=(const OfflinePngWriter&) = delete;

    PooledPixelBuffer acquireBuffer(const std::atomic<bool>* cancel) {
        auto storage = state_->pool->take(cancel, state_->failed);
        if (storage.empty()) {
            const std::lock_guard lock(state_->mutex);
            if (!state_->error.empty()) { throw std::runtime_error(state_->error); }
            return {};
        }
        return PooledPixelBuffer(state_->pool, std::move(storage));
    }

    void enqueue(std::filesystem::path path, PooledPixelBuffer pixels) {
        {
            const std::lock_guard lock(state_->mutex);
            if (!state_->error.empty()) { throw std::runtime_error(state_->error); }
        }
        try {
            writeOfflinePng(path, pixels.bytes(), state_->width, state_->height);
        } catch (const std::exception& e) {
            {
                const std::lock_guard lock(state_->mutex);
                if (state_->error.empty()) { state_->error = e.what(); }
                state_->aborting = true;
            }
            state_->failed.store(true, std::memory_order_release);
            state_->pool->close();
            throw;
        } catch (...) {
            {
                const std::lock_guard lock(state_->mutex);
                if (state_->error.empty()) { state_->error = "PNG encoding failed"; }
                state_->aborting = true;
            }
            state_->failed.store(true, std::memory_order_release);
            state_->pool->close();
            throw std::runtime_error("PNG encoding failed");
        }
    }

    void finish() {
        {
            const std::lock_guard lock(state_->mutex);
            state_->finishing = true;
        }
        state_->pool->close();
        const std::lock_guard lock(state_->mutex);
        if (!state_->error.empty()) { throw std::runtime_error(state_->error); }
    }

    void abort() noexcept {
        {
            const std::lock_guard lock(state_->mutex);
            state_->aborting = true;
        }
        state_->pool->close();
    }

private:
    std::shared_ptr<PngWorkerState> state_;
#else
    OfflinePngWriter(std::size_t pixelBytes, unsigned width, unsigned height, std::size_t poolSize = 4)
        : state_(std::make_shared<PngWorkerState>(pixelBytes, width, height, poolSize)),
          worker_([state = state_] { runPngWorker(state); }) {}
    ~OfflinePngWriter() { abort(); }
    OfflinePngWriter(const OfflinePngWriter&) = delete;
    OfflinePngWriter& operator=(const OfflinePngWriter&) = delete;

    PooledPixelBuffer acquireBuffer(const std::atomic<bool>* cancel) {
        auto storage = state_->pool->take(cancel, state_->failed);
        if (storage.empty()) {
            const std::lock_guard lock(state_->mutex);
            if (!state_->error.empty()) { throw std::runtime_error(state_->error); }
            return {};
        }
        return PooledPixelBuffer(state_->pool, std::move(storage));
    }

    void enqueue(std::filesystem::path path, PooledPixelBuffer pixels) {
        {
            const std::lock_guard lock(state_->mutex);
            if (!state_->error.empty()) { throw std::runtime_error(state_->error); }
            state_->pending.push_back({std::move(path), std::move(pixels)});
        }
        state_->cv.notify_one();
    }

    void finish() {
        {
            const std::lock_guard lock(state_->mutex);
            state_->finishing = true;
        }
        state_->cv.notify_all();
        if (worker_.joinable()) { worker_.join(); }
        state_->pool->close();
        const std::lock_guard lock(state_->mutex);
        if (!state_->error.empty()) { throw std::runtime_error(state_->error); }
    }

    void abort() noexcept {
        std::deque<PngWorkerState::Job> dropped;
        {
            const std::lock_guard lock(state_->mutex);
            state_->aborting = true;
            dropped.swap(state_->pending);
        }
        state_->pool->close();
        state_->cv.notify_all();
        if (worker_.joinable()) { worker_.join(); }
        dropped.clear();
    }

private:
    // Shared with the PNG worker thread so the worker lambda never captures a
    // raw `this` pointer (native rules 1, 12).
    std::shared_ptr<PngWorkerState> state_;
    std::jthread worker_;
#endif
};
#endif

void tick(ControlExecutor& executor, double seconds, double dt, std::uint64_t frame,
    unsigned width, unsigned height, const SignalHistoryBank* signals = nullptr,
    bool recordSignalStats = true) {
    const auto result = executor.tick({seconds, seconds * 2, dt, 2, frame, width, height}, signals, recordSignalStats);
    if (!result.accepted || result.skipped != 0) { throw std::runtime_error("Offline control tick rejected or skipped state"); }
}
}
OfflineResult runOffline(std::string_view json, const OfflineOptions& options) {
    const auto failure = [](std::string reason, std::string detail) -> OfflineResult {
        return {Diagnostic{"$offline", std::move(reason), std::move(detail)}, 0, 0};
    };
    const auto isCancelled = [&options]() noexcept {
        return options.cancel != nullptr && options.cancel->load(std::memory_order_acquire);
    };
    try {
        if (isCancelled()) { throw OfflineCancelled{}; }
        Registry registry;
        registerControlOperations(registry); registerAudioKernels(registry); registerFeedbackModules(registry);
        if (json.size() > 64ull * 1024 * 1024) { return failure("structure", "Plan exceeds 64 MiB"); }
        const auto description = Plan::parse(json);
        const bool wantsRender = description.contains("render") && description["render"].is_object() &&
            (description["render"].contains("present") || !description["render"].value("passes", Plan::array()).empty());
#ifdef NT_OFFLINE_GPU
        const auto catalog = wantsRender ? loadOfflineCatalog(options.catalog, registry) : std::string{};
#else
        if (wantsRender) { return failure("unsupported", "Render export requires NT_REALTIME_OFFLINE_GPU=ON"); }
#endif
        auto loaded = loadPlan(json, registry);
        if (!loaded.plan) { return {loaded.error, 0, 0}; }
        const auto& plan = *loaded.plan;
        const auto rate = plan["session"]["sampleRate"].get<unsigned>();
        const auto channels = plan["session"]["channels"] == "mono" ? 1u : 2u;
        const auto width = plan["session"]["width"].get<unsigned>();
        const auto height = plan["session"]["height"].get<unsigned>();
        const auto clock = OfflineClock::prepare(options.duration, options.fps, rate);
        if (!clock) { return failure("clock", "Expected positive duration <= 600 and fps <= 240, as integer, decimal or fraction"); }
        auto slots = loadOfflineSlots(plan, options.slots);
        auto audio = AudioExecutor::prepare(plan, std::move(slots.audio));
        if (!audio.executor) { return {audio.error, 0, 0}; }
        auto audioControl = ControlExecutor::prepare(plan, ControlDomain::audio);
        if (!audioControl.executor) { return {audioControl.error, 0, 0}; }
        auto renderControl = ControlExecutor::prepare(plan, ControlDomain::render);
        if (!renderControl.executor) { return {renderControl.error, 0, 0}; }
        const bool hasAnalysis = plan.contains("analysis") && !plan["analysis"].empty();
        AnalysisProcessor::Prepared analysis;
        if (hasAnalysis) {
            analysis = AnalysisProcessor::prepare(plan);
            if (!analysis.processor) { return {analysis.error, 0, 0}; }
            for (const auto& ctrlSig : analysis.controlSignals) {
                const auto regs = audioControl.executor->registers();
                if (ctrlSig.controlRegister >= regs.size() || regs[ctrlSig.controlRegister].width != ctrlSig.width) {
                    return {Diagnostic{"$analysis", "signal_width", "Control signal width does not match audio register width"}, 0, 0};
                }
            }
        }
        const SignalHistoryBank* signalBank = analysis.signals ? analysis.signals.get() : nullptr;
        std::uint64_t imageFrames = 0;
#ifdef NT_OFFLINE_GPU
        std::unique_ptr<OfflineGpu> gpu;
        std::vector<std::uint64_t> slotVersions;
        if (wantsRender) {
            if (!plan["render"].contains("present") || plan["render"]["present"]["colorSpace"] != "srgb") {
                return failure("presentation", "PNG export requires a present output with srgb color space");
            }
            OfflineGpuOptions gpuOptions;
            gpuOptions.softwareAdapter = options.softwareAdapter;
            auto prepared = OfflineGpu::prepare(plan, registry, catalog, gpuOptions);
            if (!prepared.gpu) { return {prepared.error, 0, 0}; }
            gpu = std::move(prepared.gpu);
            slotVersions.resize(gpu->slots().size());
            for (unsigned i = 0; i < gpu->slots().size(); ++i) {
                const auto& slot = gpu->slots()[i];
                const auto input = slots.textures.find(slot.id);
                if (input == slots.textures.end()) { continue; }
                if (input->second.size() != slot.texture.bytes() || !gpu->uploadSlot(i, input->second)) {
                    return {Diagnostic{slot.id, "texture_slot", "Raw texture size or upload does not match the prepared slot"}, 0, 0};
                }
                slotVersions[i] = 1;
            }
            slots.textures.clear();
        }
#endif
        // Host-thread values. Indices borrow the prepared executor's fixed register
        // layout, while parameter pointers are used only during preparation.
        struct Binding { unsigned parameter; unsigned control; std::string node; };
        std::unordered_map<unsigned, const Plan*> parameters;
        for (const auto& parameter : plan["params"]) {
            parameters.emplace(parameter["slot"].get<unsigned>(), &parameter);
            if (parameter.contains("audioControl") &&
                audioControl.executor->registers()[parameter["audioControl"].get<unsigned>()].width != 1) {
                return {Diagnostic{parameter["node"], "control_width", "Audio parameters require scalar control registers"}, 0, 0};
            }
        }
        std::vector<float> snapshot;
        std::vector<Binding> bindings;
        snapshot.reserve(audio.executor->parameterSlots().size());
        for (const auto slot : audio.executor->parameterSlots()) {
            const auto& parameter = *parameters.at(slot);
            if (parameter.contains("audioControl")) {
                bindings.push_back({static_cast<unsigned>(snapshot.size()), parameter["audioControl"].get<unsigned>(), parameter["node"]});
            }
            const auto& value = parameter["value"];
            snapshot.push_back(value.is_boolean() ? (value.get<bool>() ? 1.0f : 0.0f) : value.get<float>());
        }
        // Export every audio sink that is not dedicated to an analysis tap
        // (device, record, and non-analysis tap sinks all produce WAV tracks;
        // sinks referenced by plan["analysis"] entries feed AnalysisProcessor
        // directly).
        std::vector<unsigned> analysisTapSinks;
        if (plan.contains("analysis") && plan["analysis"].is_array()) {
            for (const auto& entry : plan["analysis"]) {
                if (entry.contains("tap") && entry["tap"].is_number_unsigned()) {
                    analysisTapSinks.push_back(entry["tap"].get<unsigned>());
                }
            }
        }
        std::vector<unsigned> exportSinks;
        const auto& sinks = plan["audio"]["sinks"];
        for (unsigned i = 0; i < sinks.size(); ++i) {
            if (std::find(analysisTapSinks.begin(), analysisTapSinks.end(), i) == analysisTapSinks.end()) {
                exportSinks.push_back(i);
            }
        }
        const auto exportTrackCount = std::max<unsigned>(1u, static_cast<unsigned>(exportSinks.size()));
        if (isCancelled()) { throw OfflineCancelled{}; }
        // A control-only graph exports a silent session-layout track.
        std::array<float, 256> silence{};
        if (options.output.empty() || !std::filesystem::create_directory(options.output)) {
            return failure("output", "Output must be a new directory with an existing parent");
        }
        // CleanupGuard must outlive waves and pngWriter so file handles close and
        // worker threads join before cleanup deletes partial artifacts.
        OutputCleanupGuard cleanup(options.output);
        // Offline host thread only. Pairs one partial WAV stream with its
        // final published path.
        struct WaveOutput {
            std::filesystem::path partialPath;
            std::filesystem::path finalPath;
            std::unique_ptr<Wave> writer;
        };
        std::vector<WaveOutput> waves;
        waves.reserve(exportTrackCount);
        Plan files = Plan::array();
        for (unsigned i = 0; i < exportTrackCount; ++i) {
            const auto stem = i == 0 ? std::string("audio") : "audio-" + std::to_string(i);
            const auto finalName = stem + ".wav";
            const auto partialPath = options.output / (stem + ".partial.wav");
            const auto finalPath = options.output / finalName;
            cleanup.track(partialPath);
            waves.push_back({partialPath, finalPath,
                std::make_unique<Wave>(partialPath, channels, rate, clock->sampleCount())});
            files.push_back(finalName);
        }
        const auto partialManifestPath = options.output / "manifest.partial.json";
        const auto finalManifestPath = options.output / "manifest.json";
        cleanup.track(partialManifestPath);
#ifdef NT_OFFLINE_GPU
        std::unique_ptr<OfflinePngWriter> pngWriter;
        constexpr unsigned kMaxGpuInFlight = 3;
        unsigned gpuInFlight = 0;
        std::uint64_t nextCaptureFrame = 0;
        if (gpu) {
            pngWriter = std::make_unique<OfflinePngWriter>(gpu->readbackBytes(), width, height, 4);
        }
        const auto drainOneReadback = [&](bool blocking) -> bool {
            if (!gpu || gpuInFlight == 0) { return false; }
            auto lease = pngWriter->acquireBuffer(options.cancel);
            if (!lease) { throw OfflineCancelled{}; }
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(60);
            std::uint64_t captured = 0;
            for (;;) {
                if (isCancelled()) { throw OfflineCancelled{}; }
                if (!gpu->poll()) { throw std::runtime_error("GPU readback failed"); }
                if (gpu->takeReadback(lease.bytes(), captured)) { break; }
                if (!blocking) { return false; }
                if (std::chrono::steady_clock::now() >= deadline) { throw std::runtime_error("GPU readback timed out"); }
                std::this_thread::sleep_for(std::chrono::microseconds(100));
            }
            if (captured != nextCaptureFrame) { throw std::runtime_error("GPU readback order changed"); }
            const auto number = std::to_string(captured);
            const auto name = "frame-" + std::string(6 - number.size(), '0') + number + ".png";
            const auto pngPath = options.output / name;
            cleanup.track(pngPath);
            pngWriter->enqueue(pngPath, std::move(lease));
            --gpuInFlight;
            ++nextCaptureFrame;
            ++imageFrames;
            return true;
        };
#endif
        std::uint64_t quantum = 0;
        std::uint64_t sanitized = 0;
        double lastRenderTime = 0;
        double lastFrameTime = 0;
        const double dt = 128.0 / rate;
        const auto advance = [&](std::uint64_t end, std::uint64_t frame) {
            while (quantum < end) {
                if (isCancelled()) { throw OfflineCancelled{}; }
                const double seconds = static_cast<double>((quantum + 1) * 128) / rate;
                tick(*audioControl.executor, seconds, dt, quantum + 1, width, height);
                if (!analysis.controlSignals.empty()) {
                    const auto regs = audioControl.executor->registers();
                    const std::uint64_t endFrame = (quantum + 1) * 128;
                    for (const auto& ctrlSig : analysis.controlSignals) {
                        if (!ctrlSig.history) { continue; }
                        const auto& regVal = regs[ctrlSig.controlRegister];
                        std::array<double, 4> lanes{};
                        for (std::uint32_t lane = 0; lane < ctrlSig.width; ++lane) {
                            const double v = regVal.lanes[lane];
                            lanes[lane] = std::isfinite(v) ? v : 0.0;
                        }
                        ctrlSig.history->write(endFrame, std::span<const double>(lanes.data(), ctrlSig.width));
                    }
                }
                for (const auto& binding : bindings) {
                    const auto value = audioControl.executor->registers()[binding.control].lanes[0];
                    if (!std::isfinite(value) || std::abs(value) > std::numeric_limits<float>::max()) {
                        throw std::runtime_error(binding.node + "/parameter: audio control value is outside finite float range");
                    }
                    snapshot[binding.parameter] = static_cast<float>(value);
                }
                const auto result = audio.executor->process({snapshot, true});
                if (!result.accepted) { throw std::runtime_error("Offline audio quantum rejected"); }
                sanitized += result.nonFiniteSamples;
                if (analysis.processor) {
                    const std::uint64_t quantumStart = quantum * 128;
                    for (const auto tapIndex : analysis.tapSinkIndices) {
                        analysis.processor->processQuantum(
                            tapIndex, quantumStart, audio.executor->sink(tapIndex), 128, channels);
                    }
                }
                tick(*renderControl.executor, seconds, seconds - lastRenderTime, frame, width, height, signalBank, false);
                lastRenderTime = seconds;
                const unsigned exported = clock->exportedSamples(quantum);
                if (exportSinks.empty()) {
                    waves[0].writer->append(std::span<const float>(silence).first(static_cast<std::size_t>(channels) * 128), exported);
                } else {
                    for (std::size_t i = 0; i < exportSinks.size(); ++i) {
                        waves[i].writer->append(audio.executor->sink(exportSinks[i]), exported);
                    }
                }
                ++quantum;
            }
        };
        for (std::uint64_t frame = 0; frame < clock->frameCount(); ++frame) {
            if (isCancelled()) { throw OfflineCancelled{}; }
            const auto time = *clock->frame(frame);
            advance(time.completedQuanta, frame);
            tick(*renderControl.executor, time.seconds, time.seconds - lastFrameTime, frame, width, height, signalBank);
            lastFrameTime = time.seconds;
            lastRenderTime = time.seconds;
#ifdef NT_OFFLINE_GPU
            if (gpu) {
                while (gpuInFlight > 0 && drainOneReadback(false)) {}
                if (gpuInFlight >= kMaxGpuInFlight) { (void)drainOneReadback(true); }
                if (!gpu->render({renderControl.executor->registers(), slotVersions, true, false}, true).readbackQueued) {
                    throw std::runtime_error("GPU frame submission rejected");
                }
                ++gpuInFlight;
                while (gpuInFlight > 0 && drainOneReadback(false)) {}
            }
#endif
        }
#ifdef NT_OFFLINE_GPU
        if (gpu) {
            while (gpuInFlight > 0) { (void)drainOneReadback(true); }
            pngWriter->finish();
            pngWriter.reset();
        }
#endif
        advance(clock->quantumCount(), clock->frameCount());
        if (isCancelled()) { throw OfflineCancelled{}; }
        for (auto& wave : waves) { wave.writer->close(); }
        Plan manifest = {{"schemaVersion", 1}, {"mode", imageFrames ? "offline-render" : "offline-audio"},
            {"duration", options.duration}, {"fps", options.fps}, {"sampleRate", rate}, {"channels", channels},
            {"samples", clock->sampleCount()}, {"controlFrames", clock->frameCount()}, {"imageFrames", imageFrames},
            {"quanta", quantum}, {"sanitizedSamples", sanitized}, {"audioFiles", files}};
        if (signalBank) {
            const auto sigStats = signalBank->stats();
            manifest["analysisEntries"] = sigStats.writes;
            manifest["analysisLateReads"] = sigStats.lateReads;
            manifest["analysisStaleReads"] = sigStats.staleReads;
        }
        {
            std::ofstream stream;
            stream.exceptions(std::ios::failbit | std::ios::badbit);
            stream.open(partialManifestPath, std::ios::binary | std::ios::out | std::ios::trunc);
            stream << manifest.dump(2) << '\n';
            stream.close();
        }
        if (isCancelled()) { throw OfflineCancelled{}; }
        for (auto& wave : waves) {
            cleanup.track(wave.finalPath);
            std::filesystem::rename(wave.partialPath, wave.finalPath);
            if (isCancelled()) { throw OfflineCancelled{}; }
        }
        if (options.beforeManifestPublishForTest) { options.beforeManifestPublishForTest(); }
        // Final rollback-eligible cancellation check immediately before the
        // atomic manifest.json publication commit point. Once manifest.json
        // renames into place, the export is committed and late signals do not
        // roll back or override success.
        if (isCancelled()) { throw OfflineCancelled{}; }
        cleanup.track(finalManifestPath);
        std::filesystem::rename(partialManifestPath, finalManifestPath);
        cleanup.disarm();
        if (options.afterManifestPublishForTest) { options.afterManifestPublishForTest(); }
        return {std::nullopt, clock->sampleCount(), clock->frameCount(), false};
    } catch (const OfflineCancelled& error) {
        return {Diagnostic{"$offline", "cancelled", error.what()}, 0, 0, true};
    } catch (const std::exception& error) {
        return failure("offline", error.what());
    }
}
}
