#include "render3d/Model3dCache.h"

#include "render3d/GltfLoader.h"

#include <QBuffer>
#include <QByteArray>
#include <QImageReader>

#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <unordered_map>
#include <unordered_set>

namespace nt::render3d {

namespace {

QSize clampedTextureSize(const QSize& src) noexcept {
    if (!src.isValid() || src.width() <= 0 || src.height() <= 0) {
        return {};
    }
    double scale = 1.0;
    const int maxDim = std::max(src.width(), src.height());
    if (maxDim > kMaxModel3dTextureDim) {
        scale = std::min(scale, static_cast<double>(kMaxModel3dTextureDim) / static_cast<double>(maxDim));
    }
    const std::uint64_t pixels = static_cast<std::uint64_t>(src.width()) * static_cast<std::uint64_t>(src.height());
    if (pixels > kMaxModel3dTexturePixels) {
        const double areaScale =
            std::sqrt(static_cast<double>(kMaxModel3dTexturePixels) / static_cast<double>(pixels));
        scale = std::min(scale, areaScale);
    }
    if (scale >= 1.0) {
        return src;
    }
    const int w = std::max(1, static_cast<int>(std::floor(static_cast<double>(src.width()) * scale)));
    const int h = std::max(1, static_cast<int>(std::floor(static_cast<double>(src.height()) * scale)));
    return QSize(w, h);
}

DecodedImage3d decodeSingleImage(const Model3dImage& img) {
    DecodedImage3d out;
    if (img.bytes.empty()) {
        return out;
    }
    QByteArray byteView = QByteArray::fromRawData(
        reinterpret_cast<const char*>(img.bytes.data()),
        static_cast<qsizetype>(img.bytes.size()));
    QBuffer buffer(&byteView);
    if (!buffer.open(QIODevice::ReadOnly)) {
        return out;
    }

    QImageReader reader(&buffer);
    reader.setAutoTransform(false);
    const QSize declaredSize = reader.size();
    if (declaredSize.isValid()) {
        const QSize capped = clampedTextureSize(declaredSize);
        if (!capped.isValid()) {
            return out;
        }
        if (capped != declaredSize) {
            reader.setScaledSize(capped);
        }
    }

    QImage decoded = reader.read();
    if (decoded.isNull()) {
        return out;
    }

    const QSize capped = clampedTextureSize(decoded.size());
    if (capped.isValid() && capped != decoded.size()) {
        decoded = decoded.scaled(capped, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
    }

    if (decoded.format() != QImage::Format_RGBA8888) {
        decoded = decoded.convertToFormat(QImage::Format_RGBA8888);
    }
    if (decoded.isNull()) {
        return out;
    }

    out.image = std::move(decoded);
    out.valid = true;
    return out;
}

std::unique_ptr<DecodedModel3d> finalizeDecoded(LoadModel3dResult loaded,
                                                std::uint64_t generation,
                                                const std::string& key,
                                                std::string* errorOut) {
    if (!loaded.ok()) {
        if (errorOut) {
            *errorOut = loaded.error.empty() ? "failed to load 3D model" : loaded.error;
        }
        return nullptr;
    }

    auto decoded = std::make_unique<DecodedModel3d>();
    decoded->generation = generation;
    decoded->key = key;
    decoded->images.reserve(loaded.model->images.size());

    std::size_t totalTexBytes = 0u;
    for (const Model3dImage& img : loaded.model->images) {
        DecodedImage3d dec = decodeSingleImage(img);
        if (dec.valid) {
            totalTexBytes += static_cast<std::size_t>(dec.image.sizeInBytes());
        }
        decoded->images.push_back(std::move(dec));
    }

    decoded->decodedTextureBytes = totalTexBytes;
    decoded->model = std::move(loaded.model);
    if (errorOut) {
        errorOut->clear();
    }
    return decoded;
}

}  // namespace

std::unique_ptr<DecodedModel3d> decodeModel3dFromBytes(std::span<const std::uint8_t> bytes,
                                                       const QString& baseDir,
                                                       std::uint64_t generation,
                                                       const std::string& key,
                                                       std::string* errorOut) {
    return finalizeDecoded(loadModel3dFromBytes(bytes, baseDir), generation, key, errorOut);
}

std::unique_ptr<DecodedModel3d> decodeModel3dFromFile(const QString& filePath,
                                                      std::uint64_t generation,
                                                      std::string* errorOut) {
    return finalizeDecoded(loadModel3dFromFile(filePath), generation, filePath.toStdString(), errorOut);
}

struct Model3dCache::State {
    struct CacheEntry {
        // Shared immutable decoded model: shared between LRU map and active Model3dSource readers.
        std::shared_ptr<const DecodedModel3d> decoded;
        std::uint64_t lastUseTick = 0;
    };

    struct Job {
        std::string key;
        std::uint64_t requestId = 0;
    };

    explicit State(std::size_t maxEntriesIn, std::size_t maxTexBytesIn)
        : maxEntries(std::max<std::size_t>(1u, maxEntriesIn)),
          maxTextureBytes(std::max<std::size_t>(1u, maxTexBytesIn)) {}

    const std::size_t maxEntries;
    const std::size_t maxTextureBytes;

    // All members below are guarded by `mutex`.
    mutable std::mutex mutex;
    std::condition_variable cv;
    std::condition_variable idleCv;

    bool stop = false;
    bool workerStarted = false;
    std::uint64_t nextGeneration = 1;
    std::uint64_t nextRequestId = 1;
    std::uint64_t lruTick = 0;
    std::size_t totalTextureBytes = 0;

    std::unordered_map<std::string, CacheEntry> ready;
    std::unordered_map<std::string, std::string> failed;
    std::deque<Job> queue;
    std::unordered_map<std::string, std::uint64_t> pendingIds;
    std::unordered_set<std::uint64_t> cancelledIds;
    std::string activeKey;
    std::uint64_t activeRequestId = 0;

    void evictIfNeededLocked(const std::string& protectKey) {
        while ((ready.size() > maxEntries || totalTextureBytes > maxTextureBytes) && ready.size() > 1u) {
            auto oldestIt = ready.end();
            for (auto it = ready.begin(); it != ready.end(); ++it) {
                if (it->first == protectKey) {
                    continue;
                }
                if (oldestIt == ready.end() || it->second.lastUseTick < oldestIt->second.lastUseTick) {
                    oldestIt = it;
                }
            }
            if (oldestIt == ready.end()) {
                break;
            }
            if (oldestIt->second.decoded) {
                const std::size_t bytes = oldestIt->second.decoded->decodedTextureBytes;
                totalTextureBytes = (bytes <= totalTextureBytes) ? (totalTextureBytes - bytes) : 0u;
            }
            ready.erase(oldestIt);
        }
    }
};

void Model3dCache::runWorkerLoop(std::shared_ptr<State> state) {
    for (;;) {
        State::Job job;
        std::uint64_t generation = 0;
        {
            std::unique_lock lock(state->mutex);
            state->cv.wait(lock, [&state] { return state->stop || !state->queue.empty(); });
            if (state->stop) {
                state->activeKey.clear();
                state->activeRequestId = 0;
                state->idleCv.notify_all();
                return;
            }
            job = std::move(state->queue.front());
            state->queue.pop_front();
            if (state->cancelledIds.erase(job.requestId) > 0u) {
                if (auto pit = state->pendingIds.find(job.key);
                    pit != state->pendingIds.end() && pit->second == job.requestId) {
                    state->pendingIds.erase(pit);
                }
                if (state->queue.empty()) {
                    state->idleCv.notify_all();
                }
                continue;
            }
            state->activeKey = job.key;
            state->activeRequestId = job.requestId;
            generation = state->nextGeneration++;
        }

        std::string err;
        auto decodedUnique = decodeModel3dFromFile(QString::fromStdString(job.key), generation, &err);

        {
            std::lock_guard lock(state->mutex);
            const bool cancelled = (state->cancelledIds.erase(job.requestId) > 0u) || state->stop;
            if (auto pit = state->pendingIds.find(job.key);
                pit != state->pendingIds.end() && pit->second == job.requestId) {
                state->pendingIds.erase(pit);
            }
            state->activeKey.clear();
            state->activeRequestId = 0;

            if (!cancelled) {
                if (decodedUnique) {
                    // Shared immutable decoded model: shared between LRU map and active Model3dSource readers.
                    std::shared_ptr<const DecodedModel3d> sharedDecoded(std::move(decodedUnique));
                    state->failed.erase(job.key);
                    if (auto prev = state->ready.find(job.key); prev != state->ready.end() && prev->second.decoded) {
                        const std::size_t prevBytes = prev->second.decoded->decodedTextureBytes;
                        state->totalTextureBytes =
                            (prevBytes <= state->totalTextureBytes) ? (state->totalTextureBytes - prevBytes) : 0u;
                    }
                    state->totalTextureBytes += sharedDecoded->decodedTextureBytes;
                    state->ready[job.key] = {std::move(sharedDecoded), ++state->lruTick};
                    state->evictIfNeededLocked(job.key);
                } else {
                    state->failed[job.key] = err.empty() ? "failed to decode 3D model" : err;
                }
            }
            if (state->queue.empty()) {
                state->idleCv.notify_all();
            }
        }
    }
}

Model3dCache::Model3dCache(std::size_t maxEntries, std::size_t maxTextureBytes)
    : m_state(std::make_shared<State>(maxEntries, maxTextureBytes)) {}

Model3dCache::~Model3dCache() {
    {
        std::lock_guard lock(m_state->mutex);
        m_state->stop = true;
        m_state->queue.clear();
        m_state->pendingIds.clear();
        m_state->cancelledIds.clear();
    }
    m_state->cv.notify_all();
    if (m_worker.joinable()) {
        m_worker.join();
    }
}

Model3dCache::LookupResult Model3dCache::request(const std::string& filePath) {
    LookupResult out;
    if (filePath.empty()) {
        out.state = LoadState::Empty;
        return out;
    }

    bool startWorker = false;
    {
        std::lock_guard lock(m_state->mutex);
        if (auto it = m_state->ready.find(filePath); it != m_state->ready.end()) {
            it->second.lastUseTick = ++m_state->lruTick;
            out.state = LoadState::Ready;
            out.decoded = it->second.decoded;
            return out;
        }
        if (auto fit = m_state->failed.find(filePath); fit != m_state->failed.end()) {
            out.state = LoadState::Failed;
            out.error = fit->second;
            return out;
        }
        if (m_state->pendingIds.contains(filePath)) {
            out.state = LoadState::Loading;
            return out;
        }
        const std::uint64_t reqId = m_state->nextRequestId++;
        m_state->pendingIds.emplace(filePath, reqId);
        m_state->queue.push_back({filePath, reqId});
        if (!m_state->workerStarted) {
            m_state->workerStarted = true;
            startWorker = true;
        }
    }

    if (startWorker) {
        m_worker = std::jthread(runWorkerLoop, m_state);
    }
    m_state->cv.notify_one();
    out.state = LoadState::Loading;
    return out;
}

void Model3dCache::cancel(const std::string& filePath) {
    if (filePath.empty()) {
        return;
    }
    std::lock_guard lock(m_state->mutex);
    if (auto pit = m_state->pendingIds.find(filePath); pit != m_state->pendingIds.end()) {
        const std::uint64_t reqId = pit->second;
        m_state->cancelledIds.insert(reqId);
        m_state->pendingIds.erase(pit);
        std::erase_if(m_state->queue, [reqId](const State::Job& j) { return j.requestId == reqId; });
    }
}

void Model3dCache::invalidate(const std::string& filePath) {
    if (filePath.empty()) {
        return;
    }
    std::lock_guard lock(m_state->mutex);
    if (auto it = m_state->ready.find(filePath); it != m_state->ready.end()) {
        if (it->second.decoded) {
            const std::size_t bytes = it->second.decoded->decodedTextureBytes;
            m_state->totalTextureBytes =
                (bytes <= m_state->totalTextureBytes) ? (m_state->totalTextureBytes - bytes) : 0u;
        }
        m_state->ready.erase(it);
    }
    m_state->failed.erase(filePath);
    if (auto pit = m_state->pendingIds.find(filePath); pit != m_state->pendingIds.end()) {
        const std::uint64_t reqId = pit->second;
        m_state->cancelledIds.insert(reqId);
        m_state->pendingIds.erase(pit);
        std::erase_if(m_state->queue, [reqId](const State::Job& j) { return j.requestId == reqId; });
    }
}

void Model3dCache::clear() {
    std::lock_guard lock(m_state->mutex);
    m_state->ready.clear();
    m_state->failed.clear();
    m_state->totalTextureBytes = 0;
    if (m_state->activeRequestId != 0) {
        m_state->cancelledIds.insert(m_state->activeRequestId);
    }
    m_state->pendingIds.clear();
    m_state->queue.clear();
}

std::size_t Model3dCache::cachedCount() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->ready.size();
}

bool Model3dCache::waitForIdle(std::chrono::milliseconds timeout) {
    std::unique_lock lock(m_state->mutex);
    return m_state->idleCv.wait_for(lock, timeout, [this] {
        return m_state->queue.empty() && m_state->activeRequestId == 0;
    });
}

}  // namespace nt::render3d
