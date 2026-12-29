#include "server/ServerTimelineMedia.h"
#include "model/DocumentFields.h"
#include "server/ServerTimeline.h"
#include <nodetool/media/cache.h>

#include <QCoreApplication>
#include <QMetaObject>
#include <QPointer>
#include <QTimer>
#include <QThread>
#include <QJsonArray>
#include <algorithm>
#include <mutex>
#include <set>

namespace nt::server {
namespace h = nodetool;
QString mediaErrorCode(h::Errc code) {
    switch (code) {
#define NT_ERROR(name) case h::Errc::name: return QStringLiteral(#name)
    NT_ERROR(NotFound); NT_ERROR(Conflict); NT_ERROR(NotGranted); NT_ERROR(Invalid);
    NT_ERROR(Cancelled); NT_ERROR(Timeout); NT_ERROR(Offline); NT_ERROR(Unauthorized);
    NT_ERROR(SignedOut); NT_ERROR(WrongServer); NT_ERROR(SchemaMismatch); NT_ERROR(Busy);
    NT_ERROR(Corrupt); NT_ERROR(Unsupported); NT_ERROR(WrongThread); NT_ERROR(ServerOwnsFolder); NT_ERROR(Internal);
    NT_ERROR(SidecarFailed);
#undef NT_ERROR
    }
    return QStringLiteral("Internal");
}

namespace {

// Thread-safe queue. The model's timer drains it on the receiver thread.
class ModelReceiver final : public h::Receiver {
public:
    void close() {
        const std::lock_guard lock(m_mutex);
        m_closed = true;
        m_queue.clear();
    }
    void post(std::function<void()> fn) override {
        const std::lock_guard lock(m_mutex);
        if (!m_closed) { m_queue.push_back(std::move(fn)); }
    }
    void drain() {
        std::vector<std::function<void()>> queue;
        { const std::lock_guard lock(m_mutex); queue.swap(m_queue); }
        for (auto& fn : queue) { fn(); }
    }
private:
    std::mutex m_mutex;
    std::vector<std::function<void()>> m_queue;
    bool m_closed = false;
};

bool isValidPackageRef(const QString& text) {
    if (!text.startsWith(u"package://")) { return false; }
    const QString rest = text.mid(10);
    const int slash = rest.indexOf(u'/');
    return slash > 0 && slash < rest.size() - 1;
}
h::MediaRef reference(QString text) {
    text = text.trimmed();
    if (text.startsWith(u"package://")) { return {h::MediaRef::Kind::Package, text.toStdString()}; }
    if (text.startsWith(u"asset://")) { text.remove(0, 8); }
    return {h::MediaRef::Kind::Asset, text.toStdString()};
}
QString primaryReference(const Clip& clip) {
    if (clip.mediaType != MediaType::Image && clip.mediaType != MediaType::Video &&
        clip.mediaType != MediaType::Audio && clip.mediaType != MediaType::Model3d) { return {}; }
    const auto status = clip.node.get().statusOr();
    if (status != u"generated" && status != u"stale" && status != u"locked" && status != u"generating") { return {}; }
    const auto text = clip.node.get().currentAssetIdOr().trimmed();
    return isValidPackageRef(text) || !assetIdForReference(text).isEmpty() ? text : QString{};
}
QString matteReference(const Clip& clip) {
    const auto& node = clip.node.get();
    QString status = QStringLiteral("ready");
    QString mediaPath;
    if (node.generatedMatte()) {
        const auto& matte = node.generatedMatte()->get();
        status = matte.statusOr(QStringLiteral("ready"));
        mediaPath = matte.extras.value(u"mediaPath").toString();
    } else {
        const QJsonObject matte = node.extras.value(u"generatedMatte").toObject();
        status = matte.value(u"status").toString(QStringLiteral("ready"));
        mediaPath = matte.value(u"mediaPath").toString();
    }
    if (status != u"ready" || !mediaPath.isEmpty()) { return {}; }
    const auto text = nt::doc::generatedMatteAssetId(node).trimmed();
    return isValidPackageRef(text) || !assetIdForReference(text).isEmpty() ? text : QString{};
}
// Thread-safe report. Lease delivery updates a keyed row, snapshots build JSON on demand.
struct Report {
    mutable std::mutex mutex;
    QJsonObject value;
    std::map<std::string, QJsonObject> states;
    std::vector<QJsonObject> matteErrors;
    std::set<std::string> downloading, completed;
    int downloads = 0, hits = 0;
    void progress(const h::MediaProgress& progress) {
        const std::lock_guard lock(mutex);
        if (progress.present == 0) { downloading.insert(progress.cacheKey); }
        if (progress.size != 0 && progress.present == progress.size && completed.insert(progress.cacheKey).second) {
            if (downloading.contains(progress.cacheKey)) { ++downloads; } else { ++hits; }
        }
    }
    void state(const Clip& clip, QString state, const h::Error* error = nullptr) {
        const std::lock_guard lock(mutex);
        QJsonObject row{{"state", state}};
        if (error) {
            row.insert("code", mediaErrorCode(error->code));
            row.insert("error", QString::fromStdString(error->message));
        }
        const auto add = [&row](const char* name, const auto& lease, const std::string& path) {
            if (lease) {
                row.insert(QLatin1String(name), QJsonObject{
                    {"variant", QString::fromStdString(h::media::cache::variantName(lease->variant()))},
                    {"path", QString::fromStdString(path)}});
            }
        };
        add("picture", clip.media.picture, clip.mediaPath);
        add("audio", clip.media.audio, clip.audioPath);
        add("original", clip.media.original, clip.originalMediaPath);
        add("matte", clip.media.matte, clip.generatedMattePath);
        states[clip.id] = std::move(row);
    }
    // A matte failure leaves the clip playable, so it is reported apart from the clip state.
    void matteError(const Clip& clip, const h::Error& error) {
        const std::lock_guard lock(mutex);
        matteErrors.push_back(QJsonObject{{"clipId", QString::fromStdString(clip.id)},
            {"assetId", nt::doc::generatedMatteAssetId(clip.node.get())}, {"kind", "generatedMatte"},
            {"reason", QString::fromStdString(error.message)}, {"code", mediaErrorCode(error.code)}});
    }
    QJsonObject snapshot() const {
        const std::lock_guard lock(mutex);
        auto result = value;
        auto entries = result.value("assets").toArray();
        auto missing = result.value("missingAssets").toArray();
        for (auto entry = entries.begin(); entry != entries.end(); ++entry) {
            auto object = entry->toObject();
            const auto found = states.find(object.value("clipId").toString().toStdString());
            if (found != states.end()) {
                for (auto field = found->second.begin(); field != found->second.end(); ++field) { object.insert(field.key(), field.value()); }
                if (found->second.value("state") == "error") {
                    missing.append(QJsonObject{{"clipId", object.value("clipId")}, {"assetId", object.value("assetId")},
                        {"reason", object.value("error")}, {"code", object.value("code")}});
                }
            }
            *entry = object;
        }
        for (const auto& matte : matteErrors) { missing.append(matte); }
        auto summary = result.value("summary").toObject();
        summary.insert("downloads", downloads);
        summary.insert("cacheHits", hits);
        summary.insert("missingAssets", missing.size());
        result.insert("summary", summary);
        result.insert("missingAssets", missing);
        result.insert("assets", entries);
        return result;
    }
};

// Model thread only. Tasks are destroyed before the receiver and its QObject context.
class Binding final : public QObject, public TimelineMediaBinding {
public:
    Binding(const Binding&) = delete;
    Binding& operator=(const Binding&) = delete;
    Binding(QObject& model, std::shared_ptr<h::MediaStore> media, std::vector<Clip> clips, std::function<void(const Clip&)> update,
            std::function<bool()> signedOut, std::shared_ptr<Report> report, double playhead)
        : m_media(std::move(media)), m_clips(std::move(clips)), m_update(std::move(update)),
          m_signedOut(std::move(signedOut)), m_receiver(std::make_shared<ModelReceiver>()), m_playhead(playhead), m_report(std::move(report)) {
        m_remaining.resize(m_clips.size());
        std::vector<h::MediaRef> refs;
        std::set<std::string> seen;
        for (const auto& clip : m_clips) {
            const auto add = [&](const QString& text) {
                if (!text.isEmpty()) {
                    auto ref = reference(text);
                    if (seen.insert(ref.id).second) { refs.push_back(std::move(ref)); }
                }
            };
            add(primaryReference(clip));
            add(matteReference(clip));
        }
        const QPointer<Binding> self(this);
        connect(&model, &QObject::destroyed, this, [self] {
            if (self) { self->stop(); }
        });
        publishPending();
        if (!self || m_stopped) { return; }
        m_progress = m_media->watchProgress(m_receiver, [report = m_report](const h::MediaProgress& progress) {
            report->progress(progress);
        });
        m_tasks.push_back(m_media->resolve(refs, h::Priority::Interactive).then(m_receiver,
            [self](h::Result<void> result) {
                if (!self) { return; }
                if (!result) { self->failAll(result.error()); return; }
                self->acquire();
            }));
        connect(&m_sessionTimer, &QTimer::timeout, this, [self] {
            if (!self) { return; }
            if (self->m_signedOut && self->m_signedOut()) {
                self->m_media->signOut();
                self->m_tasks.clear();
                self->failAll({h::Errc::SignedOut, "account signed out", {}});
                if (self) { self->stop(); }
                return;
            }
            const auto receiver = self->m_receiver;
            receiver->drain();
        });
        m_sessionTimer.start(10);
    }
    ~Binding() override { stop(); }
    void setPlayhead(double timeMs) override { m_playhead = timeMs; }
private:
    // Cancels this binding's operations only. Other bindings and snapshots share the Host.
    void stop() {
        m_stopped = true;
        m_sessionTimer.stop();
        m_receiver->close();
        m_tasks.clear();
        m_clips.clear();
    }
    h::Priority priorityOf(const Clip& clip) const {
        return distance(clip) == 0 ? h::Priority::Interactive :
            distance(clip) <= 2000 ? h::Priority::Default : h::Priority::Background;
    }
    // A shed request (Busy) asks again later at the priority of the current playhead.
    void retry(std::size_t index, h::MediaRef ref, h::MediaUse use, bool asPicture) {
        --m_remaining[index];
        const QPointer<Binding> self(this);
        QTimer::singleShot(kRetryMs, this, [self, index, ref = std::move(ref), use, asPicture] {
            if (!self || self->m_stopped || index >= self->m_clips.size()) { return; }
            self->request(index, ref, use, self->priorityOf(self->m_clips[index]), asPicture);
        });
    }
    double distance(const Clip& clip) const {
        return std::max({clip.startMs - m_playhead, m_playhead - clip.endMs(), 0.0});
    }
    void failAll(const h::Error& error) {
        const QPointer<Binding> self(this);
        const std::string code = mediaErrorCode(error.code).toStdString();
        for (auto& clip : m_clips) {
            const bool hasPrimary = !primaryReference(clip).isEmpty();
            const bool hasMatte = !matteReference(clip).isEmpty();
            bool touched = false;
            if ((hasPrimary || clip.pictureLoadState == MediaLoadState::Pending || clip.media.picture) &&
                (clip.mediaType == MediaType::Image || clip.mediaType == MediaType::Video ||
                 clip.mediaType == MediaType::Model3d)) {
                clip.media.picture = {};
                clip.media.original = {};
                clip.mediaPath.clear();
                clip.originalMediaPath.clear();
                clip.pictureLoadState = MediaLoadState::Failed;
                clip.pictureLoadError = code;
                clip.pictureRequestGeneration = m_generation;
                touched = true;
            }
            if ((hasPrimary || clip.audioLoadState == MediaLoadState::Pending || clip.media.audio) &&
                (clip.mediaType == MediaType::Audio || clip.mediaType == MediaType::Video)) {
                clip.media.audio = {};
                clip.media.original = {};
                clip.audioPath.clear();
                clip.originalMediaPath.clear();
                clip.audioLoadState = MediaLoadState::Failed;
                clip.audioLoadError = code;
                clip.audioRequestGeneration = m_generation;
                touched = true;
            }
            if (hasMatte || clip.matteLoadState == MediaLoadState::Pending || clip.media.matte) {
                clip.media.matte = {};
                clip.generatedMattePath.clear();
                clip.matteLoadState = MediaLoadState::Failed;
                clip.matteLoadError = code;
                clip.matteRequestGeneration = m_generation;
                touched = true;
            }
            if (!touched) { continue; }
            if (hasPrimary || clip.pictureLoadState == MediaLoadState::Failed ||
                clip.audioLoadState == MediaLoadState::Failed) {
                m_report->state(clip, "error", &error);
            } else {
                m_report->matteError(clip, error);
            }
            m_update(clip);
            if (!self) { return; }
        }
    }
    // Publish each requested slot's pending generation before asynchronous resolution
    // or acquisition can complete, so the live model advances its high-water generation
    // immediately while preserving any currently usable leases.
    void publishPending() {
        const QPointer<Binding> self(this);
        for (std::size_t i = 0; i < m_clips.size(); ++i) {
            auto& clip = m_clips[i];
            const bool hasPrimary = !primaryReference(clip).isEmpty();
            const bool hasMatte = !matteReference(clip).isEmpty();
            bool publish = false;
            if (hasPrimary) {
                if (clip.mediaType == MediaType::Image || clip.mediaType == MediaType::Video ||
                    clip.mediaType == MediaType::Model3d) {
                    clip.media.picture = {};
                    clip.media.original = {};
                    clip.mediaPath.clear();
                    clip.originalMediaPath.clear();
                    clip.pictureLoadState = MediaLoadState::Pending;
                    clip.pictureLoadError.clear();
                    clip.pictureRequestGeneration = m_generation;
                    publish = true;
                }
                if (clip.mediaType == MediaType::Audio || clip.mediaType == MediaType::Video) {
                    clip.media.audio = {};
                    clip.media.original = {};
                    clip.audioPath.clear();
                    clip.originalMediaPath.clear();
                    clip.audioLoadState = MediaLoadState::Pending;
                    clip.audioLoadError.clear();
                    clip.audioRequestGeneration = m_generation;
                    publish = true;
                }
            }
            if (hasMatte) {
                clip.media.matte = {};
                clip.generatedMattePath.clear();
                clip.matteLoadState = MediaLoadState::Pending;
                clip.matteLoadError.clear();
                clip.matteRequestGeneration = m_generation;
                publish = true;
            }
            if (publish) {
                m_update(clip);
                if (!self || m_stopped) { return; }
            }
        }
    }
    void acquire() {
        std::stable_sort(m_clips.begin(), m_clips.end(), [this](const Clip& a, const Clip& b) {
            return distance(a) < distance(b);
        });
        const QPointer<Binding> self(this);
        for (std::size_t i = 0; i < m_clips.size(); ++i) {
            auto& clip = m_clips[i];
            const auto priority = priorityOf(clip);
            const auto text = primaryReference(clip);
            bool unqueuedChanged = false;
            if (!text.isEmpty()) {
                if (clip.mediaType == MediaType::Image || clip.mediaType == MediaType::Video || clip.mediaType == MediaType::Model3d) {
                    clip.pictureRequestGeneration = m_generation;
                    request(i, reference(text), h::MediaUse::Picture, priority);
                }
                if (clip.mediaType == MediaType::Audio || clip.mediaType == MediaType::Video) {
                    clip.audioRequestGeneration = m_generation;
                    request(i, reference(text), h::MediaUse::Audio, priority);
                }
            } else if (clip.pictureLoadState == MediaLoadState::Pending ||
                       clip.audioLoadState == MediaLoadState::Pending) {
                const QString status = clip.node.get().statusOr();
                const bool noAssetExpected = status == u"draft" || status == u"queued";
                const auto targetState = noAssetExpected ? MediaLoadState::Unresolved : MediaLoadState::Failed;
                const std::string err = noAssetExpected ? std::string() : std::string("Invalid");
                if (clip.pictureLoadState == MediaLoadState::Pending) {
                    clip.pictureLoadState = targetState;
                    clip.pictureLoadError = err;
                    clip.pictureRequestGeneration = m_generation;
                    unqueuedChanged = true;
                }
                if (clip.audioLoadState == MediaLoadState::Pending) {
                    clip.audioLoadState = targetState;
                    clip.audioLoadError = err;
                    clip.audioRequestGeneration = m_generation;
                    unqueuedChanged = true;
                }
            }
            const auto matte = matteReference(clip);
            if (!matte.isEmpty()) {
                clip.matteRequestGeneration = m_generation;
                request(i, reference(matte), h::MediaUse::Export, priority);
            } else if (clip.matteLoadState == MediaLoadState::Pending) {
                const auto& node = clip.node.get();
                const QString matteId = nt::doc::generatedMatteAssetId(node).trimmed();
                QString matteStatus = QStringLiteral("ready");
                QString matteMediaPath;
                if (node.generatedMatte()) {
                    const auto& m = node.generatedMatte()->get();
                    matteStatus = m.statusOr(QStringLiteral("ready"));
                    matteMediaPath = m.extras.value(u"mediaPath").toString();
                } else {
                    const QJsonObject m = node.extras.value(u"generatedMatte").toObject();
                    matteStatus = m.value(u"status").toString(QStringLiteral("ready"));
                    matteMediaPath = m.value(u"mediaPath").toString();
                }
                if (!matteMediaPath.isEmpty() && matteStatus == u"ready") {
                    clip.matteLoadState = MediaLoadState::Ready;
                    clip.matteLoadError.clear();
                } else if (!matteId.isEmpty() &&
                           (matteStatus == u"ready" || matteStatus == u"failed" || matteStatus == u"missing")) {
                    clip.matteLoadState = MediaLoadState::Failed;
                    clip.matteLoadError = "Invalid";
                } else {
                    clip.matteLoadState = MediaLoadState::Unresolved;
                    clip.matteLoadError.clear();
                }
                clip.matteRequestGeneration = m_generation;
                unqueuedChanged = true;
            }
            if (unqueuedChanged) {
                m_update(clip);
                if (!self) { return; }
            }
        }
    }
    void request(std::size_t index, h::MediaRef ref, h::MediaUse use, h::Priority priority, bool asPicture = false) {
        ++m_remaining[index];
        const QPointer<Binding> self(this);
        m_tasks.push_back(m_media->acquire(ref, {use, priority}).then(m_receiver,
            [self, index, use, ref, priority, asPicture](h::Result<h::MediaLease> result) {
                if (!self) { return; }
                if (!result && result.error().code == h::Errc::Busy) { self->retry(index, ref, use, asPicture); return; }
                if (!result) { self->error(index, use, asPicture, result.error()); return; }
                // The completion task and snapshot independently retain the acquired source.
                auto lease = std::make_shared<const h::MediaLease>(std::move(result).value());
                if (lease->complete()) { self->ready(index, asPicture ? h::MediaUse::Picture : use, std::move(lease)); return; }
                self->m_tasks.push_back(lease->whenComplete().then(self->m_receiver,
                    [self, index, use, lease, ref, priority, asPicture](h::Result<void> complete) {
                        if (!self) { return; }
                        if (!complete && complete.error().code == h::Errc::Busy) { self->retry(index, ref, use, asPicture); return; }
                        if (!complete) {
                            if (use == h::MediaUse::Picture && lease->variant() == h::MediaVariant::Proxy) {
                                --self->m_remaining[index];
                                self->request(index, ref, h::MediaUse::Export, priority, true);
                            } else { self->error(index, use, asPicture, complete.error()); }
                            return;
                        }
                        self->ready(index, asPicture ? h::MediaUse::Picture : use, lease);
                    }));
            }));
    }
    void error(std::size_t index, h::MediaUse use, bool asPicture, const h::Error& error) {
        const std::string code = mediaErrorCode(error.code).toStdString();
        if (use == h::MediaUse::Export && !asPicture) {
            m_clips[index].media.matte = {};
            m_clips[index].generatedMattePath.clear();
            m_clips[index].matteLoadState = MediaLoadState::Failed;
            m_clips[index].matteLoadError = code;
            m_clips[index].matteRequestGeneration = m_generation;
            m_report->matteError(m_clips[index], error);
            if (--m_remaining[index] == 0) { m_report->state(m_clips[index], "ready"); }
            m_update(m_clips[index]);
            return;
        }
        m_report->state(m_clips[index], "error", &error);
        // A video's picture still draws when only its audio fails.
        if (use == h::MediaUse::Audio && m_clips[index].mediaType == MediaType::Video) {
            m_clips[index].media.audio = {};
            m_clips[index].audioPath.clear();
            m_clips[index].audioLoadState = MediaLoadState::Failed;
            m_clips[index].audioLoadError = code;
            m_clips[index].audioRequestGeneration = m_generation;
        } else {
            if (use == h::MediaUse::Picture || asPicture || m_clips[index].mediaType != MediaType::Audio) {
                m_clips[index].media.picture = {};
                m_clips[index].mediaPath.clear();
                m_clips[index].pictureLoadState = MediaLoadState::Failed;
                m_clips[index].pictureLoadError = code;
                m_clips[index].pictureRequestGeneration = m_generation;
            }
            if (use == h::MediaUse::Audio) {
                m_clips[index].media.audio = {};
                m_clips[index].audioPath.clear();
                m_clips[index].audioLoadState = MediaLoadState::Failed;
                m_clips[index].audioLoadError = code;
                m_clips[index].audioRequestGeneration = m_generation;
            }
        }
        --m_remaining[index];
        m_update(m_clips[index]);
    }
    void ready(std::size_t index, h::MediaUse use, std::shared_ptr<const h::MediaLease> lease) {
        auto& clip = m_clips[index];
        const auto path = m_media->compatibilityPath(*lease);
        const std::string key = path.empty() ? std::string(lease->cacheKey()) : path.string();
        if (use == h::MediaUse::Picture) {
            if (lease->variant() == h::MediaVariant::Original || lease->variant() == h::MediaVariant::Package) {
                clip.media.original = lease;
                clip.originalMediaPath = key;
            }
            clip.media.picture = std::move(lease);
            clip.mediaPath = key;
            clip.pictureLoadState = MediaLoadState::Ready;
            clip.pictureLoadError.clear();
            clip.pictureRequestGeneration = m_generation;
        } else if (use == h::MediaUse::Audio) {
            if (lease->variant() == h::MediaVariant::Original || lease->variant() == h::MediaVariant::Package) {
                clip.media.original = lease;
                clip.originalMediaPath = key;
            }
            clip.media.audio = std::move(lease);
            clip.audioPath = key;
            clip.audioLoadState = MediaLoadState::Ready;
            clip.audioLoadError.clear();
            clip.audioRequestGeneration = m_generation;
        } else {
            clip.media.matte = std::move(lease);
            clip.generatedMattePath = key;
            clip.matteLoadState = MediaLoadState::Ready;
            clip.matteLoadError.clear();
            clip.matteRequestGeneration = m_generation;
        }
        if (--m_remaining[index] == 0) { m_report->state(clip, "ready"); }
        m_update(clip);
    }
    // MediaStore operations and this binding retain the session independently.
    std::shared_ptr<h::MediaStore> m_media;
    std::vector<Clip> m_clips;
    std::function<void(const Clip&)> m_update;
    std::function<bool()> m_signedOut;
    // Tasks and queued operations independently retain the receiver.
    std::shared_ptr<ModelReceiver> m_receiver;
    std::vector<h::Task> m_tasks;
    h::Subscription m_progress;
    QTimer m_sessionTimer;
    double m_playhead;
    // The binding and its originating load result independently retain progress.
    std::shared_ptr<Report> m_report;
    std::vector<unsigned> m_remaining;
    bool m_stopped = false;
    std::uint64_t m_generation = nextGeneration();
    static std::uint64_t nextGeneration() noexcept {
        // native-rules #14: static monotonic generation counter
        static std::atomic<std::uint64_t> counter{1};
        return counter.fetch_add(1, std::memory_order_relaxed);
    }
    static constexpr int kRetryMs = 100;
};
// Immutable plan. All mutation belongs to the binding on the model thread.
class Plan final : public TimelineMedia {
public:
    Plan(std::shared_ptr<h::MediaStore> media, std::vector<Clip> clips, QJsonObject report, std::function<bool()> signedOut)
        : m_media(std::move(media)), m_clips(std::move(clips)), m_signedOut(std::move(signedOut)), m_report(std::make_shared<Report>()) { m_report->value = std::move(report); }
    QJsonObject report() const override { return m_report->snapshot(); }
    std::unique_ptr<TimelineMediaBinding> bind(QObject& model, std::function<void(const Clip&)> update,
                                              double playhead) const override {
        Q_ASSERT(model.thread() == QThread::currentThread());
        return std::make_unique<Binding>(model, m_media, m_clips, std::move(update), m_signedOut, m_report, playhead);
    }
private:
    // Plan copies and model bindings have independent session lifetimes.
    std::shared_ptr<h::MediaStore> m_media;
    const std::vector<Clip> m_clips;
    const std::function<bool()> m_signedOut;
    // Load results and model bindings independently observe this synchronized report.
    const std::shared_ptr<Report> m_report;
};
} // namespace

std::shared_ptr<h::MediaStore> shareMediaStore(std::unique_ptr<h::MediaStore> store) {
    return {store.release(), [](h::MediaStore* raw) {
        std::unique_ptr<h::MediaStore> owned(raw);
        if (!QCoreApplication::instance()) { return; }
        // Shutdown joins the lanes, so it runs on its own thread, never on
        // the UI, render or audio thread that drops the last reference.
        auto* thread = QThread::create([owned = std::move(owned)]() mutable { // NOLINT(cppcoreguidelines-owning-memory): deleted by deleteLater on finished
            (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            owned.reset();
        });
        QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
        thread->moveToThread(QCoreApplication::instance()->thread());
        // The application joins a shutdown that is still running before main returns.
        // The thread object lives on the application thread, so deleteLater and this
        // wait never race, and a finished thread disconnects the wait.
        QObject::connect(QCoreApplication::instance(), &QObject::destroyed, thread, [thread] { thread->wait(); },
                         Qt::DirectConnection);
        thread->start();
    }};
}

std::shared_ptr<const TimelineMedia> timelineMedia(std::shared_ptr<h::MediaStore> media, std::vector<Clip> clips,
                                                  QJsonObject report, std::function<bool()> signedOut) {
    return std::make_shared<const Plan>(std::move(media), std::move(clips), std::move(report), std::move(signedOut));
}
} // namespace nt::server
