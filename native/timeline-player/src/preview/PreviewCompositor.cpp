#include "preview/PreviewCompositor.h"
#include "media/ScopedThreadRole.h"

#include "motion/wipe/Wipe.h"

#include "model/TimelineSource.h"
#include "model/TimelineTypes.h"
#include "playback/PlaybackClock.h"
#include "preview/SceneEval.h"
#include "motion/blur/Shutter.h"
#include "preview/FrameRing.h"
#include "platform/CpuUsage.h"
#include "preview/RetireQueue.h"
#include "preview/hw/HwInterop.h"
#include "preview/SourcePool.h"
#include "preview/SurfacePool.h"
#include "preview/SyntheticSource.h"
#include "preview/layers/LayerRegistry.h"
#include "preview/layers/SceneHooks.h"
#include "preview/compose/ComposeRegistry.h"
#include "preview/effects/ClipEffects.h"

#include <rhi/qrhi.h>

#include <QElapsedTimer>
#include <QFile>
#include <QMatrix4x4>
#include <QPointer>
#include <QQuickWindow>

#include <algorithm>
#include <array>
#include <cstddef>
#include <limits>
#include <optional>
#include <chrono>
#include <cmath>
#include <mutex>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <map>
#include <set>
#include <type_traits>

namespace {

// Triangle strip over [-1,1]^2. UV v = 0 is the top row of a source image.
constexpr float kQuad[] = {
    // x,    y,    u,    v
    -1.0f, -1.0f, 0.0f, 1.0f,
     1.0f, -1.0f, 1.0f, 1.0f,
    -1.0f,  1.0f, 0.0f, 0.0f,
     1.0f,  1.0f, 1.0f, 0.0f,
};

// std140 block in composite.vert / composite.frag.
struct LayerUniforms {
    float mvp[16];
    float colorMatrix[16];  // YUV modes: rgb = (colorMatrix * vec4(y, cb, cr, 1)).rgb
    float opacity;
    float flipV;
    float mode;  // 0 RGBA, 1 I420, 2 NV12
    float pad;
    std::array<float, 4> sourceRect{0, 0, 1, 1};
    std::array<float, 4> sourceTexelSize{};
    std::array<float, 4> border{};
    std::array<float, 4> borderBounds{};
    std::array<float, 4> wipe{};
    std::array<float, 4> wipeCoordinates{1, 1, 0, 0};
};
static_assert(offsetof(LayerUniforms, sourceRect) == 144);
static_assert(offsetof(LayerUniforms, sourceTexelSize) == 160);
static_assert(offsetof(LayerUniforms, wipe) == 208);
static_assert(offsetof(LayerUniforms, wipeCoordinates) == 224);
static_assert(sizeof(LayerUniforms) == 240);
static_assert(std::is_same_v<decltype(LayerUniforms::sourceRect), std::array<float, 4>>);
static_assert(std::is_same_v<decltype(LayerUniforms::sourceTexelSize), std::array<float, 4>>);

float modeFor(nt::LayerFrame::Format f) {
    switch (f) {
    case nt::LayerFrame::Format::I420: return 1.0f;
    case nt::LayerFrame::Format::Nv12: return 2.0f;
    default: return 0.0f;
    }
}

size_t surfaceBudgetBytes() {
    bool ok = false;
    const int mib = qEnvironmentVariableIntValue("NT_SURFACE_BUDGET_MIB", &ok);
    return ok && mib > 0 ? static_cast<size_t>(mib) * 1024 * 1024 : nt::SurfacePool<int>::kDefaultBudgetBytes;
}

// Drop a clip's source when it has not drawn for this many frames.
constexpr long long kEvictAfterFrames = 300;

QShader loadShader(const QString& path) {
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) {
        qFatal("cannot open shader %s", qPrintable(path));
    }
    return QShader::fromSerialized(f.readAll());
}

void writeMatrix(LayerUniforms& u, const QMatrix4x4& m) {
    std::memcpy(u.mvp, m.constData(), sizeof(u.mvp));
}

}  // namespace

// Render thread only. Readback callbacks share their result through a mutex.
class PreviewCompositorRenderer final : public QQuickRhiItemRenderer {
public:
    ~PreviewCompositorRenderer() override {
        // D11: keep owned textures alive until every sampling command buffer
        // completes. Closing pooled decoders also retires hardware frames.
        for (auto& [key, entry] : m_sources) { retireSource(entry); }
        m_sources.clear();
        m_backdropStages.clear();
        m_effectStages.clear();
        m_blendHandlers.clear();
        m_matteStage.reset();
        m_pool.clear();
        m_surfaces.clear();
        bool captureInFlight = false;
        {
            std::lock_guard lock(m_captureMutex);
            captureInFlight = m_captureInFlight;
        }
        if (m_rhi && (!m_retire.empty() || captureInFlight)) m_rhi->finish();
        m_retire.clear();
    }

    explicit PreviewCompositorRenderer(std::shared_ptr<nt::FrameCache> cache)
        : m_pool(std::move(cache)), m_steadyOriginNs(std::chrono::duration_cast<std::chrono::nanoseconds>(
                               std::chrono::steady_clock::now().time_since_epoch())
                               .count()) {
        m_clock.start();
    }

protected:
    void initialize(QRhiCommandBuffer* cb) override;
    void synchronize(QQuickRhiItem* item) override;
    void render(QRhiCommandBuffer* cb) override;

private:
    // GPU state of one clip's layer. A media clip's source lives in the
    // pool; registered and synthetic sources are owned here.
    struct SourceEntry {
        std::unique_ptr<nt::LayerSource> ownedSource;
        std::unique_ptr<QRhiBuffer> ubuf;
        std::unique_ptr<QRhiShaderResourceBindings> srb;
        std::array<QRhiTexture*, 3> bound{};
        bool ubufOk = false;
        bool registered = false;
        nt::LayerSourceToken factoryToken = 0;
        long long lastUsedFrame = 0;
    };

    // One pooled intermediate surface (D35): a canvas-sized target the
    // group's children draw into, and the bindings and uniforms that draw it
    // as one layer of its container.
    struct SurfaceResources {
        std::unique_ptr<QRhiTexture> texture;
        std::unique_ptr<QRhiTextureRenderTarget> rt;
        std::unique_ptr<QRhiBuffer> ubuf;
        std::unique_ptr<QRhiShaderResourceBindings> srb;
        std::unique_ptr<QRhiShaderResourceBindings> inputSrb;
    };
    struct Surface : SurfaceResources {
        std::array<QRhiTexture*, 3> inputBound{};
        nt::RetireQueue* retire = nullptr;
        long long* frame = nullptr;
        ~Surface() {
            if (retire && frame) {
                retire->retire(std::make_shared<SurfaceResources>(
                    std::move(static_cast<SurfaceResources&>(*this))), *frame);
            }
        }
    };
    struct EffectPass {
        nt::LayerEffectStage* stage;
        nt::LayerFrame input;
        Surface* output;
        QJsonObject ext;
        const std::map<std::string, nt::LayerFrame>* sources;
    };
    std::unique_ptr<nt::MatteStage> m_matteStage;
    std::vector<std::unique_ptr<nt::LayerEffectStage>> m_effectStages;
    std::map<std::string, std::unique_ptr<nt::BlendHandler>> m_blendHandlers;
    std::unique_ptr<Surface> makeSurface(QSize size);

    void ensureCanvas();
    void ensureBlitPipeline();
    bool ensureBlur();
    void foldBlur(QRhiCommandBuffer* cb, float weight, bool first);
    void resolveBlur(QRhiCommandBuffer* cb);
    SourceEntry& entryFor(const nt::ActiveLayer& layer);
    void retireSource(SourceEntry& entry);
    std::unique_ptr<QRhiGraphicsPipeline> makePipeline(QRhiRenderPassDescriptor* rp, bool blend, bool fallible = false,
                                                        const QShader* fragment = nullptr);
    struct TapResult {
        int layerDraws, drawnSurfaces, frameError, missing, cutMisses, mediaLayers;
        int cpuCopies, hardwareLayers, resourceFailures, missingMedia;
        bool held, allExact;
    };
    TapResult renderSceneTap(QRhiCommandBuffer* cb);
    void evaluateTap();
    bool decideCanvas();


#ifdef NT_SCENE_PRECISION_TEST
    decltype(PreviewCompositor::workingObserver) m_workingObserver;
#endif
    QRhi* m_rhi = nullptr;
    QShader m_vs;
    QShader m_fs;
    std::unique_ptr<QRhiBuffer> m_vbuf;
    std::unique_ptr<QRhiSampler> m_sampler;
    bool m_vbufUploaded = false;

    // Offscreen canvas at the sequence resolution.
    nt::WorkingFormat m_workingFormat = nt::WorkingFormat::Rgba8;
    QRhiTexture::Format workingTextureFormat() const { return m_workingFormat == nt::WorkingFormat::Rgba16F ? QRhiTexture::RGBA16F : QRhiTexture::RGBA8; }
    nt::LayerFrame::Format workingFrameFormat() const { return m_workingFormat == nt::WorkingFormat::Rgba16F ? nt::LayerFrame::Format::Rgba16FPremultiplied : nt::LayerFrame::Format::Rgba8Premultiplied; }
    QSize m_canvasSize;
    std::unique_ptr<QRhiTexture> m_canvas;
    std::unique_ptr<QRhiTextureRenderTarget> m_canvasRt;
    std::unique_ptr<QRhiRenderPassDescriptor> m_canvasRp;
    std::unique_ptr<QRhiGraphicsPipeline> m_layerPipeline;

    std::unique_ptr<QRhiTexture> m_previousCanvas;
    std::unique_ptr<QRhiTextureRenderTarget> m_previousRt;
    std::unique_ptr<QRhiShaderResourceBindings> m_previousSrb;
    bool m_previousValid = false;
    bool m_blurFailed = false;
    std::unique_ptr<QRhiTexture> m_blurTexture;
    std::unique_ptr<QRhiTextureRenderTarget> m_blurClearRt, m_blurLoadRt;
    std::unique_ptr<QRhiRenderPassDescriptor> m_blurRp, m_blurLoadRp;
    std::unique_ptr<QRhiShaderResourceBindings> m_blurSrb, m_foldSrb;
    std::unique_ptr<QRhiGraphicsPipeline> m_blurPipeline, m_blurResolvePipeline;
    std::unique_ptr<QRhiBuffer> m_blurUbuf, m_foldUbuf;

    // Canvas -> item.
    std::unique_ptr<QRhiBuffer> m_blitUbuf;
    std::unique_ptr<QRhiShaderResourceBindings> m_blitSrb;
    std::unique_ptr<QRhiGraphicsPipeline> m_blitPipeline;
    std::unique_ptr<QRhiGraphicsPipeline> m_presentationPipeline;
    std::unique_ptr<QRhiGraphicsPipeline> m_monitorPipeline;

    // Declared before the sources and the pool, so it is destroyed after
    // them: their last hardware frames retire into it.
    nt::RetireQueue m_retire;
    std::shared_ptr<nt::hw::PlatformInterop> m_interop;
    std::map<std::pair<std::string, std::string>, SourceEntry> m_sources;
    nt::SourcePool m_pool;
    // Budget: NT_SURFACE_BUDGET_MIB, else 512 MiB (D35).
    nt::SurfacePool<Surface> m_surfaces{[this](QSize size, nt::WorkingFormat) { return makeSurface(size); }, surfaceBudgetBytes()};

    // Snapshot from synchronize() (D8).
    TimelineSource::RenderState m_renderState;
    quint64 m_sourceSerial = 0;
    double m_timeMs = 0.0;
    double m_tapTimeMs = 0.0;
    double m_blurFrameTime = -1;
    std::uint64_t m_blurRevision = 0;
    std::uint64_t m_blurSeekSerial = 0;
    bool m_blurPlaying = false;
    double m_blurRate = 1;
    int m_blurIndex = 0;
    bool m_blurComplete = false;
    nt::motion::Shutter m_shutter;
    std::vector<double> m_tapTimes;
    std::vector<nt::SceneAdjustment> m_adjustments;
    std::vector<std::unique_ptr<nt::BackdropStage>> m_backdropStages;
    std::vector<nt::ActiveLayer> m_layers;
    std::vector<nt::Clip> m_evaluatedClips;
    std::vector<nt::PrecompositeLayer> m_precomposites;  // innermost first
    // Cached scene tap key so repeated synchronize() ticks while decoders settle
    // at the same time and snapshot skip re-running evaluateSceneTap().
    bool m_tapCacheValid = false;
    const nt::Timeline* m_tapCacheSnapshot = nullptr;
    quint64 m_tapCacheSourceSerial = 0;
    quint64 m_tapCacheGeneration = 0;
    std::uint64_t m_tapCacheRevision = 0;
    std::uint64_t m_tapCacheHooksVersion = 0;
    double m_tapCacheTapTimeMs = 0.0;
    double m_tapCacheTimeMs = 0.0;
    int m_tapCacheBlurIndex = 0;
    int m_tapCacheShutterSamples = 0;
    std::string m_resourceError;  // the first GPU resource failure, for the GUI side
    bool m_warnedOverBudget = false;
    QRectF m_canvasRegion{0, 0, 1, 1};
    QSizeF m_itemSize;
    QSize m_documentSize{1920, 1080};
    bool m_alphaDisplay = false;
    bool m_transparencyGrid = false;
    bool m_transparentCanvas = false;
    bool m_lastFrameSettled = false;
    // The scene has a group effect or a backdrop treatment (see render()).
    bool m_sceneNeedsFullCanvas = false;
    double m_fullCanvasFrameTime = -1;
    std::uint64_t m_fullCanvasRevision = 0;
    QSize m_wantedCanvas{1920, 1080};
    double m_fps = 30.0;
    bool m_playing = false;
    bool m_canvasDrawn = false;  // the canvas holds a composited picture
    bool m_hasCompletedCanvas = false;

    // Stills: a read-back of the canvas, requested in synchronize().
    bool m_captureWanted = false;
    bool m_captureImmediate = false;
    quint64 m_captureRequest = 0;
    quint64 m_capturedRequest = 0;
    double m_capturedTimeMs = 0.0;
    bool m_captureInFlight = false;
    QRhiReadbackResult m_readback;
    // Guards m_captured, m_capturedTimeMs, m_capturedRequest, and m_captureInFlight.
    std::mutex m_captureMutex;
    QImage m_captured;
    bool m_waitingForFrames = false;  // a still is pending on decode

    long long m_frame = 0;
    qint64 m_steadyOriginNs;  // steady_clock at m_clock start, so stats share one clock
    QElapsedTimer m_clock;
    qint64 m_lastRenderNs = -1;
    bool m_collectStats = false;
    std::vector<FrameStat> m_pendingStats;
};

PreviewCompositor::PreviewCompositor(QQuickItem* parent, std::shared_ptr<nt::FrameCache> cache)
    : QQuickRhiItem(parent), m_cache(std::move(cache)) {}

PreviewCompositor::PreviewCompositor(QQuickItem* parent) : PreviewCompositor(parent, {}) {
    attachWindowCache(window());
    m_windowCacheConnection = connect(this, &QQuickItem::windowChanged, this, &PreviewCompositor::attachWindowCache);
}

void PreviewCompositor::attachWindowCache(QQuickWindow* window) {
    m_cache.reset();
    if (!window) return;
    constexpr auto property = "_nt_frameCache";
    struct WindowCache {
        std::weak_ptr<nt::FrameCache> cache;
        QMetaObject::Connection invalidated;
    };
    auto binding = window->property(property).value<WindowCache>();
    m_cache = binding.cache.lock();
    if (!m_cache) {
        disconnect(binding.invalidated);
        m_cache = std::make_shared<nt::FrameCache>();
        binding.cache = m_cache;
        binding.invalidated = connect(window, &QQuickWindow::sceneGraphInvalidated, window, [weak = binding.cache] {
            if (auto cache = weak.lock()) cache->clear();
        }, Qt::DirectConnection);
        window->setProperty(property, QVariant::fromValue(binding));
    }
}

PreviewCompositor::~PreviewCompositor() {
    // QQuickItem can emit windowChanged while its base destructor detaches the item.
    disconnect(m_windowCacheConnection);
}

void PreviewCompositor::setCanvasRegion(const QRectF& region) {
    if (!std::isfinite(region.x()) || !std::isfinite(region.y()) ||
        !std::isfinite(region.width()) || !std::isfinite(region.height()) ||
        region.width() <= 0 || region.height() <= 0 || region == m_canvasRegion) {
        return;
    }
    m_canvasRegion = region;
    emit canvasRegionChanged();
    update();
}

void PreviewCompositor::setPlaybackResolution(int denominator) {
    if ((denominator != 1 && denominator != 2 && denominator != 4 && denominator != 8) ||
        denominator == m_playbackResolution) {
        return;
    }
    m_playbackResolution = denominator;
    emit playbackResolutionChanged();
    update();
}

void PreviewCompositor::setPausedResolution(int denominator) {
    if ((denominator != 1 && denominator != 2 && denominator != 4 && denominator != 8) ||
        denominator == m_pausedResolution) {
        return;
    }
    m_pausedResolution = denominator;
    emit pausedResolutionChanged();
    update();
}

void PreviewCompositor::setAlphaDisplay(bool on) {
    if (on == m_alphaDisplay) { return; }
    m_alphaDisplay = on;
    emit alphaDisplayChanged();
    update();
}

void PreviewCompositor::setTransparencyGrid(bool on) {
    if (on == m_transparencyGrid) { return; }
    m_transparencyGrid = on;
    emit transparencyGridChanged();
    update();
}

void PreviewCompositor::setTimeline(TimelineSource* timeline) {
    if (timeline == m_timeline) {
        return;
    }
    if (m_timeline) {
        disconnect(m_timeline, nullptr, this, nullptr);
    }
    m_timeline = timeline;
    if (m_timeline) {
        // TimelineModel forwards timelineChanged, which follows every clipsChanged, and
        // previewChanged, which covers transient steps.
        connect(m_timeline, &TimelineSource::sourceChanged, this, &PreviewCompositor::timelineEdited);
        connect(m_timeline, &QObject::destroyed, this, &PreviewCompositor::timelineReplaced);
    }
    timelineReplaced();
}

void PreviewCompositor::timelineReplaced() {
    m_renderState = m_timeline ? m_timeline->renderState() : TimelineSource::RenderState{};
    ++m_sourceSerial;
    ++m_visualRevision;
    emit timelineChanged();
    update();
}

namespace {
// Each `visual*` copy clears the fields that only the mix, the header or the
// track list reads, both as a member and as an `extras` key (a value that
// failed to decode). Equal copies paint the same frame. A difference in any
// other field counts as visual, so an unknown field costs one repaint and never
// a stale frame. The copies share their lists and boxes, so no JSON is encoded.
void dropExtras(QJsonObject& extras, std::initializer_list<const char*> keys) {
    if (extras.isEmpty()) { return; }
    for (const char* key : keys) { extras.remove(QLatin1String(key)); }
}
nt::schema::Document visualHeader(nt::schema::Document d) {
    using Field = nt::schema::Document::Field;
    d.tracks = {};
    d.clips = {};
    d.markers = {};
    d.editCold([](auto& cold) {
        cold.name = {};
        cold.durationMs = 0;
        cold.tempo.reset();
    });
    for (const Field field : {Field::Name, Field::DurationMs, Field::Tracks, Field::Clips, Field::Markers}) { d.setOmitted(field); }
    d.master.reset();
    dropExtras(d.extras, {"clips", "tracks", "markers", "master", "tempo", "name", "durationMs"});
    return d;
}
nt::schema::TimelineTrack visualTrack(nt::schema::TimelineTrack t, bool sound) {
    t.name = {};
    t.locked = false;
    t.setOmitted(nt::schema::TimelineTrack::Field::Name);
    t.setOmitted(nt::schema::TimelineTrack::Field::Locked);
    t.muted.reset();
    t.solo.reset();
    t.volumeDb.reset();
    t.pan.reset();
    t.heightPx.reset();
    t.instrument.reset();
    t.chords.reset();
    dropExtras(t.extras, {"muted", "solo", "volumeDb", "pan", "locked", "name", "heightPx", "instrument", "chords"});
    if (sound) {
        t.automation.reset();
        t.automationMode.reset();
        dropExtras(t.extras, {"automation", "automationMode"});
    }
    return t;
}
nt::schema::TimelineClip visualClip(nt::schema::TimelineClip c) {
    c.editCold([](auto& cold) {
        cold.name = {};
        cold.muted.reset();
        cold.linkId.reset();
        cold.audioRole.reset();
    });
    c.setOmitted(nt::schema::TimelineClip::Field::Name);
    c.volumeDb.reset();
    c.audioEffects.reset();
    dropExtras(c.extras, {"volumeDb", "muted", "name", "audioPath", "linkId", "audioEffects", "audioRole"});
    return c;
}
bool audioOnlyClip(const nt::Timeline& t, const nt::Clip& c) {
    if (c.mediaType == nt::MediaType::Audio || c.mediaType == nt::MediaType::Midi) { return true; }
    const nt::Track* track = t.findTrack(c.trackId);
    return track && (track->type == nt::TrackType::Audio || track->type == nt::TrackType::Midi ||
                     track->type == nt::TrackType::Chord);
}
// True when no frame can differ: only audio clips, mix fields, names or markers changed.
bool sameVisualContent(const nt::Timeline& a, const nt::Timeline& b) {
    if (a.width != b.width || a.height != b.height || a.fps != b.fps || a.matteClipId != b.matteClipId ||
        a.matteEffectId != b.matteEffectId || a.tracks.size() != b.tracks.size()) { return false; }
    if (a.root != b.root && visualHeader(a.document()) != visualHeader(b.document())) { return false; }
    for (std::size_t i = 0; i < a.tracks.size(); ++i) {
        if (a.tracks[i].id != b.tracks[i].id) { return false; }
        const auto& x = a.tracks[i].node.get();
        const auto& y = b.tracks[i].node.get();
        if (&x == &y) { continue; }
        const bool sound=a.tracks[i].type==nt::TrackType::Audio || a.tracks[i].type==nt::TrackType::Midi || a.tracks[i].type==nt::TrackType::Chord;
        if (visualTrack(x, sound) != visualTrack(y, sound)) { return false; }
    }
    std::size_t i = 0, j = 0;
    for (;;) {
        while (i < a.clips.size() && audioOnlyClip(a, a.clips[i])) { ++i; }
        while (j < b.clips.size() && audioOnlyClip(b, b.clips[j])) { ++j; }
        if (i == a.clips.size() || j == b.clips.size()) { return i == a.clips.size() && j == b.clips.size(); }
        const nt::Clip& x = a.clips[i++];
        const nt::Clip& y = b.clips[j++];
        if (x.id != y.id || x.mediaPath != y.mediaPath || x.generatedMattePath != y.generatedMattePath ||
            (&x.node.get() != &y.node.get() && visualClip(x.node.get()) != visualClip(y.node.get()))) {
            return false;
        }
    }
}
}  // namespace

void PreviewCompositor::timelineEdited() {
    if (!m_timeline) { return; }
    auto next = m_timeline->renderState();
    const bool samePicture = m_renderState.snapshot && next.snapshot &&
        next.generation == m_renderState.generation && next.mediaLeases == m_renderState.mediaLeases &&
        sameVisualContent(*m_renderState.snapshot, *next.snapshot);
    m_renderState = std::move(next);
    if (samePicture) {
        return;
    }
    ++m_visualRevision;
    ++m_visualEdits;
    update();
}

void PreviewCompositor::setClock(PlaybackClock* clock) {
    if (clock == m_clock) {
        return;
    }
    if (m_clock) {
        disconnect(m_clock, nullptr, this, nullptr);
    }
    m_clock = clock;
    if (m_clock) {
        // A seek while paused needs one new frame. While playing, the
        // renderer requests the next frame itself.
        connect(m_clock, &PlaybackClock::timeChanged, this, &QQuickItem::update);
        connect(m_clock, &PlaybackClock::playingChanged, this, &QQuickItem::update);
    }
    emit clockChanged();
    update();
}

QQuickRhiItemRenderer* PreviewCompositor::createRenderer() {
    // Qt takes ownership of the renderer.
    return std::make_unique<PreviewCompositorRenderer>(m_cache).release();
}

void PreviewCompositorRenderer::initialize(QRhiCommandBuffer*) {
    const auto role = nt::scopedThreadRole(nodetool::ThreadRole::Render);
    if (m_rhi != rhi()) {
        // New QRhi (first run, or a device change): drain in-flight GPU work
        // and readbacks on the old device before tearing down its resources.
        if (m_rhi) {
            m_rhi->finish();
            std::lock_guard lock(m_captureMutex);
            m_captureInFlight = false;
        }
        m_readback = QRhiReadbackResult();
        for (auto& [key, entry] : m_sources) { retireSource(entry); }
        m_sources.clear();
        m_backdropStages.clear();
        m_effectStages.clear();
        m_blendHandlers.clear();
        m_matteStage.reset();
        m_pool.clear();  // stop old decoders before retiring their frames
        m_surfaces.clear();
        m_retire.clear();
        m_interop.reset();
        m_layerPipeline.reset();
        m_blitPipeline.reset();
        m_presentationPipeline.reset();
        m_monitorPipeline.reset();
        m_blitSrb.reset();
        m_blitUbuf.reset();
        m_canvasRt.reset();
        m_canvasRp.reset();
        m_canvas.reset();
        m_canvasSize = {};
        m_vbuf.reset();
        m_sampler.reset();
        m_vbufUploaded = false;
        m_rhi = rhi();
        m_backdropStages = nt::registeredBackdropStages();
        m_effectStages = nt::registeredEffectStages();
        m_blendHandlers = nt::registeredBlendHandlers();
        m_matteStage = nt::registeredMatteStage();
    }
    if (!m_interop) {
        m_interop = nt::hw::PlatformInterop::create(m_rhi);
#if NT_HW_D3D11VA
        m_pool.setDevice(m_interop ? m_interop->device() : nullptr);
#endif
    }
    if (!m_vbuf) {
        m_vs = loadShader(QStringLiteral(":/shaders/composite.vert.qsb"));
        m_fs = loadShader(QStringLiteral(":/shaders/composite.frag.qsb"));
        m_vbuf.reset(m_rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, sizeof(kQuad)));
        if (!m_vbuf->create()) qFatal("vertex buffer create failed");
        m_sampler.reset(m_rhi->newSampler(QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
                                          QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
        if (!m_sampler->create()) qFatal("sampler create failed");
        m_blitUbuf.reset(m_rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(LayerUniforms)));
        if (!m_blitUbuf->create()) qFatal("uniform buffer create failed");
    }
    // The item's render target changes on resize; its pass descriptor stays
    // compatible, so the blit pipeline survives.
}

void PreviewCompositorRenderer::synchronize(QQuickRhiItem* rhiItem) {
    const auto role = nt::scopedThreadRole(nodetool::ThreadRole::Render);
    auto* item = static_cast<PreviewCompositor*>(rhiItem);
#ifdef NT_SCENE_PRECISION_TEST
    m_workingObserver = item->workingObserver;
#endif
    m_canvasRegion = item->m_canvasRegion;
    m_itemSize = item->size();
    item->m_lastCanvasSize = m_canvasSize;
    item->m_frameSettled = m_lastFrameSettled;
    const bool workingFormatChanged = m_workingFormat != item->m_workingFormat;
    m_workingFormat = item->m_workingFormat;
    item->m_monitorPipelineCreated = bool(m_monitorPipeline);
    // Hand the frames rendered since the last sync to the GUI side.
    item->m_framesRendered = m_frame;
    if (item->m_collectStats) {
        item->m_stats.insert(item->m_stats.end(), m_pendingStats.begin(), m_pendingStats.end());
    }
    m_pendingStats.clear();
    m_collectStats = item->m_collectStats;
    item->m_openDecoders = m_pool.openDecoders();
    if (!m_resourceError.empty() && item->m_renderError.isEmpty()) {
        item->m_renderError = QString::fromStdString(m_resourceError);
    }
    item->m_liveFrameRefs = nt::hw::FrameRef::live();
    item->m_renderThread = nt::cpu::currentThread();  // synchronize() runs on the render thread
    item->m_renderThreadQos = nt::cpu::currentThreadQos();
    {
        const long long version = m_pool.reportVersion();
        if (version != item->m_mediaReportVersion) {
            item->m_mediaReportVersion = version;
            item->m_mediaReport.clear();
            for (const auto& r : m_pool.report()) {
                item->m_mediaReport.push_back({QString::fromStdString(r.clipId), QString::fromStdString(r.mediaPath),
                                               r.ok, QString::fromStdString(r.reason),
                                               QString::fromStdString(r.decoder), QString::fromStdString(r.fallback)});
            }
        }
    }
    if (item->m_captureRequested) {
        m_captureWanted = true;
        m_captureImmediate = item->m_captureImmediate;
        m_captureRequest = item->m_captureRequest;
        item->m_captureRequested = false;
    }
    {
        std::lock_guard lock(m_captureMutex);
        if (!m_captured.isNull()) {
            if (m_capturedRequest == item->m_captureRequest) {
                item->m_capture = m_captured;
                item->m_captureTimeMs = m_capturedTimeMs;
            }
            m_captured = QImage();
        }
    }

    m_playing = false;
    const auto& next = item->m_renderState;
    const bool leasesChanged = m_renderState.mediaLeases != next.mediaLeases;
    const bool sourceChanged = m_sourceSerial != item->m_sourceSerial ||
                               m_renderState.generation != next.generation || leasesChanged;
    if (sourceChanged) {
        for (auto it = m_sources.begin(); it != m_sources.end();) {
            if (it->second.registered) {
                retireSource(it->second);
                it = m_sources.erase(it);
            } else {
                ++it;
            }
        }
    }
    if (leasesChanged) {
        // Retiring decoders keep their own pins through their last file read.
        m_pool.clear();
    }
    m_sourceSerial = item->m_sourceSerial;
    m_renderState = next;

    // A source without a document draws nothing.
    if (!m_renderState.snapshot) {
        m_adjustments.clear();
        m_layers.clear();
        m_evaluatedClips.clear();
        m_precomposites.clear();
        m_tapCacheValid = false;
        m_tapTimes.clear();
        m_blurFrameTime = -1;
        m_blurRevision = 0;
        m_blurIndex = 0;
        m_blurComplete = false;
        m_previousValid = false;
        return;
    }
    m_documentSize = QSize(m_renderState.snapshot->width, m_renderState.snapshot->height);
    m_fps = m_renderState.snapshot->fps;
    const double clockTime = item->m_clock ? item->m_clock->currentTimeMs() : 0.0;
    m_playing = item->m_clock && item->m_clock->playing();
    const bool capturePending = m_captureWanted || m_captureInFlight;
    const int denominator = capturePending || m_sceneNeedsFullCanvas ? 1 : m_playing ? item->m_playbackResolution : item->m_pausedResolution;
    m_wantedCanvas = QSize(std::max(1, qRound(double(m_documentSize.width()) / denominator)),
                           std::max(1, qRound(double(m_documentSize.height()) / denominator)));
    m_alphaDisplay = item->m_alphaDisplay && !capturePending;
    m_transparencyGrid = item->m_transparencyGrid && !capturePending;
    const bool transparentCanvas = m_alphaDisplay || m_transparencyGrid;
    const bool clearChanged = transparentCanvas != m_transparentCanvas;
    m_transparentCanvas = transparentCanvas;
    // The canvas holds the other clear's pixels, so a held frame must not reuse it.
    if (clearChanged) { m_previousValid = false; m_hasCompletedCanvas = false; m_canvasDrawn = false; }
    const auto seekSerial = item->m_clock ? item->m_clock->seekSerial() : 0;
    if (m_workingFormat == nt::WorkingFormat::Rgba16F &&
        (sourceChanged || workingFormatChanged || seekSerial != m_blurSeekSerial)) {
        m_previousValid = false;
        m_hasCompletedCanvas = false;
        m_canvasDrawn = false;
        m_blurFrameTime = -1;
        m_blurComplete = false;
    }
    const double rate = item->m_clock ? item->m_clock->rate() : 1;
    const double frameMs = m_fps > 0 ? 1000.0 / m_fps : 1000.0 / 30.0;
    const bool transportChanged = seekSerial != m_blurSeekSerial || m_playing != m_blurPlaying || rate != m_blurRate;
    const bool nextTime = clockTime != m_blurFrameTime && (!m_playing || m_blurComplete || m_tapTimes.size() <= 1);
    if (workingFormatChanged || (sourceChanged && m_workingFormat == nt::WorkingFormat::Rgba16F) || clearChanged || transportChanged || nextTime || m_blurRevision != item->m_visualRevision || m_canvasSize != m_wantedCanvas) {
        m_blurFrameTime = clockTime;
        m_blurRevision = item->m_visualRevision;
        m_blurSeekSerial = seekSerial;
        m_blurPlaying = m_playing;
        m_blurRate = rate;
        m_blurIndex = 0;
        m_blurComplete = false;
        m_shutter = nt::resolveFrameShutter(*m_renderState.snapshot, m_blurFrameTime, frameMs);
        m_tapTimes = nt::motion::shutterTimes(m_blurFrameTime, frameMs, m_shutter);
    }
    m_timeMs = m_blurFrameTime;
    const double nextTapTimeMs = m_tapTimes[static_cast<size_t>(m_blurIndex)];
    const std::uint64_t hooksVersion = nt::sceneHooksVersion();
    const bool tapUnchanged = m_tapCacheValid &&
                              m_tapCacheSnapshot == m_renderState.snapshot.get() &&
                              m_tapCacheSourceSerial == m_sourceSerial &&
                              m_tapCacheGeneration == m_renderState.generation &&
                              m_tapCacheRevision == m_blurRevision &&
                              m_tapCacheHooksVersion == hooksVersion &&
                              m_tapCacheTapTimeMs == nextTapTimeMs &&
                              m_tapCacheTimeMs == m_timeMs &&
                              m_tapCacheBlurIndex == m_blurIndex &&
                              m_tapCacheShutterSamples == m_shutter.samples;
    if (!tapUnchanged) {
        evaluateTap();
    }
}

void PreviewCompositorRenderer::evaluateTap() {
    m_tapTimeMs = m_tapTimes[static_cast<size_t>(m_blurIndex)];
    const std::uint64_t hooksVersion = nt::sceneHooksVersion();
    nt::SceneFrame scene = nt::evaluateSceneTap(*m_renderState.snapshot, m_tapTimeMs, m_timeMs, m_blurIndex, m_shutter.samples);
    m_adjustments = std::move(scene.adjustments);
    m_layers = std::move(scene.layers);
    m_evaluatedClips = std::move(scene.evaluatedClips);
    m_precomposites = std::move(scene.precomposites);
    m_tapCacheValid = true;
    m_tapCacheSnapshot = m_renderState.snapshot.get();
    m_tapCacheSourceSerial = m_sourceSerial;
    m_tapCacheGeneration = m_renderState.generation;
    m_tapCacheRevision = m_blurRevision;
    m_tapCacheHooksVersion = hooksVersion;
    m_tapCacheTapTimeMs = m_tapTimeMs;
    m_tapCacheTimeMs = m_timeMs;
    m_tapCacheBlurIndex = m_blurIndex;
    m_tapCacheShutterSamples = m_shutter.samples;
}

// Group effects and backdrop treatments take sizes in document pixels and work on canvas-sized
// surfaces, so a reduced canvas would change their look. A scene with one composites at full size.
// One shutter sample can have the stage and the next not, so the decision holds for the whole frame.
bool PreviewCompositorRenderer::decideCanvas() {
    const bool stageNow =
        std::ranges::any_of(m_precomposites, [this](const auto& group) {
            return std::ranges::any_of(m_effectStages, [&](const auto& stage) { return stage->applies(group.ext); });
        }) ||
        std::ranges::any_of(m_adjustments, [this](const auto& adjustment) {
            return std::ranges::any_of(m_backdropStages, [&](const auto& stage) { return stage->applies(adjustment.ext); });
        });
    const bool sameFrame = m_sceneNeedsFullCanvas && m_tapTimes.size() > 1 && m_fullCanvasFrameTime == m_blurFrameTime &&
                           m_fullCanvasRevision == m_blurRevision;
    const bool needsFull = stageNow || sameFrame;
    const bool changed = needsFull != m_sceneNeedsFullCanvas;
    m_sceneNeedsFullCanvas = needsFull;
    m_fullCanvasFrameTime = m_blurFrameTime;
    m_fullCanvasRevision = m_blurRevision;
    if (needsFull && m_wantedCanvas != m_documentSize) {
        m_wantedCanvas = m_documentSize;
        if (m_canvasSize != m_wantedCanvas && m_tapTimes.size() > 1 && m_renderState.snapshot) {
            // The accumulation restarts on the new surfaces, from its first sample.
            m_blurIndex = 0;
            m_blurComplete = false;
            evaluateTap();
        }
    }
    return changed;
}

std::unique_ptr<QRhiGraphicsPipeline> PreviewCompositorRenderer::makePipeline(QRhiRenderPassDescriptor* rp,
                                                                              bool blend, bool fallible,
                                                                              const QShader* fragment) {
    std::unique_ptr<QRhiGraphicsPipeline> ps(m_rhi->newGraphicsPipeline());
    if (blend) {
        // Premultiplied alpha "over".
        QRhiGraphicsPipeline::TargetBlend b;
        b.enable = true;
        b.srcColor = QRhiGraphicsPipeline::One;
        b.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
        b.srcAlpha = QRhiGraphicsPipeline::One;
        b.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
        ps->setTargetBlends({b});
    }
    ps->setTopology(QRhiGraphicsPipeline::TriangleStrip);
    ps->setShaderStages({{QRhiShaderStage::Vertex, m_vs}, {QRhiShaderStage::Fragment, fragment ? *fragment : m_fs}});
    QRhiVertexInputLayout layout;
    layout.setBindings({{4 * sizeof(float)}});
    layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float2, 0},
                          {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)}});
    ps->setVertexInputLayout(layout);
    ps->setShaderResourceBindings(m_blitSrb.get());  // layout only; same bindings for every layer
    ps->setRenderPassDescriptor(rp);
    if (!ps->create()) {
        if (fallible) return {};
        qFatal("pipeline create failed");
    }
    return ps;
}

void PreviewCompositorRenderer::ensureCanvas() {
    if (m_canvas && m_canvasSize == m_wantedCanvas && m_canvas->format() == workingTextureFormat()) {
        return;
    }
    m_previousSrb.reset(); m_previousRt.reset(); m_previousCanvas.reset(); m_previousValid = false; m_blurFailed = false;
    m_blurPipeline.reset(); m_blurResolvePipeline.reset(); m_blurSrb.reset(); m_foldSrb.reset();
    m_blurClearRt.reset(); m_blurLoadRt.reset(); m_blurRp.reset(); m_blurLoadRp.reset();
    m_blurTexture.reset(); m_blurUbuf.reset(); m_foldUbuf.reset();
    m_surfaces.clear();  // their targets use the canvas's pass descriptor
    m_layerPipeline.reset();
    m_canvasRt.reset();
    m_canvasRp.reset();
    m_canvasSize = m_wantedCanvas;
    // UsedAsTransferSource: stills read the canvas back (QRhi requires the flag).
    m_canvas.reset(m_rhi->newTexture(workingTextureFormat(), m_canvasSize, 1,
                                     QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!m_canvas->create()) qFatal("canvas texture create failed");
    m_canvasRt.reset(m_rhi->newTextureRenderTarget({m_canvas.get()}));
    m_canvasRp.reset(m_canvasRt->newCompatibleRenderPassDescriptor());
    m_canvasRt->setRenderPassDescriptor(m_canvasRp.get());
    if (!m_canvasRt->create()) qFatal("canvas render target create failed");

    // The blit samples the canvas, so its bindings follow the canvas texture.
    m_blitSrb.reset(m_rhi->newShaderResourceBindings());
    m_blitSrb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::VertexStage |
                                                        QRhiShaderResourceBinding::FragmentStage,
                                                 m_blitUbuf.get()),
        QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, m_canvas.get(),
                                                  m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, m_canvas.get(),
                                                  m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, m_canvas.get(),
                                                  m_sampler.get()),
    });
    if (!m_blitSrb->create()) qFatal("canvas bindings create failed");
    m_canvasDrawn = false;
    m_hasCompletedCanvas = false;
    m_layerPipeline = makePipeline(m_canvasRp.get(), true);
}

std::unique_ptr<PreviewCompositorRenderer::Surface> PreviewCompositorRenderer::makeSurface(QSize size) {
    // Test seam: every surface allocation fails (scripts/check-group-surfaces.mjs).
    static const bool failForTest = qEnvironmentVariableIsSet("NT_TEST_FAIL_SURFACES");
    if (failForTest) return nullptr;
    auto s = std::make_unique<Surface>();
    s->retire = &m_retire;
    s->frame = &m_frame;
    s->texture.reset(m_rhi->newTexture(workingTextureFormat(), size, 1,
                                     QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!s->texture->create()) return nullptr;
    s->rt.reset(m_rhi->newTextureRenderTarget({s->texture.get()}));
    // The canvas's pass descriptor: same single working-format attachment, so the
    // layer pipeline draws into a surface as into the canvas.
    s->rt->setRenderPassDescriptor(m_canvasRp.get());
    if (!s->rt->create()) return nullptr;
    s->ubuf.reset(m_rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(LayerUniforms)));
    if (!s->ubuf->create()) return nullptr;
    s->srb.reset(m_rhi->newShaderResourceBindings());
    const auto stages = QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage;
    s->srb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, stages, s->ubuf.get()),
        QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, s->texture.get(),
                                                  m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, s->texture.get(),
                                                  m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, s->texture.get(),
                                                  m_sampler.get()),
    });
    if (!s->srb->create()) return nullptr;
    return s;
}

void PreviewCompositorRenderer::ensureBlitPipeline() {
    if (m_workingFormat == nt::WorkingFormat::Rgba16F && !m_presentationPipeline) {
        const auto shader = loadShader(QStringLiteral(":/shaders/monitorview.frag.qsb"));
        m_presentationPipeline = makePipeline(renderTarget()->renderPassDescriptor(), false, false, &shader);
    }
    if ((m_alphaDisplay || m_transparencyGrid) && !m_monitorPipeline) {
        const auto shader = loadShader(QStringLiteral(":/shaders/monitorview.frag.qsb"));
        m_monitorPipeline = makePipeline(renderTarget()->renderPassDescriptor(), false, false, &shader);
    }
    if (!m_blitPipeline) {
        m_blitPipeline = makePipeline(renderTarget()->renderPassDescriptor(), false);
    }
}

bool PreviewCompositorRenderer::ensureBlur() {
    if (m_blurFailed) return false;
    if (m_blurTexture) return true;
    const auto fail = [&](const char* reason) {
        m_blurFailed = true;
        if (m_resourceError.empty()) {
            m_resourceError = reason;
            std::fprintf(stderr, "error: %s\n", reason);
        }
        return false;
    };
    if (qEnvironmentVariableIsSet("NT_TEST_FAIL_BLUR")) return fail("cannot allocate motion blur resources");
    m_blurTexture.reset(m_rhi->newTexture(QRhiTexture::RGBA16F, m_canvasSize, 1, QRhiTexture::RenderTarget));
    if (!m_blurTexture->create()) return fail("cannot create motion blur texture");
    m_blurClearRt.reset(m_rhi->newTextureRenderTarget({m_blurTexture.get()}));
    m_blurRp.reset(m_blurClearRt->newCompatibleRenderPassDescriptor());
    m_blurClearRt->setRenderPassDescriptor(m_blurRp.get());
    if (!m_blurClearRt->create()) return fail("cannot create motion blur target");
    m_blurLoadRt.reset(m_rhi->newTextureRenderTarget({m_blurTexture.get()}, QRhiTextureRenderTarget::PreserveColorContents));
    m_blurLoadRp.reset(m_blurLoadRt->newCompatibleRenderPassDescriptor());
    m_blurLoadRt->setRenderPassDescriptor(m_blurLoadRp.get());
    if (!m_blurLoadRt->create()) return fail("cannot create motion blur preserve target");
    m_blurUbuf.reset(m_rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(LayerUniforms)));
    if (!m_blurUbuf->create()) return fail("cannot create motion blur uniforms");
    m_blurSrb.reset(m_rhi->newShaderResourceBindings());
    const auto stages = QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage;
    m_blurSrb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, stages, m_blurUbuf.get()),
        QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, m_blurTexture.get(), m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, m_blurTexture.get(), m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, m_blurTexture.get(), m_sampler.get()),
    });
    if (!m_blurSrb->create()) return fail("cannot create motion blur bindings");
    m_foldUbuf.reset(m_rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(LayerUniforms)));
    if (!m_foldUbuf->create()) return fail("cannot create motion blur fold uniforms");
    m_foldSrb.reset(m_rhi->newShaderResourceBindings());
    m_foldSrb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, stages, m_foldUbuf.get()),
        QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, m_canvas.get(), m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, m_canvas.get(), m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, m_canvas.get(), m_sampler.get()),
    });
    if (!m_foldSrb->create()) return fail("cannot create motion blur fold bindings");
    m_previousCanvas.reset(m_rhi->newTexture(workingTextureFormat(), m_canvasSize, 1, QRhiTexture::RenderTarget));
    if (!m_previousCanvas->create()) return fail("cannot create previous canvas texture");
    m_previousRt.reset(m_rhi->newTextureRenderTarget({m_previousCanvas.get()}));
    m_previousRt->setRenderPassDescriptor(m_canvasRp.get());
    if (!m_previousRt->create()) return fail("cannot create previous canvas target");
    m_previousSrb.reset(m_rhi->newShaderResourceBindings());
    m_previousSrb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, stages, m_blitUbuf.get()),
        QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, m_previousCanvas.get(), m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, m_previousCanvas.get(), m_sampler.get()),
        QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, m_previousCanvas.get(), m_sampler.get()),
    });
    if (!m_previousSrb->create()) return fail("cannot create previous canvas bindings");
    m_blurPipeline.reset(m_rhi->newGraphicsPipeline());
    QRhiGraphicsPipeline::TargetBlend blend;
    blend.enable = true;
    blend.srcColor = QRhiGraphicsPipeline::One; blend.dstColor = QRhiGraphicsPipeline::One;
    blend.srcAlpha = QRhiGraphicsPipeline::One; blend.dstAlpha = QRhiGraphicsPipeline::One;
    m_blurPipeline->setTargetBlends({blend});
    m_blurPipeline->setTopology(QRhiGraphicsPipeline::TriangleStrip);
    m_blurPipeline->setShaderStages({{QRhiShaderStage::Vertex, m_vs}, {QRhiShaderStage::Fragment, m_fs}});
    QRhiVertexInputLayout layout;
    layout.setBindings({{4 * sizeof(float)}});
    layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float2, 0}, {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)}});
    m_blurPipeline->setVertexInputLayout(layout);
    m_blurPipeline->setShaderResourceBindings(m_blitSrb.get());
    m_blurPipeline->setRenderPassDescriptor(m_blurRp.get());
    if (!m_blurPipeline->create()) return fail("cannot create motion blur pipeline");
    m_blurResolvePipeline = makePipeline(m_canvasRp.get(), false, true);
    if (!m_blurResolvePipeline) return fail("cannot create motion blur resolve pipeline");
    return true;
}

void PreviewCompositorRenderer::foldBlur(QRhiCommandBuffer* cb, float weight, bool first) {
    LayerUniforms u{};
    writeMatrix(u, m_rhi->clipSpaceCorrMatrix());
    u.opacity = weight;
    u.flipV = m_rhi->isYUpInFramebuffer() ? 1.0f : 0.0f;
    auto* updates = m_rhi->nextResourceUpdateBatch();
    updates->updateDynamicBuffer(m_foldUbuf.get(), 0, sizeof(u), &u);
    cb->beginPass(first ? m_blurClearRt.get() : m_blurLoadRt.get(), Qt::transparent, {1.0f, 0}, updates);
    cb->setGraphicsPipeline(m_blurPipeline.get());
    cb->setViewport({0, 0, float(m_canvasSize.width()), float(m_canvasSize.height())});
    cb->setShaderResources(m_foldSrb.get());
    const QRhiCommandBuffer::VertexInput vin(m_vbuf.get(), 0);
    cb->setVertexInput(0, 1, &vin);
    cb->draw(4);
    cb->endPass();
}

void PreviewCompositorRenderer::resolveBlur(QRhiCommandBuffer* cb) {
    LayerUniforms u{};
    writeMatrix(u, m_rhi->clipSpaceCorrMatrix());
    u.opacity = 1;
    u.flipV = m_rhi->isYUpInFramebuffer() ? 1.0f : 0.0f;
    auto* updates = m_rhi->nextResourceUpdateBatch();
    updates->updateDynamicBuffer(m_blurUbuf.get(), 0, sizeof(u), &u);
    cb->beginPass(m_canvasRt.get(), Qt::transparent, {1.0f, 0}, updates);
    cb->setGraphicsPipeline(m_blurResolvePipeline.get());
    cb->setViewport({0, 0, float(m_canvasSize.width()), float(m_canvasSize.height())});
    cb->setShaderResources(m_blurSrb.get());
    const QRhiCommandBuffer::VertexInput vin(m_vbuf.get(), 0);
    cb->setVertexInput(0, 1, &vin);
    cb->draw(4);
    cb->endPass();
}

void PreviewCompositorRenderer::retireSource(SourceEntry& entry) {
    // Entries include bindings, uniforms and owned textures queued by this
    // frame, so keep the entire entry until that command buffer completes.
    m_retire.retire(std::make_shared<SourceEntry>(std::move(entry)), m_frame);
}

PreviewCompositorRenderer::SourceEntry& PreviewCompositorRenderer::entryFor(const nt::ActiveLayer& layer) {
    const auto key = std::pair{layer.clipId, layer.kind};
    auto it = m_sources.find(key);
    const auto registration = nt::registeredLayerSourceFactory(layer.kind);
    if (it != m_sources.end()) {
        if (it->second.factoryToken == registration.token &&
            (it->second.registered || bool(it->second.ownedSource) == layer.mediaPath.empty())) {
            return it->second;
        }
        retireSource(it->second);
        m_sources.erase(it);
    }
    SourceEntry e;
    e.factoryToken = registration.token;
    e.ownedSource = registration.factory ? registration.factory(layer) : nullptr;
    e.registered = bool(e.ownedSource);
    if (!e.ownedSource && layer.mediaPath.empty()) {
        e.ownedSource = std::make_unique<nt::SyntheticSource>(
            QString::fromStdString(layer.label), nt::SyntheticSource::colorForId(QString::fromStdString(layer.clipId)),
            QSize(layer.sourceWidth, layer.sourceHeight), m_fps);
    }
    e.ubuf.reset(m_rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(LayerUniforms)));
    e.ubufOk = e.ubuf->create();
    e.srb.reset(m_rhi->newShaderResourceBindings());
    return m_sources.emplace(key, std::move(e)).first->second;
}

PreviewCompositorRenderer::TapResult PreviewCompositorRenderer::renderSceneTap(QRhiCommandBuffer* cb) {
    QRhiResourceUpdateBatch* updates = m_rhi->nextResourceUpdateBatch();
    if (!m_vbufUploaded) {
        updates->uploadStaticBuffer(m_vbuf.get(), kQuad);
        m_vbufUploaded = true;
    }

    // Matte sources are prepared independently and never enter the draw stack.
    std::vector<std::pair<const nt::ActiveLayer*, bool>> prepare;
    std::set<const nt::ActiveLayer*> matteSources;
    if (m_matteStage) {
        for (const auto& layer : m_layers) {
            if (layer.matte && layer.matte->layer && matteSources.insert(layer.matte->layer.get()).second) {
                prepare.emplace_back(layer.matte->layer.get(), true);
            }
        }
    }
    for (const auto& layer : m_layers) { prepare.emplace_back(&layer, false); }
    std::map<const nt::ActiveLayer*, std::map<std::string, std::pair<std::string,double>>> requestedSources;
    const auto providers = nt::registeredSecondSourceProviders();
    if (m_renderState.snapshot) {
        if (m_evaluatedClips.empty() && providers.empty() && matteSources.empty()) {
            std::set<std::string> requiredIds;
            for (const auto& prepared : prepare) { requiredIds.insert(prepared.first->clipId); }
            m_pool.update(*m_renderState.snapshot, m_tapTimeMs, requiredIds, m_renderState.mediaLeases);
        } else {
            std::optional<nt::Timeline> poolTimeline;
            const auto writableTimeline = [&]() -> nt::Timeline& {
                if (!poolTimeline) { poolTimeline = *m_renderState.snapshot; }
                return *poolTimeline;
            };
            std::map<std::string, const nt::Clip*> clips;
            std::set<std::string> usedIds;
            std::set<std::string> requiredIds;
            for (const auto& clip : m_renderState.snapshot->clips) {
                clips.emplace(clip.id, &clip);
                usedIds.insert(clip.id);
            }
            for (const auto& clip : m_evaluatedClips) {
                clips.insert_or_assign(clip.id, &clip);
            }
            for (const auto& prepared : prepare) {
                requiredIds.insert(prepared.first->clipId);
                const auto clip = clips.find(prepared.first->clipId);
                if (clip != clips.end() && usedIds.insert(clip->first).second) {
                    writableTimeline().clips.push_back(*clip->second);
                }
            }
            if (!providers.empty() || !matteSources.empty()) {
                std::map<std::pair<std::string, std::string>, std::string> derivedIds;
                for (const auto& [layer, matteSource] : prepare) {
                    const auto found = clips.find(layer->clipId);
                    if (found == clips.end()) { continue; }
                    const auto& clip = *found->second;
                    if (matteSource && clip.hidden && !layer->mediaPath.empty() && !entryFor(*layer).ownedSource) {
                        auto& copy = writableTimeline();
                        for (auto& candidate : copy.clips) {
                            if (candidate.id == clip.id) { candidate.hidden = false; break; }
                        }
                    }
                    std::map<std::string, nt::SecondSourceRequest> requests;
                    for (const auto& provider : providers) {
                        for (auto& request : provider(*layer, clip)) {
                            requests[request.key] = std::move(request);
                        }
                    }
                    for (const auto& [key, request] : requests) {
                        const auto identity = std::pair{clip.id, key};
                        auto [id, inserted] = derivedIds.try_emplace(identity);
                        if (inserted) {
                            // Check both document and derived ids, including unusual
                            // document ids containing the separator. Never alias a clip.
                            id->second = clip.id + '\x1f' + key;
                            while (usedIds.contains(id->second)) { id->second += '\x1f'; }
                            usedIds.insert(id->second);
                            auto second = clip;
                            second.id = id->second;
                            if (request.mediaPath == clip.generatedMattePath && clip.media.matte) {
                                second.media.picture = clip.media.matte;
                            } else if (request.mediaPath != clip.mediaPath) {
                                second.media.picture.reset();
                            }
                            second.mediaPath = request.mediaPath;
                            second.pictureLoadState = request.mediaPath.empty()
                                ? nt::MediaLoadState::Unresolved
                                : nt::MediaLoadState::Ready;
                            second.hidden = false;
                            writableTimeline().clips.push_back(std::move(second));
                        }
                        requestedSources[layer][key] = {id->second,request.sourceTimeMs.value_or(layer->sourceTimeMs)};
                        requiredIds.insert(id->second);
                    }
                }
            }
            // No handler/request: pass the original document, with no copy.
            m_pool.update(poolTimeline ? *poolTimeline : *m_renderState.snapshot, m_tapTimeMs, requiredIds,
                          m_renderState.mediaLeases);
        }
    } else {
        m_pool.update(nt::Timeline{}, 0.0);
    }

    if (m_interop) nt::hw::trackCompletion(cb, m_frame);
    // Release hardware frames no command buffer in flight can sample (D11).
    const int framesInFlight = m_rhi->resourceLimit(QRhi::FramesInFlight);
    m_retire.collect(m_frame, framesInFlight);
    if (m_interop) m_interop->flush();
    nt::FrameContext fctx;
    fctx.rhi = m_rhi;
    fctx.cb = cb;
    fctx.updates = updates;
    fctx.frameNumber = m_frame;
    fctx.retire = &m_retire;
    fctx.interop = m_interop.get();
    int cpuCopies = 0;
    // GPU resources this frame could not create: the frame is incomplete,
    // never exact, and the first reason is kept for the stills (F1).
    int resourceFailures = 0;
    const auto resourceFailed = [&](const std::string& what) {
        ++resourceFailures;
        if (m_resourceError.empty()) {
            m_resourceError = what;
            std::fprintf(stderr, "error: %s\n", what.c_str());
        }
    };
    int hardwareLayers = 0;
    const auto planEffects = [&](nt::LayerFrame input, const QJsonObject& ext,
                                 std::vector<EffectPass>& passes, QMargins& totalOutset,
                                 const std::map<std::string, nt::LayerFrame>* sources = nullptr) -> std::optional<nt::LayerFrame> {
        for (const auto& stage : m_effectStages) {
            if (!stage->applies(ext)) { continue; }
            const auto margin = stage->outset(ext, input.size);
            const qint64 width = qint64(input.size.width()) + margin.left() + margin.right();
            const qint64 height = qint64(input.size.height()) + margin.top() + margin.bottom();
            if (margin.left() < 0 || margin.top() < 0 || margin.right() < 0 || margin.bottom() < 0 ||
                width <= 0 || height <= 0 || width > std::numeric_limits<int>::max() ||
                height > std::numeric_limits<int>::max()) {
                resourceFailed("invalid effect outset");
                return {};
            }
            const QSize outputSize{int(width), int(height)};
            auto* output = m_surfaces.acquire(outputSize, m_frame, m_workingFormat);
            if (!output) {
                resourceFailed("cannot allocate an effect surface");
                return {};
            }
            passes.push_back({stage.get(), input, output, ext, sources});
            input.format = workingFrameFormat();
            input.planes = {output->texture.get(), nullptr, nullptr};
            input.flipV = m_rhi->isYUpInFramebuffer();
            input.size = outputSize;
            totalOutset += margin;
        }
        return input;
    };
    const nt::EffectContext effectContext{m_rhi, cb, m_frame, &m_retire, nullptr, m_workingFormat};
    const auto renderEffects = [&](const std::vector<EffectPass>& passes) {
        for (const auto& pass : passes) {
            auto context = effectContext;
            context.sources = pass.sources;
            if (!pass.stage->render(context, pass.input, *pass.output->rt, pass.ext)) {
                resourceFailed("cannot render an effect stage");
            }
        }
    };
    std::vector<EffectPass> layerEffects;
    const auto bindFrame = [&](SourceEntry& e, const nt::LayerFrame& frame, const std::string& clipId) {
        e.lastUsedFrame = m_frame;
        if (!e.ubuf) {
            e.ubuf.reset(m_rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(LayerUniforms)));
            e.ubufOk = e.ubuf->create();
            e.srb.reset(m_rhi->newShaderResourceBindings());
        }
        std::array<QRhiTexture*, 3> planes = frame.planes;
        for (auto& p : planes) {
            if (!p) p = frame.planes[0];  // unused samplers still need a texture
        }
        if (!e.ubufOk) {
            resourceFailed("cannot create the uniform buffer of clip " + clipId);
            return false;
        }
        if (e.bound != planes) {
            e.srb->setBindings({
                QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::VertexStage |
                                                                QRhiShaderResourceBinding::FragmentStage,
                                                         e.ubuf.get()),
                QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, planes[0],
                                                          m_sampler.get()),
                QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, planes[1],
                                                          m_sampler.get()),
                QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, planes[2],
                                                          m_sampler.get()),
            });
            if (!e.srb->create()) {
                e.bound = {};
                resourceFailed("cannot create the bindings of clip " + clipId);
                return false;
            }
            e.bound = planes;
        }
        return true;
    };
    struct TexturePass { Surface* output; QRhiShaderResourceBindings* input; };
    std::vector<TexturePass> sourceConversions;
    std::map<const nt::ActiveLayer*, std::map<std::string, nt::LayerFrame>> secondSources;
    std::map<const nt::ActiveLayer*, QRhiShaderResourceBindings*> matteBindings;
    struct MattePass {
        const nt::ActiveLayer* layer;
        QRhiShaderResourceBindings* layerBindings;
        QRhiShaderResourceBindings* matteBindings;
        Surface* placedLayer;
        Surface* placedMatte;
        Surface* output;
        const std::map<std::string, nt::LayerFrame>* sources;
    };
    std::vector<MattePass> mattePasses;

    const QMatrix4x4 corr = m_rhi->clipSpaceCorrMatrix();
    // One item of a container's stack (D35): a layer or a group surface.
    struct Draw {
        QRhiShaderResourceBindings* srb;
        int z = 0;
        std::optional<int> stackOrder;
        std::string container;  // precomposeGroupId; empty: the frame
        const std::string* blendMode;
        const QJsonObject* ext;
        const nt::SceneAdjustment* adjustment = nullptr;
    };
    std::vector<Draw> draws;
    draws.reserve(m_layers.size());
    int frameError = -1;
    int missing = 0;
    int cutMisses = 0;
    int mediaLayers = 0;
    int missingMedia = 0;
    bool allExact = true;
    const double frameMs = m_fps > 0 ? 1000.0 / m_fps : 1000.0 / 30.0;
    for (const auto& [layerPointer, isMatteSource] : prepare) {
        const nt::ActiveLayer& layer = *layerPointer;
        SourceEntry& e = entryFor(layer);
        e.lastUsedFrame = m_frame;
        nt::LayerSource* source = e.ownedSource ? e.ownedSource.get() : m_pool.sourceFor(layer.clipId);
        if (source) { source->updateLayer(layer); }
        nt::LayerFrame frame =
            source ? source->frameAt(fctx, layer.sourceTimeMs) : nt::LayerFrame{};
        cpuCopies += frame.cpuCopies;
        if (frame.hardware) ++hardwareLayers;
        if (!layer.mediaPath.empty()) ++mediaLayers;
        if (frame.format == nt::LayerFrame::Format::None || !frame.planes[0]) {
            // No frame yet (decoder opening or seeking): the layer is left out.
            ++missing;
            allExact = false;
            if (!layer.mediaPath.empty()) {
                ++missingMedia;
                if (layer.clipTimeMs < frameMs) ++cutMisses;
            }
            continue;
        }
        allExact = allExact && frame.exact;
        if (frame.ptsSec >= 0.0 && !frame.constantRate) {
            // Variable rate: the frame index is not pts x rate. The exact flag
            // says whether the shown frame is the D17 pick; otherwise the
            // picture is at least one frame behind (a lower bound).
            frameError = std::max(frameError, frame.exact ? 0 : 1);
        } else if (frame.ptsSec >= 0.0 && frame.frameRate > 0.0) {
            // Frame error: the shown frame against the D17 pick for this time.
            const double sourceSec = layer.sourceTimeMs / 1000.0;
            const long long expected =
                static_cast<long long>(std::floor((sourceSec + nt::kTimestampEpsilonSec) * frame.frameRate));
            long long expectedClamped = expected;
            if (frame.durationSec > 0.0) {
                const long long last = static_cast<long long>(std::ceil(frame.durationSec * frame.frameRate - 1e-6)) - 1;
                expectedClamped = std::min(expected, std::max(0LL, last));
            }
            const long long shown = std::llround(frame.ptsSec * frame.frameRate);
            const int error = static_cast<int>(std::llabs(expectedClamped - shown));
            frameError = std::max(frameError, error);
            if (error > 2 && qEnvironmentVariableIsSet("NT_DIAG_FRAME_ERROR")) {
                std::fprintf(stderr, "diag: frame %lld clip %s source %.3f s shows %.3f s (error %d, exact %d, hw %d)\n",
                             m_frame, layer.clipId.c_str(), sourceSec, frame.ptsSec, error, frame.exact, frame.hardware);
            }
        }
        const std::map<std::string, nt::LayerFrame>* layerSources = nullptr;
        if (const auto requested = requestedSources.find(&layer); requested != requestedSources.end()) {
            auto& frames = secondSources[&layer];
            bool ready = true;
            for (const auto& [key, request] : requested->second) {
                const auto& [id,sourceTimeMs]=request;
                auto* second = m_pool.sourceFor(id);
                auto sourceFrame = second ? second->frameAt(fctx, sourceTimeMs) : nt::LayerFrame{};
                cpuCopies += sourceFrame.cpuCopies;
                if (sourceFrame.hardware) { ++hardwareLayers; }
                ++mediaLayers;
                if (sourceFrame.format == nt::LayerFrame::Format::None || !sourceFrame.planes[0]) {
                    ++missing; ++missingMedia;
                    allExact = false;
                    ready = false;
                    continue;
                }
                allExact = allExact && sourceFrame.exact;
                if (sourceFrame.format != nt::LayerFrame::Format::Rgba8Premultiplied) {
                    auto* converted = m_surfaces.acquire(sourceFrame.size, m_frame, m_workingFormat);
                    auto& entry = m_sources[std::pair{id, std::string{}}];
                    if (!converted || !bindFrame(entry, sourceFrame, id)) {
                        if (!converted) { resourceFailed("cannot allocate a second-source conversion surface"); }
                        ready = false;
                        continue;
                    }
                    LayerUniforms u{};
                    writeMatrix(u, corr);
                    std::memcpy(u.colorMatrix, sourceFrame.colorMatrix.data(), sizeof(u.colorMatrix));
                    u.opacity = 1.0f;
                    u.flipV = sourceFrame.flipV ? 1.0f : 0.0f;
                    u.mode = modeFor(sourceFrame.format);
                    u.sourceTexelSize[0] = 1.0f / sourceFrame.size.width();
                    u.sourceTexelSize[1] = 1.0f / sourceFrame.size.height();
                    updates->updateDynamicBuffer(entry.ubuf.get(), 0, sizeof(u), &u);
                    sourceConversions.push_back({converted, entry.srb.get()});
                    sourceFrame.format = workingFrameFormat();
                    sourceFrame.planes = {converted->texture.get(), nullptr, nullptr};
                    sourceFrame.flipV = m_rhi->isYUpInFramebuffer();
                }
                frames.emplace(key, sourceFrame);
            }
            if (!ready) { continue; }
            layerSources = &frames;
        }
        const bool useMatte = !isMatteSource && m_matteStage && layer.matte && layer.matte->layer;
        if (useMatte && !matteBindings.contains(layer.matte->layer.get())) { continue; }
        const QSize originalSize = frame.size;
        auto effectInputSize = originalSize;
        auto sampleRect = layer.sourceRect;
        auto effectExt = layer.ext;
        if (sampleRect != std::array<float, 4>{0, 0, 1, 1} &&
            std::ranges::any_of(m_effectStages, [&](const auto& stage) { return stage->applies(effectExt); })) {
            QJsonArray rect;
            for (const float value : sampleRect) { rect.append(value); }
            effectExt.insert("effectSourceRect", rect);
            const auto crop = nt::effects::cropPixels(effectExt, originalSize);
            auto* cropped = m_surfaces.acquire(crop.size(), m_frame, m_workingFormat);
            if (!cropped) {
                resourceFailed("cannot allocate a cropped effect input");
                continue;
            }
            auto planes = frame.planes;
            for (auto& plane : planes) { if (!plane) { plane = frame.planes[0]; } }
            if (!cropped->inputSrb) { cropped->inputSrb.reset(m_rhi->newShaderResourceBindings()); }
            if (cropped->inputBound != planes) {
                const auto stages = QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage;
                cropped->inputSrb->setBindings({
                    QRhiShaderResourceBinding::uniformBuffer(0, stages, cropped->ubuf.get()),
                    QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage, planes[0], m_sampler.get()),
                    QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage, planes[1], m_sampler.get()),
                    QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, planes[2], m_sampler.get())});
                if (!cropped->inputSrb->create()) {
                    resourceFailed("cannot bind a cropped effect input");
                    continue;
                }
                cropped->inputBound = planes;
            }
            LayerUniforms cropUniforms{};
            writeMatrix(cropUniforms, corr);
            std::memcpy(cropUniforms.colorMatrix, frame.colorMatrix.data(), sizeof(cropUniforms.colorMatrix));
            cropUniforms.opacity = 1.0f;
            cropUniforms.flipV = frame.flipV ? 1.0f : 0.0f;
            cropUniforms.mode = modeFor(frame.format);
            cropUniforms.sourceTexelSize = {1.0f / originalSize.width(), 1.0f / originalSize.height(), 0, 0};
            cropUniforms.sourceRect = {float(crop.x()) / originalSize.width(), float(crop.y()) / originalSize.height(),
                                       float(crop.width()) / originalSize.width(), float(crop.height()) / originalSize.height()};
            updates->updateDynamicBuffer(cropped->ubuf.get(), 0, sizeof(cropUniforms), &cropUniforms);
            sourceConversions.push_back({cropped, cropped->inputSrb.get()});
            frame.format = workingFrameFormat();
            frame.planes = {cropped->texture.get(), nullptr, nullptr};
            frame.flipV = m_rhi->isYUpInFramebuffer();
            frame.size = crop.size();
            effectInputSize = crop.size();
            sampleRect = {0, 0, 1, 1};
            effectExt.insert("effectSourceRect", QJsonArray{0, 0, 1, 1});
            // Keep bounded effect coordinates after removing the physical crop.
            effectExt.insert("effectSourceCropped", true);
            effectExt.insert("effectSourceOrigin", QJsonArray{crop.x(),crop.y()});
            effectExt.insert("effectOriginalSize", QJsonArray{originalSize.width(),originalSize.height()});
        }
        QMargins outset;
        if (!m_effectStages.empty()) {
            const auto processed = planEffects(frame, effectExt, layerEffects, outset, layerSources);
            if (!processed) { continue; }
            frame = *processed;
        }
        if (!bindFrame(e, frame, layer.clipId)) { continue; }
        // The cut geometry and the group's matrix included (DESIGN.md D35).
        const auto [sourceWidth, sourceHeight] = nt::croppedSourceSize(layer.sourceRect, originalSize.width(), originalSize.height());
        const auto m = nt::layerDrawMatrix(layer, sourceWidth, sourceHeight, m_documentSize.width(),
                                           m_documentSize.height());
        QMatrix4x4 model;
        std::copy(m.begin(), m.end(), model.data());
        if (!outset.isNull()) {
            // Expand in the original crop's local space, after contain fit
            // and transform. Input pixels keep their original placement.
            model.translate(float(outset.right() - outset.left()) / sourceWidth,
                            float(outset.top() - outset.bottom()) / sourceHeight);
            model.scale(float(qint64(sourceWidth) + outset.left() + outset.right()) / sourceWidth,
                        float(qint64(sourceHeight) + outset.top() + outset.bottom()) / sourceHeight);
        }
        LayerUniforms u{};
        writeMatrix(u, corr * model);
        std::memcpy(u.colorMatrix, frame.colorMatrix.data(), sizeof(u.colorMatrix));
        // Its own opacity: a group's opacity applies once, to its surface (D35).
        u.opacity = useMatte ? 1.0f : static_cast<float>(layer.opacity);
        u.flipV = frame.flipV ? 1.0f : 0.0f;
        std::copy(sampleRect.begin(), sampleRect.end(), u.sourceRect.begin());
        if (!outset.isNull()) {
            // Include accumulated padding around the already-cropped effect input.
            u.sourceRect = {sampleRect[0] * effectInputSize.width() / frame.size.width(),
                            sampleRect[1] * effectInputSize.height() / frame.size.height(),
                            (sampleRect[2] * effectInputSize.width() + outset.left() + outset.right()) / frame.size.width(),
                            (sampleRect[3] * effectInputSize.height() + outset.top() + outset.bottom()) / frame.size.height()};
        }
        const bool boundedCrop = !outset.isNull() && sampleRect != std::array<float, 4>{0, 0, 1, 1};
        if ((layer.borderRadius > 0 || boundedCrop) && sourceWidth > 0 && sourceHeight > 0) {
            const float width = float(sourceWidth), height = float(sourceHeight);
            const float expandedWidth = width + outset.left() + outset.right();
            const float expandedHeight = height + outset.top() + outset.bottom();
            u.border = {std::min(0.5f, float(layer.borderRadius) / std::min(width, height)), width / height, 0.01f, boundedCrop ? 1.0f : 0.0f};
            u.borderBounds = {float(outset.left()) / expandedWidth, float(outset.top()) / expandedHeight,
                              width / expandedWidth, height / expandedHeight};
        }
        u.sourceTexelSize[0] = 1.0f / frame.size.width();
        u.sourceTexelSize[1] = 1.0f / frame.size.height();
        u.mode = modeFor(frame.format);
        if (frame.format == nt::LayerFrame::Format::Rgba8Premultiplied) {
            u.mode = 3.0f;  // leaf placement filters the web's straight RGBA8 boundary
        } else if (m_workingFormat == nt::WorkingFormat::Rgba16F &&
                   frame.format == nt::LayerFrame::Format::Rgba16FPremultiplied) {
            u.mode = 4.0f;  // preserve leaf filtering without a byte boundary after float effects
        }
        const auto reveal = layer.mask ? layer.mask : layer.transition ? layer.transition->mask : std::nullopt;
        const auto wipe = nt::motion::wipeUniforms(reveal, {sourceWidth, sourceHeight}, outset);
        u.wipe = wipe.mask;
        u.wipeCoordinates = wipe.coordinates;
        updates->updateDynamicBuffer(e.ubuf.get(), 0, sizeof(u), &u);
        if (isMatteSource) {
            matteBindings[&layer] = e.srb.get();
        } else if (useMatte) {
            auto* placedLayer = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
            auto* placedMatte = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
            auto* output = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
            if (!placedLayer || !placedMatte || !output) {
                resourceFailed("cannot allocate matte surfaces");
                continue;
            }
            mattePasses.push_back({&layer, e.srb.get(), matteBindings.at(layer.matte->layer.get()),
                                   placedLayer, placedMatte, output, layerSources});
            LayerUniforms result{};
            writeMatrix(result, corr);
            result.opacity = static_cast<float>(layer.opacity);
            result.flipV = m_rhi->isYUpInFramebuffer() ? 1.0f : 0.0f;
            updates->updateDynamicBuffer(output->ubuf.get(), 0, sizeof(result), &result);
            draws.push_back({output->srb.get(), layer.z, layer.stackOrder, layer.precomposeGroupId, &layer.blendMode, &layer.ext});
        } else {
        draws.push_back({e.srb.get(), layer.z, layer.stackOrder, layer.precomposeGroupId, &layer.blendMode, &layer.ext});
        }
    }
    const int layerDraws = static_cast<int>(draws.size());

    // Intermediate surfaces (D35), innermost first: each drawn group gets a
    // pooled target and becomes one item of its own container.
    struct SurfacePass {
        Surface* surface;
        std::string groupId;
        std::vector<EffectPass> effects;
    };
    std::vector<SurfacePass> surfacePasses;
    const auto hasItems = [&](const std::string& groupId) {
        return std::any_of(draws.begin(), draws.end(), [&](const Draw& d) { return d.container == groupId; });
    };
    for (const nt::PrecompositeLayer& pc : m_precomposites) {
        if (!hasItems(pc.clipId)) continue;  // nothing drawn: no target
        Surface* surface = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
        if (!surface) {
            // The group and everything in it are missing from this frame.
            resourceFailed("cannot allocate the surface of group " + pc.clipId);
            continue;
        }
        std::vector<EffectPass> effects;
        nt::LayerFrame input;
        input.format = workingFrameFormat();
        input.planes[0] = surface->texture.get();
        input.size = m_canvasSize;
        input.flipV = m_rhi->isYUpInFramebuffer();
        QMargins outset;
        const auto processed = planEffects(input, pc.ext, effects, outset);
        if (!processed) { continue; }
        Surface* composite = effects.empty() ? surface : effects.back().output;
        // Frame-sized, so only the group's cut moves it; its matrix already
        // rode into each child.
        nt::ActiveLayer placement;
        placement.transition = pc.transition;
        const auto m = nt::layerDrawMatrix(placement, m_documentSize.width(), m_documentSize.height(),
                                           m_documentSize.width(), m_documentSize.height());
        QMatrix4x4 model;
        std::copy(m.begin(), m.end(), model.data());
        if (!outset.isNull()) {
            model.translate(float(outset.right() - outset.left()) / m_canvasSize.width(),
                            float(outset.top() - outset.bottom()) / m_canvasSize.height());
            model.scale(float(qint64(m_canvasSize.width()) + outset.left() + outset.right()) / m_canvasSize.width(),
                        float(qint64(m_canvasSize.height()) + outset.top() + outset.bottom()) / m_canvasSize.height());
        }
        LayerUniforms u{};
        writeMatrix(u, corr * model);
        u.opacity = static_cast<float>(pc.opacity);
        u.flipV = processed->flipV ? 1.0f : 0.0f;
        u.mode = 0.0f;  // premultiplied RGBA
        const auto wipe = nt::motion::wipeUniforms(pc.transition ? pc.transition->mask : std::nullopt,
                                                   m_canvasSize, outset);
        u.wipe = wipe.mask;
        u.wipeCoordinates = wipe.coordinates;
        updates->updateDynamicBuffer(composite->ubuf.get(), 0, sizeof(u), &u);
        surfacePasses.push_back({surface, pc.clipId, std::move(effects)});
        draws.push_back({composite->srb.get(), pc.z, pc.stackOrder, pc.precomposeGroupId, &pc.blendMode, &pc.ext});
    }
    // Treatments follow pictures at equal z, including pictures without stackOrder.
    for (const auto& adjustment : m_adjustments) {
        draws.push_back({nullptr, adjustment.z, {}, adjustment.precomposeGroupId, nullptr, &adjustment.ext, &adjustment});
    }
    // `sortStack`: by z, then stack order (absent last), stable.
    std::stable_sort(draws.begin(), draws.end(), [](const Draw& a, const Draw& b) {
        if (a.z != b.z) return a.z < b.z;
        const int sa = a.stackOrder.value_or(std::numeric_limits<int>::max());
        const int sb = b.stackOrder.value_or(std::numeric_limits<int>::max());
        return sa < sb;
    });

    // Present rules (D12): with layers in the plan and none drawn, keep the
    // last picture instead of a black frame (a cut onto a decoder still
    // opening). With no layers, the canvas is black: a real gap.
    const bool held = !m_layers.empty() && layerDraws == 0 && m_canvasDrawn;
    const QRhiCommandBuffer::VertexInput vin(m_vbuf.get(), 0);
    int blendSurfaces = 0;
    const auto beginContainerPass = [&](QRhiRenderTarget* rt, const QColor& clear, QRhiResourceUpdateBatch* batch) {
        cb->beginPass(rt, clear, {1.0f, 0}, batch);
        cb->setGraphicsPipeline(m_layerPipeline.get());
        cb->setViewport({0, 0, float(m_canvasSize.width()), float(m_canvasSize.height())});
    };
    const auto drawBindings = [&](QRhiShaderResourceBindings* srb) {
        cb->setShaderResources(srb);
        cb->setVertexInput(0, 1, &vin);
        cb->draw(4);
    };
    const auto surfaceFrame = [&](Surface* surface) {
        nt::LayerFrame frame;
        frame.format = workingFrameFormat();
        frame.planes[0] = surface->texture.get();
        frame.size = m_canvasSize;
        frame.flipV = m_rhi->isYUpInFramebuffer();
        return frame;
    };
    // Unhandled items stay in the original pass. Only a matching handler
    // splits the container, preserving its previous pixels as the backdrop.
    const auto drawContainer = [&](QRhiRenderTarget* rt, QRhiTexture* texture, const QColor& clear,
                                   const std::string& container, QRhiResourceUpdateBatch* batch) {
        beginContainerPass(rt, clear, batch);
        for (const Draw& d : draws) {
            if (d.container != container) { continue; }
            if (d.adjustment) {
                for (const auto& stage : m_backdropStages) {
                    if (!stage->applies(*d.ext)) { continue; }
                    auto* backdrop = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
                    auto* output = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
                    if (!backdrop || !output) {
                        resourceFailed("cannot allocate backdrop stage surfaces");
                        continue;
                    }
                    cb->endPass();
                    auto* copy = m_rhi->nextResourceUpdateBatch();
                    copy->copyTexture(backdrop->texture.get(), texture);
                    cb->resourceUpdate(copy);
                    const bool ok = stage->render(effectContext, surfaceFrame(backdrop), *output->rt, *d.adjustment);
                    if (!ok) { resourceFailed("cannot render a backdrop stage"); }
                    auto* result = ok ? output : backdrop;
                    LayerUniforms u{};
                    writeMatrix(u, corr);
                    u.opacity = 1;
                    u.flipV = m_rhi->isYUpInFramebuffer() ? 1.f : 0.f;
                    auto* resume = m_rhi->nextResourceUpdateBatch();
                    resume->updateDynamicBuffer(result->ubuf.get(), 0, sizeof(u), &u);
                    beginContainerPass(rt, Qt::transparent, resume);
                    drawBindings(result->srb.get());
                    blendSurfaces += 2;
                }
                continue;
            }
            const auto handler = m_blendHandlers.find(*d.blendMode);
            if (*d.blendMode == "normal" || handler == m_blendHandlers.end()) {
                drawBindings(d.srb);
                continue;
            }
            auto* backdrop = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
            auto* layer = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
            auto* output = m_surfaces.acquire(m_canvasSize, m_frame, m_workingFormat);
            if (!backdrop || !layer || !output) {
                resourceFailed("cannot allocate blend surfaces");
                drawBindings(d.srb);
                continue;
            }
            cb->endPass();
            auto* copy = m_rhi->nextResourceUpdateBatch();
            copy->copyTexture(backdrop->texture.get(), texture);
            cb->resourceUpdate(copy);
            beginContainerPass(layer->rt.get(), Qt::transparent, nullptr);
            drawBindings(d.srb);
            cb->endPass();
            const bool ok = handler->second->render(effectContext, surfaceFrame(backdrop), surfaceFrame(layer),
                                                     *output->rt, *d.blendMode, *d.ext);
            if (!ok) { resourceFailed("cannot render a blend handler"); }
            // A handler writes the complete container. Copy it over a clear
            // target, then continue with later items. A failed handler falls
            // back to the saved backdrop and the original over draw.
            auto* result = ok ? output : backdrop;
            LayerUniforms u{};
            writeMatrix(u, corr);
            u.opacity = 1.0f;
            u.flipV = m_rhi->isYUpInFramebuffer() ? 1.0f : 0.0f;
            auto* resume = m_rhi->nextResourceUpdateBatch();
            resume->updateDynamicBuffer(result->ubuf.get(), 0, sizeof(u), &u);
            beginContainerPass(rt, Qt::transparent, resume);
            drawBindings(result->srb.get());
            if (!ok) { drawBindings(d.srb); }
            blendSurfaces += 3;
        }
        cb->endPass();
    };
    if (held) {
        cb->resourceUpdate(updates);
    } else {
        // Surfaces first, innermost first, over transparency; the first pass
        // carries the frame's uploads. Then the canvas.
        QRhiResourceUpdateBatch* batch = updates;
        if (!layerEffects.empty() || !sourceConversions.empty() || !mattePasses.empty()) {
            cb->resourceUpdate(batch);
            batch = nullptr;
            for (const auto& pass : sourceConversions) {
                beginContainerPass(pass.output->rt.get(), Qt::transparent, nullptr);
                cb->setViewport({0, 0, float(pass.output->texture->pixelSize().width()),
                                       float(pass.output->texture->pixelSize().height())});
                drawBindings(pass.input);
                cb->endPass();
            }
            renderEffects(layerEffects);
            for (const auto& pass : mattePasses) {
                beginContainerPass(pass.placedLayer->rt.get(), Qt::transparent, nullptr);
                drawBindings(pass.layerBindings);
                cb->endPass();
                beginContainerPass(pass.placedMatte->rt.get(), Qt::transparent, nullptr);
                drawBindings(pass.matteBindings);
                cb->endPass();
                auto context = effectContext;
                context.sources = pass.sources;
                if (!m_matteStage->render(context, surfaceFrame(pass.placedLayer), surfaceFrame(pass.placedMatte),
                                          *pass.output->rt, *pass.layer->matte, pass.layer->ext)) {
                    resourceFailed("cannot render a matte stage");
                }
            }
        }
        for (const SurfacePass& sp : surfacePasses) {
            drawContainer(sp.surface->rt.get(), sp.surface->texture.get(), QColor(0, 0, 0, 0), sp.groupId, batch);
            batch = nullptr;
            renderEffects(sp.effects);
        }
        drawContainer(m_canvasRt.get(), m_canvas.get(), m_transparentCanvas ? QColor(Qt::transparent) : QColor(0, 0, 0, 255),
                      std::string(), batch);
        m_canvasDrawn = true;
    }
    int drawnSurfaces = held ? 0 : static_cast<int>(surfacePasses.size() + layerEffects.size() + sourceConversions.size() + 3 * mattePasses.size()) + blendSurfaces;
    if (!held) {
        for (const auto& pass : surfacePasses) { drawnSurfaces += static_cast<int>(pass.effects.size()); }
    }
    m_surfaces.endFrame(m_frame, m_canvasSize);

    return {layerDraws, drawnSurfaces, frameError, missing, cutMisses, mediaLayers,
            cpuCopies, hardwareLayers, resourceFailures, missingMedia, held, allExact};
}

void PreviewCompositorRenderer::render(QRhiCommandBuffer* cb) {
    const auto role = nt::scopedThreadRole(nodetool::ThreadRole::Render);
    const qint64 startNs = m_clock.nsecsElapsed();
    ++m_frame;

    const bool canvasDecisionChanged = decideCanvas();

    ensureCanvas();
    ensureBlitPipeline();

    const bool blurred = m_tapTimes.size() > 1;
    const bool blurReady = !blurred || ensureBlur();
#ifdef NT_SCENE_PRECISION_TEST
    const bool previousCopied = blurred && blurReady && m_blurIndex == 0 && !m_blurComplete && !m_previousValid && m_hasCompletedCanvas;
#endif
    if (blurred && blurReady && m_blurIndex == 0 && !m_blurComplete && !m_previousValid) {
        if (m_hasCompletedCanvas) {
            auto* copy = m_rhi->nextResourceUpdateBatch();
            copy->copyTexture(m_previousCanvas.get(), m_canvas.get());
            cb->resourceUpdate(copy);
        } else {
            cb->beginPass(m_previousRt.get(), m_transparentCanvas ? QColor(Qt::transparent) : QColor(0, 0, 0, 255), {1.0f, 0});
            cb->endPass();
        }
        m_previousValid = true;
    }
    if (blurred && blurReady && !m_blurComplete) m_hasCompletedCanvas = false;
    TapResult tap{};
    tap.frameError = -1;
    tap.allExact = true;
    if (!blurReady) {
        tap.allExact = false; tap.resourceFailures = 1;
        if (!m_vbufUploaded) {
            auto* updates = m_rhi->nextResourceUpdateBatch();
            updates->uploadStaticBuffer(m_vbuf.get(), kQuad);
            cb->resourceUpdate(updates);
            m_vbufUploaded = true;
        }
    } else if (!blurred || !m_blurComplete) tap = renderSceneTap(cb);
    const auto [layerDraws, drawnSurfaces, frameError, missing, cutMisses, mediaLayers,
                cpuCopies, hardwareLayers, resourceFailures, missingMedia, held, allExact] = tap;
    const bool tapReady = allExact && missing == 0 && !held && resourceFailures == 0;
    if (!blurred && tapReady) { m_previousValid = false; m_hasCompletedCanvas = true; }
    if (blurred && blurReady && !m_blurComplete && tapReady) {
        foldBlur(cb, 1.0f / m_shutter.samples, m_blurIndex == 0);
        if (++m_blurIndex == m_shutter.samples) {
            resolveBlur(cb);
            m_blurComplete = true;
            m_hasCompletedCanvas = true;
            m_previousValid = false;
            m_blurIndex = m_shutter.samples - 1;
        }
    }
    const QMatrix4x4 corr = m_rhi->clipSpaceCorrMatrix();
    const QRhiCommandBuffer::VertexInput vin(m_vbuf.get(), 0);

    // Stills: read the canvas back once every layer shows its exact frame.
    // An immediate capture takes this frame as it is (the first picture at a
    // cut during playback); a settled one waits for every exact frame.
    const bool settled = blurred ? m_blurComplete : tapReady;
    m_lastFrameSettled = settled;
#ifdef NT_SCENE_PRECISION_TEST
    if (m_workingObserver) {
        m_workingObserver(m_rhi, cb, m_canvas.get(), settled, m_previousValid, m_blurIndex, previousCopied);
    }
#endif
    m_waitingForFrames = m_captureWanted && !m_captureImmediate && !settled;
    bool captureInFlight = false;
    {
        std::lock_guard lock(m_captureMutex);
        captureInFlight = m_captureInFlight;
    }
    if (m_captureWanted && !captureInFlight && ((m_captureImmediate && !blurred) || settled)) {
        m_captureWanted = false;
        const double captureTime = m_timeMs;
        {
            std::lock_guard lock(m_captureMutex);
            m_captureInFlight = true;
        }
        m_readback = QRhiReadbackResult();
        const auto format = m_canvas->format() == QRhiTexture::RGBA16F
            ? QImage::Format_RGBA16FPx4_Premultiplied : QImage::Format_RGBA8888_Premultiplied;
        // Readback rows follow the backend framebuffer orientation. Copy before reuse.
        // native-rules #12: lambda captures raw this and runs later, when the readback completes
        m_readback.completed = [this, captureTime, format, request = m_captureRequest, flip = m_rhi->isYUpInFramebuffer()] {
            const QImage img(reinterpret_cast<const uchar*>(m_readback.data.constData()), m_readback.pixelSize.width(),
                             m_readback.pixelSize.height(), format);
            std::lock_guard lock(m_captureMutex);
            m_captured = flip ? img.flipped(Qt::Vertical) : img.copy();
            m_capturedTimeMs = captureTime;
            m_capturedRequest = request;
            m_captureInFlight = false;
        };
        QRhiResourceUpdateBatch* rb = m_rhi->nextResourceUpdateBatch();
        rb->readBackTexture({m_canvas.get()}, &m_readback);
        cb->resourceUpdate(rb);
    }

    // Pass 2: canvas letterboxed into the item.
    const QSize target = renderTarget()->pixelSize();
    const double canvasAspect = double(m_canvasSize.width()) / m_canvasSize.height();
    const double targetAspect = target.height() > 0 ? double(target.width()) / target.height() : canvasAspect;
    QMatrix4x4 fit;
    if (m_canvasRegion != QRectF(0, 0, 1, 1)) {
        // Picture (u,v) is (2u-1,1-2v) before framebuffer correction.
        fit.translate(float((1 - 2 * m_canvasRegion.center().x()) / m_canvasRegion.width()),
                      float((2 * m_canvasRegion.center().y() - 1) / m_canvasRegion.height()));
        fit.scale(float(1 / m_canvasRegion.width()), float(1 / m_canvasRegion.height()));
    } else if (targetAspect > canvasAspect) {
        fit.scale(float(canvasAspect / targetAspect), 1.0f);
    } else {
        fit.scale(1.0f, float(targetAspect / canvasAspect));
    }
    LayerUniforms blit{};
    writeMatrix(blit, corr * fit);
    blit.opacity = 1.0f;
    // Only the final item pass quantizes float working pixels. Capture precedes it.
    blit.mode = m_workingFormat == nt::WorkingFormat::Rgba16F ? 1.f : 0.f;
    // A Y-up framebuffer (OpenGL) stores the canvas bottom row first.
    blit.flipV = m_rhi->isYUpInFramebuffer() ? 1.0f : 0.0f;
    if (m_alphaDisplay || m_transparencyGrid) {
        const float pictureLeft = (1 - fit(0, 0) + fit(0, 3)) * target.width() * 0.5f;
        const float pictureTop = (1 - fit(1, 1) - fit(1, 3)) * target.height() * 0.5f;
        const bool yUp = m_rhi->isYUpInFramebuffer();
        const float dpr = m_itemSize.width() > 0 ? float(target.width() / m_itemSize.width()) : 1.f;
        blit.border = {m_alphaDisplay ? 1.f : 0.f, m_transparencyGrid ? 1.f : 0.f, 8.f * dpr, 0};
        blit.borderBounds = {pictureLeft, yUp ? target.height() - pictureTop : pictureTop, yUp ? -1.f : 1.f, 0};
    }
    QRhiResourceUpdateBatch* blitUpdates = m_rhi->nextResourceUpdateBatch();
    blitUpdates->updateDynamicBuffer(m_blitUbuf.get(), 0, sizeof(blit), &blit);
    cb->beginPass(renderTarget(), QColor(10, 10, 12, 255), {1.0f, 0}, blitUpdates);
    cb->setGraphicsPipeline(m_workingFormat == nt::WorkingFormat::Rgba16F ? m_presentationPipeline.get()
        : m_alphaDisplay || m_transparencyGrid ? m_monitorPipeline.get() : m_blitPipeline.get());
    cb->setViewport({0, 0, float(target.width()), float(target.height())});
    cb->setShaderResources(blurred && blurReady && !m_blurComplete && m_previousValid ? m_previousSrb.get() : m_blitSrb.get());
    cb->setVertexInput(0, 1, &vin);
    cb->draw(4);
    cb->endPass();

    // Evict sources whose clips have not drawn for a while.
    for (auto it = m_sources.begin(); it != m_sources.end();) {
        if (m_frame - it->second.lastUsedFrame > kEvictAfterFrames) {
            retireSource(it->second);
            it = m_sources.erase(it);
        } else {
            ++it;
        }
    }

    FrameStat stat;
    stat.startNs = m_steadyOriginNs + startNs;
    stat.intervalMs = m_lastRenderNs < 0 ? 0.0 : double(startNs - m_lastRenderNs) / 1.0e6;
    stat.renderCpuMs = double(m_clock.nsecsElapsed() - startNs) / 1.0e6;
    const double gpuSec = cb->lastCompletedGpuTime();
    stat.windowGpuObservationMs = gpuSec > 0.0 ? gpuSec * 1000.0 : -1.0;
    stat.canvasWidth = m_canvasSize.width();
    stat.canvasHeight = m_canvasSize.height();
    stat.layers = layerDraws;
    stat.surfaces = drawnSurfaces;
    stat.surfaceTargets = m_surfaces.size();
    stat.surfaceTargetsCreated = m_surfaces.created();
    stat.framesInFlight = m_rhi->resourceLimit(QRhi::FramesInFlight);
    stat.frameError = frameError;
    stat.held = held;
    stat.missingLayers = missing;
    stat.cutMisses = cutMisses;
    stat.mediaLayers = mediaLayers;
    stat.cpuCopies = cpuCopies;
    stat.hardwareLayers = hardwareLayers;
    stat.liveFrameRefs = nt::hw::FrameRef::live();
    stat.allExact = allExact && missing == 0 && resourceFailures == 0;
    stat.resourceFailures = resourceFailures;
    stat.surfaceBytes = static_cast<long long>(m_surfaces.bytes());
    stat.surfaceOverBudget = m_surfaces.lastFrameOverBudget();
    if (stat.surfaceOverBudget && !m_warnedOverBudget) {
        m_warnedOverBudget = true;
        std::fprintf(stderr, "warning: group surfaces need more than the %zu MiB budget in one frame\n",
                     m_surfaces.budgetBytes() / (1024 * 1024));
    }
    stat.missingMediaLayers = missingMedia;
    stat.timeMs = m_timeMs;
    stat.openDecoders = m_pool.openDecoders();
    if (m_collectStats) {
        m_pendingStats.push_back(stat);
    }
    m_lastRenderNs = startNs;

    if (canvasDecisionChanged || m_playing || (blurred && !m_blurComplete) || m_waitingForFrames || m_captureInFlight || missing > 0 || (!blurred && !allExact) || !m_retire.empty()) {
        update();  // next frame at vsync; also while decoders catch up
    }
}
