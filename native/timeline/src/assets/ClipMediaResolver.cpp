#include "assets/ClipMediaResolver.h"

#include "assets/AssetAudio.h"
#include "assets/AssetDrop.h"
#include "assets/AssetImport.h"
#include "server/GenerationTarget.h"
#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"

#include <QJsonArray>
#include <QScopedValueRollback>
#include <QTimer>
#include <QUndoStack>

#include <algorithm>
#include <utility>
#include <vector>

namespace {
constexpr QLatin1StringView kObjectName("clipMediaResolver");

std::optional<nt::server::SaveTarget> remoteResolverTarget() {
    auto target = nt::server::generationTarget({});
    if (target && !nt::server::isLocalTarget(*target)) { return target; }
    return std::nullopt;
}

bool resolvable(const QString& mediaType) {
    return mediaType == u"video" || mediaType == u"image" || mediaType == u"audio" || mediaType == u"model3d";
}

bool hasMedia(const nt::Clip& clip) {
    return !clip.mediaPath.empty() || !clip.audioPath.empty() || !clip.originalMediaPath.empty() ||
           clip.media.picture || clip.media.audio || clip.media.original;
}

bool hasClip(const nt::schema::Root& root, const QString& id) {
    return root && std::ranges::any_of(root->clips, [&id](const auto& clip) { return clip.get().idOr() == id; });
}

bool clipWasGenerating(const nt::schema::Root& root, const QString& id) {
    return root && std::ranges::any_of(root->clips, [&id](const auto& clip) {
        return clip.get().idOr() == id && clip.get().statusOr() == u"generating" && clip.get().currentAssetIdOr().isEmpty();
    });
}

bool hasTrack(const nt::schema::Root& root, const QString& id) {
    return root && std::ranges::any_of(root->tracks, [&id](const auto& track) { return track.get().idOr() == id; });
}
}  // namespace

ClipMediaResolver::RequestContext::RequestContext(std::shared_ptr<nt::server::TimelineHost> hostValue,
                                                  std::optional<nt::server::SaveTarget> targetValue,
                                                  std::stop_token stopToken,
                                                  std::shared_ptr<nodetool::app::Assets> assetsValue)
    : host(std::move(hostValue)),
      media(host ? host->media() : nullptr),
      assets(assetsValue ? std::move(assetsValue) : (host ? host->assets() : nullptr)),
      target(std::move(targetValue)),
      stop(std::move(stopToken)) {}

ClipMediaResolver::RequestContext::RequestContext(std::shared_ptr<nt::server::TimelineHost> hostValue,
                                                  std::shared_ptr<nodetool::MediaStore> mediaValue,
                                                  std::shared_ptr<nodetool::app::Assets> assetsValue,
                                                  std::optional<nt::server::SaveTarget> targetValue)
    : host(std::move(hostValue)),
      media(std::move(mediaValue)),
      assets(std::move(assetsValue)),
      target(std::move(targetValue)) {}

ClipMediaResolver* ClipMediaResolver::forTimeline(TimelineModel* model) {
    return model ? model->findChild<ClipMediaResolver*>(kObjectName, Qt::FindDirectChildrenOnly) : nullptr;
}

ClipMediaResolver* ClipMediaResolver::attach(TimelineModel& model, const nt::server::AssetCacheRoot& cache) {
    if (auto* existing = forTimeline(&model)) { return existing; }
    // The model owns its resolver.
    return new ClipMediaResolver(model, cache); // NOLINT(cppcoreguidelines-owning-memory): parented to model
}

ClipMediaResolver::ClipMediaResolver(TimelineModel& model, const nt::server::AssetCacheRoot& cache)
    : QObject(&model),
      m_model(&model),
      m_cachePath(cache.path()),
      m_protection(std::make_shared<nt::assets::MediaProtection>(cache)),
      m_target(remoteResolverTarget()) {
    setObjectName(kObjectName);
    connect(&model, &TimelineModel::documentReplaced, this, &ClipMediaResolver::documentReplaced);
    connect(&model, &TimelineModel::changed, this, &ClipMediaResolver::modelChanged);
    connect(model.undoStack(), &QUndoStack::indexChanged, this, &ClipMediaResolver::undoIndexChanged);
    // The document that is open now loaded before the resolver existed.
    m_loaded = assetClips();
    m_adoptLoaded = true;
    adoptLoadedClips();
    m_protection->reset(model.resolvedMediaPaths());
    m_dirty = true;
    scheduleTick();
}

ClipMediaResolver::~ClipMediaResolver() {
    m_requests.clear();
    if (auto* thread = m_thread.data()) {
        disconnect(thread, nullptr, this, nullptr);
        thread->requestInterruption();
        if (!thread->wait(1000)) {
            // The work holds its inputs and result by value. Never delete a running child thread.
            thread->setParent(nullptr);
            connect(thread, &QThread::finished, thread, &QObject::deleteLater);
            if (thread->isFinished()) { thread->deleteLater(); }
        }
    }
    if (m_cachedHost) { nt::server::retireTimelineHostAsync(std::move(m_cachedHost)); }
}

void ClipMediaResolver::setEngine(QQmlEngine* engine) { m_engine = engine; }

void ClipMediaResolver::setHostForTest(std::shared_ptr<nt::server::TimelineHost> host) { m_testHost = std::move(host); }

bool ClipMediaResolver::configured() const {
    return m_testHost || m_target.has_value() || nt::server::timelineHost(m_engine.data()) ||
           nt::server::activeTimelineHost() != nullptr;
}

std::shared_ptr<nt::server::TimelineHost> ClipMediaResolver::resolveHost() {
    if (m_testHost) { return m_testHost; }
    const auto usable = [this](const std::shared_ptr<nt::server::TimelineHost>& host) {
        return host && (!m_target || host->isLocal() ||
                        (nt::server::matchesTarget(*host, *m_target) && host->media() != nullptr));
    };
    if (auto host = nt::server::timelineHost(m_engine.data()); usable(host)) { return host; }
    if (auto active = nt::server::activeTimelineHost(); usable(active)) { return active; }
    if (!m_target) { return {}; }
    const QString key = m_target->server.toString() + u'\n' + m_target->token + u'\n' + m_target->expectedInstance +
                        u'\n' + m_cachePath;
    if (m_cachedHost && m_cachedHostKey == key) { return m_cachedHost; }
    if (m_cachedHost) { nt::server::retireTimelineHostAsync(std::exchange(m_cachedHost, {})); }
    nt::server::RemoteHostOptions opts;
    opts.baseUrl = m_target->server;
    opts.token = m_target->token;
    opts.expectedInstance = m_target->expectedInstance;
    opts.cacheRoot = m_cachePath;
    auto opened = nt::server::TimelineHost::openRemote(std::move(opts));
    if (!opened) { return {}; }
    m_cachedHost = std::move(opened).value();
    m_cachedHostKey = key;
    return m_cachedHost;
}

void ClipMediaResolver::refreshTarget() {
    if (const auto live = remoteResolverTarget()) { m_target = live; }
    if (m_cachedHost && (!m_target || !nt::server::matchesTarget(*m_cachedHost, *m_target))) {
        nt::server::retireTimelineHostAsync(std::exchange(m_cachedHost, {}));
        m_cachedHostKey.clear();
    }
}

QSet<ClipMediaResolver::ClipAsset> ClipMediaResolver::assetClips() const {
    QSet<ClipAsset> pairs;
    if (!m_model) { return pairs; }
    for (const auto& row : m_model->timeline().clips) {
        const auto& node = row.node.get();
        if (const auto assetId = node.currentAssetIdOr(); !assetId.isEmpty()) { pairs.insert({node.idOr(), assetId}); }
    }
    return pairs;
}

void ClipMediaResolver::documentReplaced() {
    refreshTarget();
    m_settlements.clear();
    m_commandDocuments.clear();
    m_extracting.clear();
    m_seen.clear();
    // The model binds the document's media plan after this signal. The next look reads it.
    m_loaded = assetClips();
    m_adoptLoaded = true;
    m_dirty = true;
    if (m_model) { m_protection->reset(m_model->resolvedMediaPaths()); }
    scheduleTick();
}

void ClipMediaResolver::adoptLoadedClips() {
    if (!m_adoptLoaded || !m_model) { return; }
    m_adoptLoaded = false;
    // The media plan of a loaded document delivers the media of its clips. Leave them to it.
    if (m_model->mediaBound()) { m_seen.unite(m_loaded); }
    m_loaded.clear();
}

void ClipMediaResolver::modelChanged(const ChangeSet& changes) {
    if (changes.clipFieldsChanged({"currentAssetId", "mediaType", "status", "linkId"})) { m_dirty = true; }
    if (m_dirty || changes.clipFieldsChanged({"mediaPath", "audioPath", "originalMediaPath", "generatedMatte",
                                              "generatedMattePath", "versions"})) {
        // One lease swap and one look after a burst of edits, not one per edit.
        m_protectDue = true;
        scheduleTick();
    }
}

void ClipMediaResolver::undoIndexChanged() {
    reconcileLinkedAudio();
    // A command is on the stack now, so the audio placeholder it added belongs to it. The media
    // of its clips waits for the queued look: a caller that registers the media it holds right
    // after its edit keeps that media, and nothing resolves twice.
    // A replaced document has no command of its own. Its look waits for the queued tick.
    if (m_dirty && !m_adoptLoaded) { scan(Look::LinkedAudio); }
}

void ClipMediaResolver::scheduleTick() {
    if (m_tickQueued) { return; }
    m_tickQueued = true;
    QTimer::singleShot(0, this, &ClipMediaResolver::tick);
}

void ClipMediaResolver::tick() {
    m_tickQueued = false;
    if (std::exchange(m_protectDue, false)) { protectDocumentMedia(); }
    resolvePending();
}

void ClipMediaResolver::protectDocumentMedia() {
    if (m_model) { m_protection->replaceCurrent(m_model->resolvedMediaPaths()); }
}

void ClipMediaResolver::beginPlacement(const QJsonObject& asset) { m_placement = asset; }

void ClipMediaResolver::endPlacement() { m_placement.reset(); }

void ClipMediaResolver::resolvePending() {
    adoptLoadedClips();
    if (m_dirty) { scan(Look::All); }
}

void ClipMediaResolver::resolveClip(const QString& clipId) {
    const nt::Clip* clip = m_model ? m_model->findClip(clipId) : nullptr;
    if (!clip) { return; }
    const auto assetId = clip->node.get().currentAssetIdOr();
    if (assetId.isEmpty()) { return; }
    m_seen.insert({clipId, assetId});
    queueMedia({{"id", assetId}}, m_model->clipObject(*clip) /* json-boundary: queueMedia stores the clip JSON in a media request */,
               m_model->documentGeneration());
}

void ClipMediaResolver::scan(Look look) {
    auto* model = m_model.data();
    if (!model) { return; }
    refreshTarget();
    // Without a Host the document stays dirty, so the next change looks again.
    if (!configured()) { return; }
    const auto generation = model->documentGeneration();
    const auto last = model->lastCommand();
    // Collect first: a request that cannot start settles at once and replaces the rows.
    struct Audio { QJsonObject source; QString clipId; quint64 token; QString createdTrackId; };
    std::vector<const nt::Clip*> media;
    std::vector<Audio> audio;
    for (const auto& row : model->timeline().clips) {
        const auto& node = row.node.get();
        const QString id = node.idOr();
        const QString assetId = node.currentAssetIdOr();
        if (!assetId.isEmpty()) {
            if (!hasMedia(row) && resolvable(node.mediaTypeOr()) && !m_seen.contains({id, assetId})) { media.push_back(&row); }
            continue;
        }
        // The audio placeholder of a placed/generated/extracted video, either added or reset to
        // "generating" by the newest command, or left in "generating" state when reopened.
        if (node.mediaTypeOr() != u"audio" || node.statusOr() != u"generating" || m_extracting.contains(id)) {
            continue;
        }
        const bool fromLastCommand = last.token != 0 && (!hasClip(last.before, id) || !clipWasGenerating(last.before, id));
        if (!fromLastCommand && look != Look::All) { continue; }
        auto source = linkedAudioSource(row, nt::schema::Root{});
        if (source.isEmpty()) { continue; }
        const auto trackId = node.trackIdOr();
        audio.push_back({std::move(source), id, fromLastCommand ? last.token : 0,
                         fromLastCommand && !hasTrack(last.before, trackId) ? trackId : QString{}});
    }
    // A placement resolves its picture before it extracts its audio, so the media goes first.
    if (look == Look::LinkedAudio && audio.empty()) { return; }
    m_dirty = false;
    for (const auto* row : media) {
        const auto assetId = row->node.get().currentAssetIdOr();
        m_seen.insert({row->node.get().idOr(), assetId});
        queueMedia({{"id", assetId}}, model->clipObject(*row) /* json-boundary: queueMedia stores the clip JSON in a media request */, generation);
    }
    if (audio.empty()) {
        if (!hasPendingMedia()) { emit mediaIdle(); }
        return;
    }
    const auto captured = model->documentObject();  // json-boundary: settleLinkedAudio takes a JSON document
    for (const auto& item : audio) {
        if (item.token != 0 && !m_commandDocuments.contains(item.token)) {
            m_commandDocuments.insert(item.token, captured);
        }
        m_extracting.insert(item.clipId);
        queueLinkedAudio(item.source, item.clipId, generation, item.token, captured, item.createdTrackId);
    }
}

QJsonObject ClipMediaResolver::linkedAudioSource(const nt::Clip& audio, const nt::schema::Root& before) const {
    if (m_placement) { return *m_placement; }
    const auto link = audio.node.get().linkIdOr();
    if (link.isEmpty() || !m_model) { return {}; }
    for (const auto& row : m_model->timeline().clips) {
        const auto& node = row.node.get();
        const auto assetId = node.currentAssetIdOr();
        if (node.linkIdOr() != link || node.mediaTypeOr() != u"video" || assetId.isEmpty() ||
            hasClip(before, node.idOr())) {
            continue;
        }
        QJsonObject asset{{"id", assetId}, {"name", node.nameOr()}};
        if (const auto project = m_model->projectId(); !project.isEmpty()) { asset.insert("project_id", project); }
        return asset;
    }
    return {};
}

void ClipMediaResolver::queueMedia(const QJsonObject& asset, const QJsonObject& clip, quint64 generation) {
    if (!configured() || !resolvable(clip.value("mediaType").toString()) ||
        clip.value("currentAssetId").toString() != asset.value("id").toString()) {
        return;
    }
    protectDocumentMedia();
    const auto mediaGeneration = m_protection->generation();
    const QPointer<ClipMediaResolver> self(this);
    request([asset, clip, protection = m_protection, mediaGeneration](RequestContext& ctx) {
        Result result;
        if (protection->generation() == mediaGeneration && !ctx.stop.stop_requested() &&
            !QThread::currentThread()->isInterruptionRequested() && ctx.media) {
            auto media = nt::assets::resolveDroppedMedia(*ctx.media, asset, clip, protection->cachePath(), ctx.stop);
            nt::assets::bindClipLeasesToStore(media, ctx.media);
            if (!media.mediaPath.empty()) { protection->protect(QString::fromStdString(media.mediaPath), mediaGeneration); }
            if (!media.audioPath.empty()) { protection->protect(QString::fromStdString(media.audioPath), mediaGeneration); }
            if (!media.originalMediaPath.empty()) {
                protection->protect(QString::fromStdString(media.originalMediaPath), mediaGeneration);
            }
            protection->pinLease(media.media.picture, mediaGeneration);
            protection->pinLease(media.media.audio, mediaGeneration);
            protection->pinLease(media.media.original, mediaGeneration);
            if (!media.mediaPath.empty()) {
                protection->evictIfConfigured(QString::fromStdString(media.mediaPath));
            } else if (!media.audioPath.empty()) {
                protection->evictIfConfigured(QString::fromStdString(media.audioPath));
            }
            result.media = std::move(media);
        }
        return result;
    }, [self, generation](const Result& result) {
        if (!self || !self->m_model || self->m_model->documentGeneration() != generation) { return; }
        if (result.media) { self->m_model->registerMedia(*result.media); }
    });
}

void ClipMediaResolver::queueLinkedAudio(const QJsonObject& asset, const QString& audioClipId, quint64 generation,
                                         quint64 token, const QJsonObject& capturedResult,
                                         const QString& createdAudioTrackId) {
    const QPointer<ClipMediaResolver> self(this);
    const auto settle = [self, generation, audioClipId, token, capturedResult, createdAudioTrackId](const Result& result) {
        if (!self || !self->m_model || self->m_model->documentGeneration() != generation) { return; }
        auto payload = result.settlement;
        payload.insert("audioClipId", audioClipId);
        payload.insert("createdAudioTrackId", createdAudioTrackId);
        const bool wasAudio = payload.value(u"outcome").toString() == u"audio";
        self->m_settlements.insert(audioClipId, {token, payload, capturedResult});
        self->reconcileLinkedAudio();
        if (wasAudio && !self->m_settlements.contains(audioClipId) && !self->m_model->findClip(audioClipId)) {
            const auto extracted = payload.value(u"asset").toObject();
            const auto assetId = extracted.value(u"id").toString();
            if (!assetId.isEmpty()) {
                const QJsonObject settledClip{
                    {QStringLiteral("id"), audioClipId},
                    {QStringLiteral("mediaType"), QStringLiteral("audio")},
                    {QStringLiteral("currentAssetId"), assetId},
                };
                self->m_seen.insert({audioClipId, assetId});
                self->queueMedia(extracted, settledClip, generation);
            }
        }
        // The settled clip names the extracted asset now, so this look resolves its media.
        self->m_dirty = true;
        self->resolvePending();
    };
    const auto host = resolveHost();
    const bool hasAssets = host && host->assets() && host->assets()->supports(nodetool::app::AssetWrite::Import);
    if (!hasAssets && !m_target) {
        Result result;
        result.settlement = {{"outcome", "failed"}};
        settle(result);
        return;
    }
    request([asset](RequestContext& ctx) {
        Result result;
        auto assets = ctx.assets;
        if (!assets && ctx.target) {
            assets = nt::assets::serverAssets(ctx.target->server, ctx.target->token, ctx.target->expectedInstance);
        }
        if (assets && ctx.media) {
            result.settlement = nt::assets::extractLinkedAudio(*ctx.media, *assets, asset, ctx.stop);
        } else {
            result.settlement = {{"outcome", "failed"}};
        }
        return result;
    }, settle);
}

void ClipMediaResolver::reconcileLinkedAudio() {
    auto* model = m_model.data();
    if (!model || m_reconciling || m_settlements.isEmpty()) { return; }
    const QScopedValueRollback guard(m_reconciling, true);
    for (auto it = m_settlements.begin(); it != m_settlements.end();) {
        // Keep an untracked deletion at the current history cursor deleted.
        if (!model->findClip(it.key()) && model->undoStack()->index() == model->undoStack()->count()) {
            ++it;
            continue;
        }
        if (it->token != 0) {
            auto docIt = m_commandDocuments.find(it->token);
            const QJsonObject& base = docIt != m_commandDocuments.end() ? docIt.value() : it->capturedDocument;
            const auto settled = nt::assets::settleLinkedAudio(base, it->payload);
            if (model->settleCommand(it->token, settled)) {
                if (docIt != m_commandDocuments.end()) { docIt.value() = settled; }
                it = m_settlements.erase(it);
                continue;
            }
        }
        ++it;
    }
    // A later placement's captured document can still contain earlier placeholders,
    // and recovered placeholders on loaded documents have token 0.
    // Patch them after every command settlement has finished replacing it.
    auto current = model->documentObject();  // json-boundary: settleLinkedAudio and settleDocument take and return a JSON document
    bool patchedCurrent = false;
    for (auto it = m_settlements.begin(); it != m_settlements.end();) {
        const auto clips = current.value("clips").toArray();
        const bool generating = std::any_of(clips.begin(), clips.end(), [&it](const QJsonValue& value) {
            const auto clip = value.toObject();
            return clip.value("id").toString() == it.key() && clip.value("status").toString() == "generating";
        });
        if (generating) {
            current = nt::assets::settleLinkedAudio(current, it->payload);
            patchedCurrent = true;
        }
        if (it->token == 0) {
            it = m_settlements.erase(it);
        } else {
            ++it;
        }
    }
    if (patchedCurrent) { model->settleDocument(current); }
}

void ClipMediaResolver::request(std::function<Result(RequestContext&)> work, std::function<void(const Result&)> done) {
    if (!configured()) { return; }
    if (busy()) {
        m_requests.push_back({std::move(work), std::move(done)});
        return;
    }
    auto host = resolveHost();
    if (!host && !m_target) { return; }
    // Capture strong service handles on the UI thread before the worker starts.
    auto media = host ? host->media() : nullptr;
    auto assets = host ? host->assets() : nullptr;
    // Shared between the worker thread, which writes it once, and the queued finished handler,
    // which reads it once after the worker ended.
    auto result = std::make_shared<Result>();
    auto* thread = QThread::create([work = std::move(work), host = std::move(host), media = std::move(media),
                                    assets = std::move(assets), target = m_target, result] {
        // The work reads the thread's interruption flag, which the destructor sets.
        RequestContext ctx{host, media, assets, target};
        *result = work(ctx);
    });
    // The resolver owns its worker.
    thread->setParent(this);
    m_thread = thread;
    const QPointer<ClipMediaResolver> self(this);
    const QPointer<QThread> worker(thread);
    connect(thread, &QThread::finished, this, [self, worker, result, done = std::move(done)] {
        if (!self) { return; }
        self->m_thread.clear();
        if (worker) { worker->deleteLater(); }
        if (done) { done(*result); }
        if (!self || self->busy()) { return; }
        if (self->m_requests.empty()) {
            if (!self->hasPendingMedia()) { emit self->mediaIdle(); }
            return;
        }
        auto next = std::move(self->m_requests.front());
        self->m_requests.pop_front();
        self->request(std::move(next.work), std::move(next.done));
    });
    thread->start();
}
