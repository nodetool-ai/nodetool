#pragma once

// Instance-owned asynchronous GLB + embedded texture loader and bounded LRU cache.
// No global or static mutable state (native/AGENTS.md rule 14).
// All image decoding runs on a private std::jthread using QImageReader (never on the render thread).

#include "render3d/Model3dTypes.h"

#include <QImage>
#include <QString>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <thread>
#include <vector>

namespace nt::render3d {

inline constexpr int kMaxModel3dTextureDim = 4096;
inline constexpr std::uint64_t kMaxModel3dTexturePixels = 16'777'216ull;  // 4096 * 4096
inline constexpr std::size_t kDefaultModel3dCacheEntries = 4u;
inline constexpr std::size_t kDefaultModel3dCacheTextureBytes = 256u * 1024u * 1024u;

// Immutable decoded RGBA8 image ready for QRhiTexture upload.
// Thread affinity: immutable after construction on the worker thread; thread-safe for concurrent reads.
struct DecodedImage3d {
    QImage image;  // QImage::Format_RGBA8888 (straight RGBA)
    bool valid = false;
};

// Immutable loaded glTF/GLB model paired with decoded RGBA8 textures.
// Thread affinity: immutable after construction on the worker thread; thread-safe for concurrent reads.
struct DecodedModel3d {
    std::uint64_t generation = 0;
    std::string key;
    std::unique_ptr<const LoadedModel3d> model;
    std::vector<DecodedImage3d> images;  // 1:1 with model->images
    std::size_t decodedTextureBytes = 0;
};

// Synchronously load and decode a glTF/GLB model and all embedded images into RGBA8.
// Stateless and thread-safe; safe to call on worker threads or directly in unit tests.
std::unique_ptr<DecodedModel3d> decodeModel3dFromBytes(std::span<const std::uint8_t> bytes,
                                                       const QString& baseDir,
                                                       std::uint64_t generation,
                                                       const std::string& key,
                                                       std::string* errorOut = nullptr);

// Synchronously load and decode a glTF/GLB model from disk.
// Stateless and thread-safe.
std::unique_ptr<DecodedModel3d> decodeModel3dFromFile(const QString& filePath,
                                                      std::uint64_t generation,
                                                      std::string* errorOut = nullptr);

// Instance-owned async GLB + texture cache with bounded LRU eviction and cancellation.
// Thread affinity: thread-safe; all mutable state is guarded by State::mutex, and
// decoding runs on a private std::jthread owned by this instance.
class Model3dCache {
public:
    enum class LoadState {
        Empty,
        Loading,
        Ready,
        Failed,
    };

    struct LookupResult {
        LoadState state = LoadState::Empty;
        // Shared immutable decoded model: shared between Model3dCache LRU and active Model3dSource readers.
        std::shared_ptr<const DecodedModel3d> decoded;
        std::string error;
    };

    explicit Model3dCache(std::size_t maxEntries = kDefaultModel3dCacheEntries,
                          std::size_t maxTextureBytes = kDefaultModel3dCacheTextureBytes);
    Model3dCache(const Model3dCache&) = delete;
    Model3dCache& operator=(const Model3dCache&) = delete;
    Model3dCache(Model3dCache&&) = delete;
    Model3dCache& operator=(Model3dCache&&) = delete;
    ~Model3dCache();

    // Non-blocking lookup/enqueue for a local .glb/.gltf file path.
    // Returns Ready immediately on cache hit, Failed on cached error, or Loading while decoding asynchronously.
    LookupResult request(const std::string& filePath);

    // Cancel a queued or in-flight load for `filePath` without affecting already cached entries.
    void cancel(const std::string& filePath);

    // Drop any cached model or error for `filePath` and cancel pending work so the next request reloads.
    void invalidate(const std::string& filePath);

    // Clear all cached entries and cancel queued jobs.
    void clear();

    // Current number of ready cached models (thread-safe, for diagnostics and tests).
    std::size_t cachedCount() const;

    // Wait until all queued and in-flight jobs finish or timeout expires (for deterministic tests).
    bool waitForIdle(std::chrono::milliseconds timeout = std::chrono::milliseconds(5000));

private:
    struct State;
    static void runWorkerLoop(std::shared_ptr<State> state);
    // Shared between Model3dCache and its private std::jthread worker so the worker
    // never captures a raw `this` pointer (native/AGENTS.md rule 12).
    std::shared_ptr<State> m_state;
    std::jthread m_worker;
};

}  // namespace nt::render3d
