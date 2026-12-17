#include "motion/mattes/MatteResolver.h"
#include "model/TimelineModel.h"
#include "server/CacheRoot.h"
#include "server/ServerTimeline.h"
#include "server/ServerTimelineMedia.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include <nodetool/media/remote.h>
#include <QFileInfo>
#include <chrono>

namespace nt::motion {
MatteResolver::MatteResolver(TimelineModel& model, nt::server::MediaSource source, nt::server::AssetCacheRoot cache)
    : QObject(&model), m_model(&model), m_source(std::move(source)),
      m_protection(std::make_shared<nt::assets::MediaProtection>(std::move(cache))) {
    connect(&model, &TimelineModel::documentReplaced, this, [this] { reset(); });
    connect(&model, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
        if (changes.clipFieldsChanged({"generatedMatte", "generatedMattePath", "mediaPath", "audioPath", "currentAssetId"})) { scan(false); }
    });
    reset();
    scan(true);
}
MatteResolver::~MatteResolver() {
    if (m_worker) { m_worker->requestInterruption(); m_worker->wait(); }
}
void MatteResolver::reset() {
    m_pending.clear();
    m_queued.clear();
    QSet<QString> paths;
    if (m_model) {
        for (const auto& clip : m_model->timeline().clips) {
            if (!clip.mediaPath.empty()) paths.insert(QString::fromStdString(clip.mediaPath));
            if (!clip.audioPath.empty()) paths.insert(QString::fromStdString(clip.audioPath));
            if (!clip.generatedMattePath.empty()) paths.insert(QString::fromStdString(clip.generatedMattePath));
        }
    }
    m_protection->reset(std::move(paths));
}
void MatteResolver::scan(bool all) {
    if (!m_model) { return; }
    for (const auto& clip : m_model->timeline().clips) {
        // An edit names the clips it touched. The others were scanned before.
        if (!all && !m_model->clipTouched(QString::fromStdString(clip.id))) { continue; }
        m_protection->protect(QString::fromStdString(clip.mediaPath));
        m_protection->protect(QString::fromStdString(clip.audioPath));
        m_protection->protect(QString::fromStdString(clip.generatedMattePath));
        const auto& node = clip.node.get();
        QString id;
        QString matteMediaPath;
        QString matteStatus;
        if (node.generatedMatte()) {
            const auto& matte = node.generatedMatte()->get();
            id = matte.assetIdOr();
            matteMediaPath = matte.extras.value(u"mediaPath").toString();
            matteStatus = matte.statusOr(QStringLiteral("ready"));
        } else {
            const auto matte = node.extras.value(u"generatedMatte").toObject();
            id = matte.value("assetId").toString();
            matteMediaPath = matte.value("mediaPath").toString();
            matteStatus = matte.value("status").toString("ready");
        }
        if (nt::server::assetIdForReference(id).isEmpty() || !clip.generatedMattePath.empty() ||
            !matteMediaPath.isEmpty() || matteStatus != "ready" ||
            m_queued.contains(id)) { continue; }
        m_queued.insert(id);
        m_pending.push_back(id);
    }
    next();
}
void MatteResolver::next() {
    if (!m_model || m_worker || m_pending.empty()) { return; }
    const auto id = m_pending.front();
    m_pending.pop_front();
    const auto lookupId = nt::server::assetIdForReference(id);
    const auto generation = m_model->documentGeneration();
    const auto protectionGeneration = m_protection->generation();
    // Shared by the worker, which writes it, and the finished handler, which
    // reads it after the worker ends.
    auto result = std::make_shared<nt::Clip>();
    const auto source = m_source;
    const auto activeHost = nt::server::activeTimelineHost();
    std::shared_ptr<nodetool::MediaStore> activeMedia;
    if (activeHost &&
        (activeHost->isLocal() ||
         nt::server::hostMatchesRemoteTarget(*activeHost, source.server, source.token, source.expectedInstance))) {
        activeMedia = activeHost->media();
    }
    auto* worker = QThread::create([source, activeMedia = std::move(activeMedia), lookupId, protection = m_protection, protectionGeneration, result] {
        if (protection->generation() != protectionGeneration || QThread::currentThread()->isInterruptionRequested()) return;
        const QJsonObject asset{{QStringLiteral("id"), lookupId}};
        const QJsonObject rawClip{{QStringLiteral("mediaType"), QStringLiteral("image")}};
        if (activeMedia) {
            *result = nt::assets::resolveDroppedMedia(*activeMedia, asset, rawClip, protection->cachePath());
            nt::assets::bindClipLeasesToStore(*result, activeMedia);
            protection->pinLease(result->media.picture, protectionGeneration);
            protection->pinLease(result->media.original, protectionGeneration);
            return;
        }
        QString accountKey;
        if (source.authorizer) {
            accountKey = source.authorizer({}).accountKey;
        }
        if (accountKey.isEmpty()) {
            accountKey = nt::server::userKeyFor({}, source.token);
        }
        nodetool::media::remote::Options opts;
        opts.baseUrl = source.server.toEncoded().toStdString();
        opts.token = source.token.toStdString();
        opts.accountKey = accountKey.toStdString();
        opts.cacheRoot = protection->cachePath().toStdString();
        opts.workThreads = 1;
        if (source.authorizer) {
            opts.authorizer = [authorize = source.authorizer](std::stop_token stop)
                -> nodetool::Result<nodetool::media::remote::Authorization> {
                if (stop.stop_requested()) { return nodetool::detail::cancelled(); }
                auto auth = authorize(stop);
                return nodetool::media::remote::Authorization{auth.token.toStdString(), std::move(auth.signedOut)};
            };
        }
        nodetool::MediaGrants grants;
        grants.ownerId = opts.accountKey;
        grants.readAssetMedia = true;
        grants.readPackageMedia = true;
        auto opened = nodetool::media::remote::open(std::move(opts), std::move(grants));
        if (!opened) return;
        auto store = nt::server::shareMediaStore(std::move(opened).value());
        *result = nt::assets::resolveDroppedMedia(*store, asset, rawClip, protection->cachePath());
        nt::assets::bindClipLeasesToStore(*result, store);
        protection->pinLease(result->media.picture, protectionGeneration);
        protection->pinLease(result->media.original, protectionGeneration);
    });
    worker->setParent(this);
    m_worker = worker;
    connect(worker, &QThread::finished, this, [this, worker, result, id, generation] {
        m_worker.clear();
        worker->deleteLater();
        if (m_model && m_model->documentGeneration() == generation) {
            m_queued.remove(id);
            if (QFileInfo::exists(QString::fromStdString(result->mediaPath))) m_model->registerMatteMedia(id, result->mediaPath);
        }
        next();
    });
    worker->start();
}
}
