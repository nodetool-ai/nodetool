#pragma once

// Owns the decoders of media clips (DESIGN.md D18). Each frame the render
// thread tells it which clips are on screen and which start soon; it opens a
// decoder for a clip within kPrerollMs of its start so the first frame is
// ready at the cut, caps open decoders at kMaxOpenDecoders (closing the one
// furthest from the playhead), and closes decoders of clips no longer wanted.
// A clip whose media is rejected (D10a) or fails to open gets a placeholder
// and an entry in the loader report.
//
// Closing a decoder joins its worker, which can wait on I/O. The render
// thread never does that: it releases the textures and hands the decoder to
// a retire thread, which stops it (its FFmpeg interrupt callback ends any
// blocking read) and joins it. A worker that does not end within its grace
// time is abandoned (FfmpegDecoder::stopWithin), so the retire thread and the
// teardown stay bounded.
//
// The watchdog: a VideoToolbox decoder that is stalled (no progress for 1 s
// with a target pending) is retired with no wait, and its media decodes in
// software for the rest of the session, with kStallFallback in the report.

#include "model/TimelineTypes.h"
#include "preview/FrameCache.h"
#include "preview/LayerSource.h"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <thread>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace nt {

class FfmpegDecoder;
enum class DecodeMode;
class FfmpegSource;

inline constexpr int kMaxOpenDecoders = 12;  // MAX_OPEN_DECODERS: 8 layers + 4 ahead
inline constexpr double kPrerollMs = 2000.0;
inline constexpr const char* kStallFallback = "hw decoder stalled, fell back to sw";

struct MediaReport {
    std::string clipId;
    std::string mediaPath;
    bool ok = false;
    std::string reason;    // rejection or open/decode error, empty when ok
    std::string decoder;   // "videotoolbox", "software" or "image"
    std::string fallback;  // why VideoToolbox is not used (--decode auto)
};

// Render thread owns the entries. The reaper takes decoders through its mutex-protected queue.
// Other threads read reports under m_reportMutex and decoder counts atomically.
class SourcePool {
public:
    // Test probes run on the relevant worker before its first file read.
    struct WorkerReadProbes {
        std::function<void()> video;
        std::function<void()> still;
    };

    SourcePool();
    explicit SourcePool(std::shared_ptr<FrameCache> cache);
#if NT_HW_D3D11VA
    void setDevice(std::shared_ptr<void> device) {
        m_windowDevice = std::move(device);
        if (m_cache) m_cache->setDevice(m_windowDevice);
    }
#endif
    explicit SourcePool(WorkerReadProbes probes);
    ~SourcePool();

    // Render thread, once per frame, before any sourceFor(): opens, keeps and
    // closes decoders for the media clips of `timeline` at `timeMs`.
    void update(const Timeline& timeline, double timeMs, const std::set<std::string>& required = {},
                const std::shared_ptr<void>& mediaLeases = {});

    // The source for a media clip, or null when none is open. A rejected or
    // failed clip returns its placeholder.
    LayerSource* sourceFor(const std::string& clipId);

    // Render thread: retires every source now (their last frames go to the
    // retire queue). The renderer calls it before it waits for the GPU.
    void clear();

    // Decoders open now, including those still being retired. Any thread.
    int openDecoders() const { return m_open.load() + m_reap->retiring.load(); }

    // One entry per media clip opened so far: ok, or the reason it was not.
    std::vector<MediaReport> report() const;
    // Bumps on every change to the report. Any thread.
    long long reportVersion() const { return m_reportVersion.load(); }

private:
    struct Entry {
        std::unique_ptr<FfmpegSource> decoder;
        std::string mediaPath;
        std::unique_ptr<LayerSource> placeholder;
        // An image clip rejected only for its alpha channel draws from this.
        std::unique_ptr<LayerSource> still;
        bool image = false;
        std::string label;
        QSize nominal;
    };
    void checkOpened(const std::string& clipId, Entry& e, const std::string& mediaPath,
                     const std::shared_ptr<void>& mediaLeases);
    // Render thread: drops the textures, hands the decoder to the retire thread.
    // A stalled decoder gets no grace time before it is abandoned.
    void retire(Entry& e, bool stalled = false);
    // Render thread: hands a still image's decode thread to the retire thread.
    void retireStill(Entry& e);
    struct Reaper;
    static void reapLoop(Reaper& state);
    std::optional<DecodeMode> modeFor(const std::string& mediaPath) const;

    // A retired decoder can finish after the pool is destroyed.
    std::shared_ptr<FrameCache> m_cache;
    // Each decoder retains this device independently of the window and cache.
    std::shared_ptr<void> m_windowDevice;
    WorkerReadProbes m_readProbes;
    std::map<std::string, Entry> m_entries;
    std::atomic<int> m_open{0};

    // Retire thread: joins decoders off the render thread.
    struct Retiring {
        std::unique_ptr<FfmpegDecoder> decoder;
        bool stalled = false;
        // A still image decode. A test probe or a slow read can hold it, so the
        // render thread never joins it.
        std::jthread still;
    };
    struct Reaper {
        std::mutex mutex; // guards the retirement queue and shutdown flag
        std::condition_variable cv;
        std::deque<Retiring> queue;
        bool stopping = false;
        std::atomic<int> retiring{0};
    };
    // The pool enqueues decoders while its thread drains them.
    std::shared_ptr<Reaper> m_reap;
    // Media whose VideoToolbox decoder stalled: software for the session.
    std::set<std::string> m_softwareOnly;
    std::thread m_reaper;
    mutable std::mutex m_reportMutex;
    std::map<std::string, MediaReport> m_report;
    std::atomic<long long> m_reportVersion{0};
};

}  // namespace nt
